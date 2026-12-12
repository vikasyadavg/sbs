require("dotenv").config();

const path = require("path");
const crypto = require("crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const { MongoClient, ObjectId } = require("mongodb");
const QRCode = require("qrcode");

const app = express();
app.use(express.json({ limit: "1mb" }));

const port = Number(process.env.PORT || 4173);
const mongoUri = process.env.MONGODB_URI;
const databaseName = process.env.MONGODB_DB || "sbs";
const sessionSecret = process.env.SESSION_SECRET;
const BOOKING_DURATION_MINUTES = 10;
const BOOKING_START_STEP_MINUTES = 10;
const BUSINESS_TIME_ZONE = "Asia/Kolkata";
const OFFLINE_QR_LIFETIME_MS = 30 * 60 * 1000;
const PASSWORD_RESET_LIFETIME_MS = 60 * 60 * 1000;

let client;
let db;
let databaseConnection;

app.set("trust proxy", 1);

function defaultSettings() {
  return {
    opening: "10:00",
    closing: "20:00",
    pricePerInterval: 50,
    capacity: 1,
  };
}

function normalizeSettings(settings) {
  const defaults = defaultSettings();
  if (!settings) return defaults;
  const legacySlotConfiguration =
    Object.hasOwn(settings, "interval") ||
    Object.hasOwn(settings, "durationOptions") ||
    Object.hasOwn(settings, "slotStepMinutes");
  const savedSettings = { ...settings };
  delete savedSettings.interval;
  delete savedSettings.durationOptions;
  delete savedSettings.slotStepMinutes;
  if (legacySlotConfiguration && Number(savedSettings.capacity) === 20) {
    savedSettings.capacity = 1;
  }
  return { ...defaults, ...savedSettings };
}

function isClockTime(value) {
  if (typeof value !== "string" || !/^\d{2}:\d{2}$/.test(value)) return false;
  const [hours, minutes] = value.split(":").map(Number);
  return hours < 24 && minutes < 60;
}

function isStrongPassword(password) {
  return typeof password === "string" &&
    password.length >= 8 &&
    /[a-z]/.test(password) &&
    /[A-Z]/.test(password) &&
    /\d/.test(password) &&
    /[^A-Za-z0-9\s]/.test(password);
}

function businessDateTimeParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BUSINESS_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts.filter(part => part.type !== "literal").map(part => [part.type, part.value]));
}

async function connectDatabase() {
  if (!mongoUri) throw new Error("MONGODB_URI is not configured");
  if (!sessionSecret || sessionSecret.length < 32) {
    throw new Error("SESSION_SECRET must contain at least 32 characters");
  }
  client = new MongoClient(mongoUri, {
    serverSelectionTimeoutMS: 15000,
    connectTimeoutMS: 10000,
  });
  await client.connect();
  db = client.db(databaseName);
  await Promise.all([
    db.collection("users").createIndex({ email: 1 }, { unique: true }),
    db.collection("users").createIndex({ createdAt: -1 }),
    db.collection("admins").createIndex({ email: 1 }, { unique: true }),
    db.collection("employees").createIndex({ email: 1 }, { unique: true }),
    db.collection("employees").createIndex({ createdAt: -1 }),
    db.collection("users").createIndex({ passwordResetTokenHash: 1 }, { unique: true, sparse: true }),
    db.collection("employees").createIndex({ passwordResetTokenHash: 1 }, { unique: true, sparse: true }),
    db.collection("bookings").createIndex({ date: 1, time: 1, status: 1 }),
    db.collection("bookings").createIndex({ createdAt: -1 }),
    db.collection("bookings").createIndex({ userId: 1, createdAt: -1 }),
    db.collection("bookings").createIndex({ status: 1, completedAt: 1 }),
    db.collection("offlineQrTokens").createIndex({ tokenHash: 1 }, { unique: true }),
    db.collection("offlineQrTokens").createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
  ]);
  const savedSettings = await db.collection("settings").findOne({ key: "business" });
  if (savedSettings && savedSettings.capacityPolicyVersion !== 1) {
    const value = { ...savedSettings.value };
    const capacity = Number(value.capacity);
    if (capacity === 20 || !Number.isFinite(capacity) || capacity < 1) {
      value.capacity = 1;
    }
    await db.collection("settings").updateOne(
      { _id: savedSettings._id, capacityPolicyVersion: { $ne: 1 } },
      { $set: { value, capacityPolicyVersion: 1 } }
    );
  }
  await db.collection("bookings").updateMany(
    {
      status: "completed",
      $or: [{ completedAt: { $exists: false } }, { completedAt: null }],
      updatedAt: { $type: "string" },
    },
    [{ $set: { completedAt: "$updatedAt" } }]
  );
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    const email = process.env.ADMIN_EMAIL.trim().toLowerCase();
    const existing = await db.collection("admins").findOne({ email });
    if (!existing) {
      if (!isStrongPassword(process.env.ADMIN_PASSWORD)) {
        throw new Error("ADMIN_PASSWORD must be at least 8 characters and include an uppercase letter, a lowercase letter, a number, and a symbol");
      }
      await db.collection("admins").insertOne({
        email,
        name: process.env.ADMIN_NAME || "Administrator",
        passwordHash: await bcrypt.hash(process.env.ADMIN_PASSWORD, 12),
        createdAt: new Date().toISOString(),
      });
    }
  }
  console.log(`Connected to MongoDB database: ${databaseName}`);
}

async function ensureDatabase() {
  if (db) return;
  if (!databaseConnection) {
    databaseConnection = connectDatabase().catch(error => {
      databaseConnection = null;
      throw error;
    });
  }
  await databaseConnection;
}

function serializeUser(user) {
  if (!user) return null;
  return {
    id: String(user._id),
    name: user.name,
    phone: user.phone,
    email: user.email,
    location: user.location,
    verified: Boolean(user.verified),
    role: user.role || "customer",
  };
}

function serializeBooking(booking) {
  return {
    id: booking.bookingId,
    mongoId: String(booking._id),
    userId: booking.userId ? String(booking.userId) : null,
    customerName: booking.customerName,
    customerPhone: booking.customerPhone || "",
    customerEmail: booking.customerEmail || "",
    customerLocation: booking.customerLocation || "",
    source: booking.source || "online",
    date: booking.date,
    time: booking.time,
    end: booking.end,
    completedAt: booking.completedAt || null,
    amount: booking.amount,
    method: booking.method,
    status: booking.status,
    createdAt: booking.createdAt,
  };
}

function sign(value) {
  return crypto.createHmac("sha256", sessionSecret).update(value).digest("base64url");
}

function setSessionCookie(res, req, user) {
  const payload = Buffer.from(JSON.stringify({
    sub: String(user._id),
    role: user.role,
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
  })).toString("base64url");
  const token = `${payload}.${sign(payload)}`;
  const secure = req.secure ? "; Secure" : "";
  res.setHeader("Set-Cookie", `sbs_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800${secure}`);
}

function clearSessionCookie(res, req) {
  const secure = req.secure ? "; Secure" : "";
  res.setHeader("Set-Cookie", `sbs_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
}

function requireAuth(req, res, next) {
  const token = req.headers.cookie?.split(";").map(value => value.trim()).find(value => value.startsWith("sbs_session="))?.slice("sbs_session=".length);
  if (!token) return res.status(401).json({ error: "Please log in to continue" });
  const [payload, signature] = token.split(".");
  const providedSignature = Buffer.from(signature || "");
  const expectedSignature = Buffer.from(payload ? sign(payload) : "");
  if (!payload || !signature || providedSignature.length !== expectedSignature.length ||
      !crypto.timingSafeEqual(providedSignature, expectedSignature)) {
    return res.status(401).json({ error: "Your session is invalid. Please log in again" });
  }
  try {
    const session = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (!session.sub || !["customer", "admin", "employee"].includes(session.role) || session.exp < Date.now()) {
      return res.status(401).json({ error: "Your session has expired. Please log in again" });
    }
    req.auth = session;
    next();
  } catch {
    res.status(401).json({ error: "Your session is invalid. Please log in again" });
  }
}

function requireAdmin(req, res, next) {
  if (req.auth?.role !== "admin") return res.status(403).json({ error: "Admin access is required" });
  next();
}

function requireEmployee(req, res, next) {
  if (req.auth?.role !== "employee") return res.status(403).json({ error: "Employee access is required" });
  next();
}

function hashQrToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function hashPasswordResetToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

async function createPasswordResetLink(req, res, next, collectionName) {
  try {
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: "Invalid account id" });
    const collection = db.collection(collectionName);
    const account = await collection.findOne(
      { _id: new ObjectId(req.params.id) },
      { projection: { _id: 1, email: 1 } }
    );
    if (!account) return res.status(404).json({ error: "Account not found" });

    const publicBaseUrl = process.env.APP_BASE_URL || `${req.protocol}://${req.get("host")}`;
    const resetUrl = new URL("/", publicBaseUrl);
    if (!["http:", "https:"].includes(resetUrl.protocol)) {
      throw new Error("APP_BASE_URL must use HTTP or HTTPS");
    }
    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_LIFETIME_MS);
    const result = await collection.updateOne(
      { _id: account._id },
      {
        $set: {
          passwordResetTokenHash: hashPasswordResetToken(token),
          passwordResetExpiresAt: expiresAt,
        },
      }
    );
    if (result.modifiedCount !== 1) return res.status(404).json({ error: "Account not found" });

    resetUrl.searchParams.set("resetToken", token);
    res.status(201).json({
      resetUrl: resetUrl.toString(),
      expiresAt: expiresAt.toISOString(),
      email: account.email,
    });
  } catch (error) {
    next(error);
  }
}

async function validateBookingSlot(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    return { status: 400, error: "Invalid date or time" };
  }
  const parsedDate = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
    return { status: 400, error: "Invalid date or time" };
  }
  const now = businessDateTimeParts();
  const today = `${now.year}-${now.month}-${now.day}`;
  const currentMinutes = Number(now.hour) * 60 + Number(now.minute) + Number(now.second) / 60;
  const [selectedHour, selectedMinute] = time.split(":").map(Number);
  const startsAt = selectedHour * 60 + selectedMinute;
  if (date < today || (date === today && startsAt <= currentMinutes)) {
    return { status: 409, error: "The selected date or time has passed" };
  }
  const savedSettings = await db.collection("settings").findOne({ key: "business" });
  const configuration = normalizeSettings(savedSettings?.value);
  const minutes = value => {
    const [hour, minute] = value.split(":").map(Number);
    return hour * 60 + minute;
  };
  const endsAt = startsAt + BOOKING_DURATION_MINUTES;
  const end = `${String(Math.floor(endsAt / 60)).padStart(2, "0")}:${String(endsAt % 60).padStart(2, "0")}`;
  if (startsAt < minutes(configuration.opening) || endsAt > minutes(configuration.closing) ||
      (startsAt - minutes(configuration.opening)) % BOOKING_START_STEP_MINUTES !== 0) {
    return { status: 400, error: "The selected time is outside business hours or slot rules" };
  }
  const breakTime = await db.collection("breaks").findOne({
    start: { $lt: end },
    end: { $gt: time },
  });
  if (breakTime) return { status: 409, error: "The selected time overlaps a break" };
  const capacity = Number(configuration.capacity) || 1;
  const confirmedCount = await db.collection("bookings").countDocuments({
    date,
    status: "confirmed",
    time: { $lt: end },
    end: { $gt: time },
  });
  if (confirmedCount >= capacity) return { status: 409, error: "This time slot is full" };
  return {
    end,
    configuration,
    amount: Math.round((BOOKING_DURATION_MINUTES / 30) * Number(configuration.pricePerInterval)),
  };
}

app.get("/api/health", async (_req, res) => {
  try {
    await ensureDatabase();
    res.json({ ok: true });
  } catch (error) {
    console.error(`MongoDB Atlas connection failed: ${error.message}`);
    res.json({ ok: false });
  }
});

app.use("/api", async (_req, res, next) => {
  try {
    await ensureDatabase();
    next();
  } catch (error) {
    console.error(`MongoDB Atlas connection failed: ${error.message}`);
    res.status(503).json({ error: "MongoDB Atlas is unavailable" });
  }
});

app.post("/api/auth/logout", (req, res) => {
  clearSessionCookie(res, req);
  res.json({ ok: true });
});

app.post("/api/auth/password", requireAuth, async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!isStrongPassword(newPassword)) {
      return res.status(400).json({ error: "Password must be at least 8 characters and include an uppercase letter, a lowercase letter, a number, and a symbol" });
    }
    const collection = req.auth.role === "admin"
      ? "admins"
      : req.auth.role === "employee" ? "employees" : "users";
    const account = await db.collection(collection).findOne({ _id: new ObjectId(req.auth.sub) });
    if (!account || !(await bcrypt.compare(String(currentPassword || ""), account.passwordHash))) {
      return res.status(401).json({ error: "Current password is incorrect" });
    }
    await db.collection(collection).updateOne(
      { _id: account._id },
      { $set: { passwordHash: await bcrypt.hash(newPassword, 12), updatedAt: new Date().toISOString() } }
    );
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.get("/api/bootstrap", requireAuth, async (req, res, next) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const until = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const archiveCutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const isAdmin = req.auth.role === "admin";
    const isCustomer = req.auth.role === "customer";
    const bookingQuery = req.auth.role === "admin"
      ? {}
      : isCustomer ? { userId: new ObjectId(req.auth.sub) } : { _id: { $exists: false } };
    const [users, employees, bookings, settings, breaks, availability, archiveCandidates, archiveUntrackedCount] = await Promise.all([
      isAdmin
        ? db.collection("users").find({}, { projection: { passwordHash: 0 } }).sort({ createdAt: -1 }).toArray()
        : isCustomer
          ? db.collection("users").find({ _id: new ObjectId(req.auth.sub) }, { projection: { passwordHash: 0 } }).toArray()
          : Promise.resolve([]),
      isAdmin
        ? db.collection("employees").find({}, { projection: { passwordHash: 0 } }).sort({ createdAt: -1 }).toArray()
        : Promise.resolve([]),
      db.collection("bookings").find(bookingQuery).sort({ createdAt: -1 }).toArray(),
      db.collection("settings").findOne({ key: "business" }),
      db.collection("breaks").find({}).sort({ start: 1 }).toArray(),
      db.collection("bookings").aggregate([
        { $match: { date: { $gte: today, $lte: until }, status: "confirmed" } },
        { $group: { _id: { date: "$date", time: "$time", end: "$end" }, count: { $sum: 1 } } },
      ]).toArray(),
      isAdmin
        ? db.collection("bookings").find({ status: "completed", completedAt: { $lte: archiveCutoff } }).sort({ completedAt: 1 }).toArray()
        : Promise.resolve([]),
      isAdmin
        ? db.collection("bookings").countDocuments({
          status: "completed",
          $or: [{ completedAt: { $exists: false } }, { completedAt: null }],
        })
        : Promise.resolve(0),
    ]);

    res.json({
      users: users.map(serializeUser),
      employees: employees.map(serializeUser),
      bookings: bookings.map(serializeBooking),
      archiveCandidates: archiveCandidates.map(serializeBooking),
      archiveUntrackedCount,
      availability: availability.map(item => ({
        date: item._id.date,
        time: item._id.time,
        end: item._id.end,
        count: item.count,
      })),
      settings: normalizeSettings(settings?.value),
      breaks: breaks.map(item => ({ id: String(item._id), start: item.start, end: item.end })),
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/register", async (req, res, next) => {
  try {
    const { name, phone, email, location, password } = req.body;
    if (!name || !phone || !email || !location || !password) {
      return res.status(400).json({ error: "All fields are required" });
    }
    if (!isStrongPassword(password)) {
      return res.status(400).json({ error: "Password must be at least 8 characters and include an uppercase letter, a lowercase letter, a number, and a symbol" });
    }
    const normalizedEmail = String(email).trim().toLowerCase();
    const [existingUser, existingAdmin, existingEmployee] = await Promise.all([
      db.collection("users").findOne({ email: normalizedEmail }),
      db.collection("admins").findOne({ email: normalizedEmail }),
      db.collection("employees").findOne({ email: normalizedEmail }),
    ]);
    if (existingUser || existingAdmin || existingEmployee) return res.status(409).json({ error: "An account with this email already exists" });

    const user = {
      name: String(name).trim(),
      phone: String(phone).trim(),
      email: normalizedEmail,
      location: String(location).trim(),
      passwordHash: await bcrypt.hash(password, 12),
      verified: false,
      createdAt: new Date().toISOString(),
    };
    const result = await db.collection("users").insertOne(user);
    const createdUser = { ...user, _id: result.insertedId, role: "customer" };
    setSessionCookie(res, req, createdUser);
    res.status(201).json({ user: serializeUser(createdUser) });
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/login", async (req, res, next) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: "Email and password are required" });
    const normalizedEmail = String(email).trim().toLowerCase();
    const admin = await db.collection("admins").findOne({ email: normalizedEmail });
    const employee = admin ? null : await db.collection("employees").findOne({ email: normalizedEmail });
    const customer = admin || employee ? null : await db.collection("users").findOne({ email: normalizedEmail });
    const account = admin || employee || customer;
    if (!account || !(await bcrypt.compare(password, account.passwordHash))) {
      return res.status(401).json({ error: "Invalid email or password" });
    }
    const role = admin ? "admin" : employee ? "employee" : "customer";
    const authenticatedUser = { ...account, role };
    setSessionCookie(res, req, authenticatedUser);
    res.json({
      user: serializeUser(authenticatedUser),
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/reset-password", async (req, res, next) => {
  try {
    const { token, newPassword } = req.body;
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      return res.status(400).json({ error: "This password reset link is invalid or expired" });
    }
    if (!isStrongPassword(newPassword)) {
      return res.status(400).json({ error: "Password must be at least 8 characters and include an uppercase letter, a lowercase letter, a number, and a symbol" });
    }
    const filter = {
      passwordResetTokenHash: hashPasswordResetToken(token),
      passwordResetExpiresAt: { $gt: new Date() },
    };
    const update = {
      $set: {
        passwordHash: await bcrypt.hash(newPassword, 12),
        updatedAt: new Date().toISOString(),
      },
      $unset: {
        passwordResetTokenHash: "",
        passwordResetExpiresAt: "",
      },
    };
    const userResult = await db.collection("users").updateOne(filter, update);
    const employeeResult = userResult.modifiedCount === 1
      ? null
      : await db.collection("employees").updateOne(filter, update);
    if (userResult.modifiedCount !== 1 && employeeResult.modifiedCount !== 1) {
      return res.status(400).json({ error: "This password reset link is invalid or expired" });
    }
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.post("/api/users/:id/password-reset", requireAuth, requireAdmin,
  (req, res, next) => createPasswordResetLink(req, res, next, "users"));
app.post("/api/employees/:id/password-reset", requireAuth, requireAdmin,
  (req, res, next) => createPasswordResetLink(req, res, next, "employees"));

app.post("/api/employees", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = req.body.password;
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: "Enter a name and valid email" });
    }
    if (!isStrongPassword(password)) {
      return res.status(400).json({ error: "Password must be at least 8 characters and include an uppercase letter, a lowercase letter, a number, and a symbol" });
    }
    const existing = await Promise.all([
      db.collection("users").findOne({ email }),
      db.collection("admins").findOne({ email }),
      db.collection("employees").findOne({ email }),
    ]);
    if (existing.some(Boolean)) return res.status(409).json({ error: "An account with this email already exists" });
    const employee = {
      name,
      email,
      passwordHash: await bcrypt.hash(password, 12),
      role: "employee",
      createdAt: new Date().toISOString(),
    };
    const result = await db.collection("employees").insertOne(employee);
    res.status(201).json({
      employee: {
        id: String(result.insertedId),
        name: employee.name,
        email: employee.email,
        role: employee.role,
        createdAt: employee.createdAt,
      },
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/employee/qr", requireAuth, requireEmployee, async (req, res, next) => {
  try {
    const token = crypto.randomBytes(32).toString("base64url");
    const createdAt = new Date();
    const expiresAt = new Date(createdAt.getTime() + OFFLINE_QR_LIFETIME_MS);
    await db.collection("offlineQrTokens").insertOne({
      tokenHash: hashQrToken(token),
      employeeId: new ObjectId(req.auth.sub),
      status: "active",
      createdAt,
      expiresAt,
    });
    const publicBaseUrl = process.env.APP_BASE_URL || `${req.protocol}://${req.get("host")}`;
    const url = new URL("/", publicBaseUrl);
    if (!["http:", "https:"].includes(url.protocol)) {
      throw new Error("APP_BASE_URL must use HTTP or HTTPS");
    }
    url.searchParams.set("offlineToken", token);
    const bookingUrl = url.toString();
    const qrCode = await QRCode.toDataURL(bookingUrl, {
      errorCorrectionLevel: "M",
      margin: 2,
      width: 320,
    });
    res.status(201).json({ url: bookingUrl, qrCode, expiresAt: expiresAt.toISOString() });
  } catch (error) {
    next(error);
  }
});

app.get("/api/offline-booking/:token", async (req, res, next) => {
  try {
    const token = req.params.token;
    if (typeof token !== "string" || token.length > 100) {
      return res.status(404).json({ error: "This booking QR code is invalid" });
    }
    const qr = await db.collection("offlineQrTokens").findOne({ tokenHash: hashQrToken(token) });
    if (!qr) return res.status(404).json({ error: "This booking QR code is invalid or expired" });
    if (qr.status !== "active") return res.status(409).json({ error: "This booking QR code has already been used" });
    if (qr.expiresAt <= new Date()) return res.status(410).json({ error: "This booking QR code has expired. Ask the employee for a new one." });
    const today = new Date().toISOString().slice(0, 10);
    const until = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const [settings, breaks, availability] = await Promise.all([
      db.collection("settings").findOne({ key: "business" }),
      db.collection("breaks").find({}).sort({ start: 1 }).toArray(),
      db.collection("bookings").aggregate([
        { $match: { date: { $gte: today, $lte: until }, status: "confirmed" } },
        { $group: { _id: { date: "$date", time: "$time", end: "$end" }, count: { $sum: 1 } } },
      ]).toArray(),
    ]);
    res.json({
      expiresAt: qr.expiresAt.toISOString(),
      settings: normalizeSettings(settings?.value),
      breaks: breaks.map(item => ({ id: String(item._id), start: item.start, end: item.end })),
      availability: availability.map(item => ({
        date: item._id.date,
        time: item._id.time,
        end: item._id.end,
        count: item.count,
      })),
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/offline-booking/:token", async (req, res, next) => {
  let claimedTokenId;
  let bookingCreated = false;
  try {
    const token = req.params.token;
    if (typeof token !== "string" || token.length > 100) {
      return res.status(404).json({ error: "This booking QR code is invalid" });
    }
    const qr = await db.collection("offlineQrTokens").findOne({ tokenHash: hashQrToken(token) });
    if (!qr) return res.status(404).json({ error: "This booking QR code is invalid or expired" });
    if (qr.status !== "active") return res.status(409).json({ error: "This booking QR code has already been used" });
    if (qr.expiresAt <= new Date()) return res.status(410).json({ error: "This booking QR code has expired. Ask the employee for a new one." });

    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    const phone = typeof req.body.phone === "string" ? req.body.phone.trim() : "";
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const location = typeof req.body.location === "string" ? req.body.location.trim() : "";
    if (!name || name.length > 120 || !phone || phone.length > 40 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 ||
        !location || location.length > 200) {
      return res.status(400).json({ error: "Enter a valid name, phone, email, and location" });
    }
    let slot = await validateBookingSlot(req.body.date, req.body.time);
    if (slot.error) return res.status(slot.status).json({ error: slot.error });

    const claim = await db.collection("offlineQrTokens").updateOne(
      { _id: qr._id, status: "active", expiresAt: { $gt: new Date() } },
      { $set: { status: "processing" } }
    );
    if (claim.modifiedCount !== 1) {
      return res.status(409).json({ error: "This booking QR code has already been used or expired" });
    }
    claimedTokenId = qr._id;

    slot = await validateBookingSlot(req.body.date, req.body.time);
    if (slot.error) {
      await db.collection("offlineQrTokens").updateOne(
        { _id: qr._id, status: "processing" },
        { $set: { status: "active" } }
      );
      claimedTokenId = null;
      return res.status(slot.status).json({ error: slot.error });
    }

    const booking = {
      bookingId: "BK" + crypto.randomInt(100000, 1000000),
      userId: null,
      customerName: name,
      customerPhone: phone,
      customerEmail: email,
      customerLocation: location,
      date: req.body.date,
      time: req.body.time,
      end: slot.end,
      amount: slot.amount,
      method: "Pay at office",
      status: "confirmed",
      source: "offline",
      bookedByEmployee: qr.employeeId,
      createdAt: new Date().toISOString(),
    };
    const result = await db.collection("bookings").insertOne(booking);
    booking._id = result.insertedId;
    bookingCreated = true;
    await db.collection("offlineQrTokens").updateOne(
      { _id: qr._id, status: "processing" },
      { $set: { status: "used", bookingId: booking.bookingId, usedAt: new Date() } }
    );
    res.status(201).json({ booking: serializeBooking(booking) });
  } catch (error) {
    if (claimedTokenId && !bookingCreated) {
      await db.collection("offlineQrTokens").updateOne(
        { _id: claimedTokenId, status: "processing" },
        { $set: { status: "active" } }
      );
    }
    next(error);
  }
});

app.patch("/api/users/:id", requireAuth, async (req, res, next) => {
  try {
    if (req.auth.role !== "customer" || req.auth.sub !== req.params.id) {
      return res.status(403).json({ error: "You can only update your own profile" });
    }
    const { name, phone, location } = req.body;
    if (!ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ error: "Invalid user id" });
    }
    const result = await db.collection("users").findOneAndUpdate(
      { _id: new ObjectId(req.params.id) },
      { $set: { name, phone, location, updatedAt: new Date().toISOString() } },
      { returnDocument: "after" }
    );
    if (!result) return res.status(404).json({ error: "User not found" });
    res.json({ user: serializeUser(result) });
  } catch (error) {
    next(error);
  }
});

app.post("/api/bookings", requireAuth, async (req, res, next) => {
  try {
    const { date, time } = req.body;
    const duration = Number(req.body.duration ?? BOOKING_DURATION_MINUTES);
    if (req.auth.role !== "customer") return res.status(403).json({ error: "Customer access is required" });
    if (!date || !time || !Number.isInteger(duration)) return res.status(400).json({ error: "Incomplete booking" });
    if (duration !== BOOKING_DURATION_MINUTES) {
      return res.status(400).json({ error: "Bookings are fixed at 10 minutes" });
    }
    const slot = await validateBookingSlot(date, time);
    if (slot.error) return res.status(slot.status).json({ error: slot.error });

    const customer = await db.collection("users").findOne({ _id: new ObjectId(req.auth.sub) });
    if (!customer) return res.status(401).json({ error: "Customer account was not found" });
    const booking = {
      bookingId: "BK" + crypto.randomInt(100000, 1000000),
      userId: customer._id,
      customerName: customer.name,
      customerPhone: customer.phone,
      customerEmail: customer.email,
      customerLocation: customer.location,
      date,
      time,
      end: slot.end,
      amount: slot.amount,
      method: "Pay at office",
      status: "confirmed",
      createdAt: new Date().toISOString(),
    };
    const result = await db.collection("bookings").insertOne(booking);
    booking._id = result.insertedId;
    res.status(201).json({ booking: serializeBooking(booking) });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/bookings/:id/status", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const allowed = new Set(["confirmed", "completed", "expired"]);
    if (!allowed.has(req.body.status)) return res.status(400).json({ error: "Invalid status" });
    const updatedAt = new Date().toISOString();
    const update = {
      $set: {
        status: req.body.status,
        updatedAt,
        ...(req.body.status === "completed" ? { completedAt: updatedAt } : {}),
      },
    };
    if (req.body.status !== "completed") update.$unset = { completedAt: "" };
    const result = await db.collection("bookings").findOneAndUpdate(
      { bookingId: req.params.id },
      update,
      { returnDocument: "after" }
    );
    if (!result) return res.status(404).json({ error: "Booking not found" });
    res.json({ booking: serializeBooking(result) });
  } catch (error) {
    next(error);
  }
});

app.post("/api/bookings/archive", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    if (!Array.isArray(req.body.bookingIds)) {
      return res.status(400).json({ error: "Choose completed bookings to archive" });
    }
    const bookingIds = [...new Set(req.body.bookingIds)];
    if (bookingIds.length === 0 || bookingIds.length > 10000 ||
        bookingIds.some(id => typeof id !== "string" || id.length > 32)) {
      return res.status(400).json({ error: "Choose completed bookings to archive" });
    }
    const archiveCutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const result = await db.collection("bookings").deleteMany({
      bookingId: { $in: bookingIds },
      status: "completed",
      completedAt: { $lte: archiveCutoff },
    });
    res.json({ deletedCount: result.deletedCount });
  } catch (error) {
    next(error);
  }
});

app.put("/api/settings", requireAuth, requireAdmin, async (req, res, next) => {
  try {
    const { settings, breaks } = req.body;
    if (!settings || !Number.isFinite(Number(settings.capacity)) ||
        !Number.isFinite(Number(settings.pricePerInterval))) {
      return res.status(400).json({ error: "Invalid settings" });
    }
    if (!isClockTime(settings.opening) || !isClockTime(settings.closing) ||
        Number(settings.capacity) < 1 ||
        Number(settings.pricePerInterval) < 0 ||
        settings.opening >= settings.closing) {
      return res.status(400).json({ error: "Business hours, price or capacity is invalid" });
    }
    if (!Array.isArray(breaks) || breaks.some(item =>
      !/^\d{2}:\d{2}$/.test(item.start) || !/^\d{2}:\d{2}$/.test(item.end) ||
      item.start >= item.end || item.start < settings.opening || item.end > settings.closing
    )) {
      return res.status(400).json({ error: "Break times must be valid and within business hours" });
    }
    await db.collection("settings").updateOne(
      { key: "business" },
      { $set: { key: "business", value: settings, capacityPolicyVersion: 1, updatedAt: new Date().toISOString() } },
      { upsert: true }
    );
    await db.collection("breaks").deleteMany({});
    if (Array.isArray(breaks) && breaks.length) {
      await db.collection("breaks").insertMany(breaks.map(item => ({
        start: item.start,
        end: item.end,
      })));
    }
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.use(express.static(path.join(__dirname, "public")));

app.use((error, _req, res, _next) => {
  console.error(error);
  const duplicate = error.code === 11000;
  res.status(duplicate ? 409 : 500).json({
    error: duplicate ? "Duplicate record" : "The server could not complete the request",
  });
});

async function start() {
  try {
    await ensureDatabase();
  } catch (error) {
    console.error(`MongoDB Atlas connection failed: ${error.message}`);
  }
  app.listen(port, "0.0.0.0", () => {
    console.log(`SBS is running at http://localhost:${port}`);
  });
}

module.exports = app;

if (require.main === module) {
  start().catch(error => {
    console.error(error.message);
    process.exit(1);
  });
}
