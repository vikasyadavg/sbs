const APP = {
  name: "SBS",
  currency: "INR",
};
const BUSINESS_TIME_ZONE = "Asia/Kolkata";
const PASSWORD_REQUIREMENTS = "At least 8 characters, including an uppercase letter, a lowercase letter, a number, and a symbol.";

const defaults = {
  settings: {
    opening: "10:00",
    closing: "20:00",
    pricePerInterval: 50,
    capacity: 1,
  },
  breaks: [
    { id: "break-1", start: "14:00", end: "15:00" },
  ],
  users: [],
  employees: [],
  bookings: [],
  archiveCandidates: [],
  archiveUntrackedCount: 0,
  availability: [],
};

let state = structuredClone(defaults);
let databaseStatus = "checking";
let session = null;
try {
  const savedSession = localStorage.getItem("sbs-session");
  session = savedSession ? JSON.parse(savedSession) : null;
  if (!session || typeof session !== "object") session = null;
} catch {
  localStorage.removeItem("sbs-session");
  session = null;
}
let adminSession = session?.role === "admin";
const offlineToken = new URLSearchParams(location.search).get("offlineToken");
let resetToken = new URLSearchParams(location.search).get("resetToken") || "";
let activePage = offlineToken ? "offline-booking" : resetToken ? "reset-password" : location.hash.replace("#", "") || "home";
let lastBookingConfirmation = null;
let employeeQr = null;
let generatedPasswordReset = null;
let skipNextBookingRefresh = false;
let archiveDownloadReady = false;
let archiveAutoDownloadStarted = false;
let downloadedArchiveIds = new Set();
let offlineQrInfo = null;
let offlineQrError = "";
let offlineBookingReceipt = null;
let offlineBookingMessage = "";
let offlineCustomerDraft = {};
let offlineSelectedDate = "";
let offlineSelectedTime = "";

function saveState() {
  localStorage.setItem("sbs-state", JSON.stringify(state));
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error("The server returned an invalid response");
  }
  if (!response.ok) {
    const error = new Error(data.error || "Request failed");
    error.status = response.status;
    throw error;
  }
  return data;
}

function isStrongPassword(password) {
  return typeof password === "string" &&
    password.length >= 8 &&
    /[a-z]/.test(password) &&
    /[A-Z]/.test(password) &&
    /\d/.test(password) &&
    /[^A-Za-z0-9\s]/.test(password);
}

async function loadAtlasState() {
  routes();
  if (!session) {
    try {
      const health = await api("/api/health");
      databaseStatus = health.ok ? "online" : "offline";
    } catch {
      databaseStatus = "offline";
    }
    routes();
    return;
  }

  try {
    const data = await api("/api/bootstrap");
    const settings = { ...defaults.settings, ...data.settings };
    state = {
      settings,
      breaks: data.breaks,
      users: data.users,
      employees: data.employees || [],
      bookings: data.bookings,
      archiveCandidates: data.archiveCandidates || [],
      archiveUntrackedCount: data.archiveUntrackedCount || 0,
      availability: data.availability,
    };
    databaseStatus = "online";
    if (adminSession && state.archiveCandidates.length && !archiveAutoDownloadStarted) {
      archiveAutoDownloadStarted = true;
      downloadArchiveCsv();
    }
    routes();
  } catch (error) {
    databaseStatus = "offline";
    if (error.status === 401) {
      session = null;
      adminSession = false;
      generatedPasswordReset = null;
      localStorage.removeItem("sbs-session");
      activePage = "login";
    }
    routes();
    console.warn(error.message);
  }
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[char]);
}

function rupees(value) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(value);
}

function parseTime(time) {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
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

function isPastSlot(date, time) {
  const now = businessDateTimeParts();
  const today = `${now.year}-${now.month}-${now.day}`;
  const currentMinutes = Number(now.hour) * 60 + Number(now.minute) + Number(now.second) / 60;
  return date < today || (date === today && parseTime(time) <= currentMinutes);
}

function formatTime(time) {
  let [hour, minute] = time.split(":").map(Number);
  const period = hour >= 12 ? "PM" : "AM";
  hour = hour % 12 || 12;
  return `${hour}:${String(minute).padStart(2, "0")} ${period}`;
}

function addMinutes(time, minutes) {
  const total = parseTime(time) + minutes;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function timeSlots() {
  const slots = [];
  const step = 10;
  for (let time = parseTime(state.settings.opening); time < parseTime(state.settings.closing); time += step) {
    slots.push(`${String(Math.floor(time / 60)).padStart(2, "0")}:${String(time % 60).padStart(2, "0")}`);
  }
  return slots;
}

function isBreakTime(time, duration = 10) {
  const start = parseTime(time);
  const end = start + duration;
  return state.breaks.some(breakItem => start < parseTime(breakItem.end) && end > parseTime(breakItem.start));
}

function getBookedCount(date, time, duration = 10) {
  const start = parseTime(time);
  const end = start + duration;
  if (state.availability.length) {
    return state.availability
      .filter(item => item.date === date && parseTime(item.time) < end && parseTime(item.end) > start)
      .reduce((sum, item) => sum + item.count, 0);
  }
  return state.bookings.filter(booking =>
    booking.date === date && booking.status === "confirmed" &&
    parseTime(booking.time) < end && parseTime(booking.end) > start
  ).length;
}

function isSlotAvailable(date, time, duration = 10) {
  if (isPastSlot(date, time) || isBreakTime(time, duration) ||
      parseTime(time) + duration > parseTime(state.settings.closing)) return false;
  return getBookedCount(date, time, duration) < state.settings.capacity;
}

function routes() {
  if (activePage === "offline-booking") return renderOfflineBooking();
  if (activePage === "reset-password") return renderAuth();
  if (activePage.startsWith("admin")) {
    if (!adminSession) {
      activePage = "login";
      renderAuth();
      return;
    }
    return renderAdmin();
  }
  if (activePage.startsWith("employee")) {
    if (session?.role !== "employee") {
      activePage = "login";
      renderAuth();
      return;
    }
    return renderEmployee();
  }
  if (["login", "register", "forgot"].includes(activePage)) return renderAuth();
  if (["profile", "bookings", "booking"].includes(activePage)) {
    if (session?.role !== "customer") {
      activePage = "login";
      renderAuth();
      return;
    }
    return renderCustomer();
  }
  return renderHome();
}

function topbar() {
  const loggedIn = Boolean(session);
  const statusLabel = databaseStatus === "online" ? "Database online" : databaseStatus === "checking" ? "Connecting…" : "Database offline";
  const statusClass = databaseStatus === "online" ? "database-online" : "database-offline";
  return `
    <header class="topbar">
      <button class="brand" onclick="navigate('home')" aria-label="SBS home">
        <span class="brand-mark">S</span><span>SBS</span>
      </button>
      <nav class="nav-actions">
        ${loggedIn ? `
          ${adminSession
            ? `<button class="btn btn-secondary" onclick="navigate('admin-dashboard')">Dashboard</button>
              <button class="btn btn-secondary" onclick="logout()">Log out</button>`
            : session.role === "employee"
              ? `<button class="btn btn-secondary" onclick="navigate('employee-dashboard')">Employee desk</button>
                <button class="btn btn-secondary" onclick="logout()">Log out</button>`
            : `<button class="btn btn-secondary hide-mobile" onclick="navigate('booking')">New booking</button>
              <button class="btn btn-secondary hide-mobile" onclick="navigate('bookings')">My bookings</button>
              <button class="btn btn-secondary" onclick="navigate('profile')">${esc(String(session.name || "Account").split(" ")[0])}</button>
              <button class="btn btn-secondary" onclick="logout()">Log out</button>`}
        ` : `
          <button class="btn btn-secondary" onclick="navigate('login')">Log in</button>
          <button class="btn btn-primary" onclick="navigate('register')">Get started</button>
        `}
      </nav>
      <span class="database-status ${statusClass}" title="${statusLabel}">${statusLabel}</span>
    </header>`;
}

function disclaimer() {
  return `<div class="disclaimer"><strong>Disclaimer:</strong> This application is provided as a booking management tool. Availability, opening hours, pricing, and policies are controlled by the business. Confirm all details with the office before travel. Online payments and email notifications are not enabled.</div>`;
}

function footer() {
  return `<footer class="footer"><span>© ${new Date().getFullYear()} SBS</span><span>Simple time-slot booking</span></footer>`;
}

function renderHome() {
  document.getElementById("app").innerHTML = `
    <div class="app-shell">
      ${topbar()}
      <main>
        <section class="hero">
          <div>
            <div class="eyebrow">Book in seconds</div>
            <h1>Your time, reserved.</h1>
            <p class="hero-copy">Choose an available slot, confirm your details, and arrive at the office. No account? Register first; no seat selection and no cancellation needed.</p>
            <div class="hero-actions">
              <button class="btn btn-primary" onclick="${session ? "navigate('booking')" : "navigate('register')"}">Reserve a time slot →</button>
              <button class="btn btn-secondary" onclick="navigate('bookings')">View my bookings</button>
            </div>
          </div>
          <div class="hero-card">
            <div class="hero-card-head">
              <div><span style="color:#98a2b3;font-size:13px">Today</span><h2 style="margin:5px 0 0">Available slots</h2></div>
              <span class="live-pill">● Live</span>
            </div>
            <div class="slot-preview">
              ${timeSlots().slice(0, 6).map(time => `<div class="slot-preview-item"><span style="color:#98a2b3;font-size:12px">${isBreakTime(time) ? "Unavailable" : "Available"}</span><strong>${formatTime(time)}</strong></div>`).join("")}
            </div>
          </div>
        </section>
      </main>
      ${disclaimer()}
      ${footer()}
    </div>`;
}

function renderAuth() {
  const mode = activePage;
  if (mode === "login") {
    return authCard("Welcome back", "Customers, administrators, and employees use the same sign-in.", `
      <form class="form-grid" onsubmit="login(event)">
        <div class="field"><label>Email address</label><input name="email" type="email" placeholder="you@example.com" required /></div>
        <div class="field"><label>Password</label><input name="password" type="password" placeholder="Your password" required /></div>
        <button class="link-button" type="button" onclick="navigate('forgot')">Forgot password?</button>
        <button class="btn btn-primary" type="submit">Log in</button>
      </form>
      <p style="text-align:center;margin-bottom:0">New here? <button class="link-button" onclick="navigate('register')">Create an account</button></p>`);
  }
  if (mode === "forgot") {
    return authCard("Reset password", "Contact the business administrator and ask them to create a password reset link for your account.", `
      <p style="text-align:center;margin-bottom:0"><button class="link-button" onclick="navigate('login')">Back to log in</button></p>`);
  }
  if (mode === "reset-password") {
    return authCard("Choose a new password", "Set a new password for your customer account.", `
      <form class="form-grid" onsubmit="submitPasswordReset(event)">
        <div class="field"><label>New password</label><input name="newPassword" type="password" minlength="8" autocomplete="new-password" required /><small>${PASSWORD_REQUIREMENTS}</small></div>
        <div class="field"><label>Confirm new password</label><input name="confirmPassword" type="password" minlength="8" autocomplete="new-password" required /></div>
        <button class="btn btn-primary" type="submit">Reset password</button>
      </form>
      <p style="text-align:center;margin-bottom:0"><button class="link-button" onclick="navigate('login')">Back to log in</button></p>`);
  }
  return authCard("Create your account", "Only one account is needed for every booking.", `
    <form class="form-grid" onsubmit="register(event)">
      <div class="field"><label>Full name</label><input name="name" autocomplete="name" required /></div>
      <div class="form-row">
        <div class="field"><label>Mobile number</label><input name="phone" inputmode="tel" minlength="10" required /></div>
        <div class="field"><label>Location</label><input name="location" required /></div>
      </div>
      <div class="field"><label>Email address</label><input name="email" type="email" autocomplete="email" required /></div>
      <div class="form-row">
        <div class="field"><label>Password</label><input name="password" type="password" minlength="8" autocomplete="new-password" required /><small>${PASSWORD_REQUIREMENTS}</small></div>
        <div class="field"><label>Confirm password</label><input name="confirm" type="password" minlength="8" autocomplete="new-password" required /></div>
      </div>
      <button class="btn btn-primary" type="submit">Create account</button>
    </form>
    <p style="text-align:center;margin-bottom:0">Already registered? <button class="link-button" onclick="navigate('login')">Log in</button></p>`);
}

function authCard(title, subtitle, content) {
  document.getElementById("app").innerHTML = `<div class="app-shell">${topbar()}<main class="page"><div class="card form-card"><div class="eyebrow">Account</div><h1>${title}</h1><p>${subtitle}</p>${content}</div>${disclaimer()}</main></div>`;
}

function renderCustomer() {
  if (!session) {
    activePage = "login";
    renderAuth();
    return;
  }
  if (activePage === "profile") return renderProfile();
  if (activePage === "bookings") return renderBookings();
  renderBooking();
}

function nextDates(count = 14) {
  const dates = [];
  const now = businessDateTimeParts();
  const today = new Date(Number(now.year), Number(now.month) - 1, Number(now.day), 12);
  for (let i = 0; i < count; i++) {
    const date = new Date(today);
    date.setDate(today.getDate() + i);
    dates.push(date);
  }
  return dates;
}

function dateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

let selectedDate = dateKey(nextDates()[0]);
let selectedStart = "";

function renderBooking() {
  const dates = nextDates(7);
  const duration = 10;
  if (!selectedStart || !isSlotAvailable(selectedDate, selectedStart, duration)) {
    selectedStart = timeSlots().find(time => isSlotAvailable(selectedDate, time, duration)) || "";
  }
  const amount = (duration / 30) * state.settings.pricePerInterval;
  document.getElementById("app").innerHTML = `
    <div class="app-shell">${topbar()}<main class="page">
      <div class="page-heading"><div><div class="eyebrow">New reservation</div><h1>Choose a time</h1></div></div>
      <div class="booking-layout">
        <div>
          <section class="card booking-section">
            <h3>Select date</h3>
            <div class="date-strip">
              ${dates.map(date => {
                const key = dateKey(date);
                return `<button class="date-button ${key === selectedDate ? "active" : ""}" onclick="selectDate('${key}')"><span>${date.toLocaleDateString("en-IN",{weekday:"short"})}</span><strong>${date.getDate()} ${date.toLocaleDateString("en-IN",{month:"short"})}</strong></button>`;
              }).join("")}
            </div>
          </section>
          <section class="card booking-section" style="margin-top:16px">
            <h3>Select start time</h3>
            <div class="slot-grid">
              ${timeSlots().filter(time => !isPastSlot(selectedDate, time)).map(time => {
                const booked = getBookedCount(selectedDate, time, duration) >= state.settings.capacity;
                const disabled = !isSlotAvailable(selectedDate, time, duration);
                const status = booked ? "Booked / unavailable" : disabled ? "Unavailable" : "Available";
                return `<button class="slot-button ${selectedStart === time ? "active" : ""}" ${disabled ? "disabled" : ""} aria-label="${formatTime(time)}: ${status}" onclick="selectTime('${time}')"><strong>${formatTime(time)}</strong><small>${status}</small></button>`;
              }).join("")}
            </div>
          </section>
        </div>
        <aside class="card summary">
          <h3 style="margin:0">Booking summary</h3>
          <dl>
            <div class="summary-row"><dt>Date</dt><dd>${new Date(selectedDate + "T12:00:00").toLocaleDateString("en-IN",{day:"numeric",month:"long",year:"numeric"})}</dd></div>
            <div class="summary-row"><dt>Time</dt><dd>${selectedStart ? formatTime(selectedStart) + " – " + formatTime(addMinutes(selectedStart,duration)) : "Select a time"}</dd></div>
            <div class="summary-row total-row"><dt>Estimated charge</dt><dd>${rupees(amount)}</dd></div>
          </dl>
          <div class="notice" style="margin-bottom:12px"><strong>Payment:</strong> Online payment is coming later. Pay at the office when you arrive.</div>
          <button class="btn btn-primary" style="width:100%" ${selectedStart ? "" : "disabled"} onclick="confirmBooking()">Confirm booking</button>
        </aside>
      </div>
      ${disclaimer()}
    </main></div>`;
}

function renderOfflineBooking() {
  const app = document.getElementById("app");
  if (offlineBookingReceipt) {
    const booking = offlineBookingReceipt;
    app.innerHTML = `<div class="app-shell">${topbar()}<main class="page">
      <div class="card form-card offline-receipt">
        <div class="eyebrow">Offline reservation</div><h1>Booking confirmed</h1>
        <p>Your booking is confirmed. Please arrive at the office at the selected time.</p>
        <div class="notice"><strong>${esc(booking.id)}</strong><br>${new Date(booking.date + "T12:00:00").toLocaleDateString("en-IN",{day:"numeric",month:"long",year:"numeric"})}, ${formatTime(booking.time)}–${formatTime(booking.end)}</div>
      </div>${disclaimer()}
    </main></div>`;
    return;
  }
  if (offlineQrError) {
    app.innerHTML = `<div class="app-shell">${topbar()}<main class="page">
      <div class="card form-card"><div class="eyebrow">Offline booking</div><h1>QR code unavailable</h1><p>${esc(offlineQrError)}</p><p>Please ask the employee to create a new QR code.</p></div>
    </main></div>`;
    return;
  }
  if (!offlineQrInfo) {
    app.innerHTML = `<div class="app-shell">${topbar()}<main class="page"><div class="card form-card"><h1>Loading booking form…</h1></div></main></div>`;
    return;
  }

  const dates = nextDates(7);
  if (!dates.some(date => dateKey(date) === offlineSelectedDate)) offlineSelectedDate = dateKey(dates[0]);
  if (!offlineSelectedTime || !isSlotAvailable(offlineSelectedDate, offlineSelectedTime, 10)) {
    offlineSelectedTime = timeSlots().find(time => isSlotAvailable(offlineSelectedDate, time, 10)) || "";
  }
  const amount = (10 / 30) * state.settings.pricePerInterval;
  app.innerHTML = `
    <div class="app-shell">${topbar()}<main class="page">
      <div class="page-heading"><div><div class="eyebrow">Offline booking</div><h1>Choose a time and enter your details</h1></div></div>
      <div class="card booking-section">
        <div class="notice" style="margin-bottom:18px">This one-time QR code expires at ${new Date(offlineQrInfo.expiresAt).toLocaleTimeString("en-IN",{hour:"numeric",minute:"2-digit"})}. Payment is made at the office.</div>
        ${offlineBookingMessage ? `<div class="notice offline-error" style="margin-bottom:18px">${esc(offlineBookingMessage)}</div>` : ""}
        <h3>Select date</h3>
        <div class="date-strip">
          ${dates.map(date => {
            const key = dateKey(date);
            return `<button type="button" class="date-button ${key === offlineSelectedDate ? "active" : ""}" onclick="selectOfflineDate('${key}')"><span>${date.toLocaleDateString("en-IN",{weekday:"short"})}</span><strong>${date.getDate()} ${date.toLocaleDateString("en-IN",{month:"short"})}</strong></button>`;
          }).join("")}
        </div>
        <h3 style="margin-top:22px">Select start time</h3>
        <div class="slot-grid offline-slot-grid">
          ${timeSlots().filter(time => !isPastSlot(offlineSelectedDate, time)).map(time => {
            const booked = getBookedCount(offlineSelectedDate, time, 10) >= state.settings.capacity;
            const disabled = !isSlotAvailable(offlineSelectedDate, time, 10);
            const status = booked ? "Booked / unavailable" : disabled ? "Unavailable" : "Available";
            return `<button type="button" class="slot-button ${offlineSelectedTime === time ? "active" : ""}" ${disabled ? "disabled" : ""} aria-label="${formatTime(time)}: ${status}" onclick="selectOfflineTime('${time}')"><strong>${formatTime(time)}</strong><small>${status}</small></button>`;
          }).join("")}
        </div>
      </div>
      <div class="booking-layout offline-booking-layout" style="margin-top:16px">
        <form id="offline-customer-form" class="card booking-section form-grid" onsubmit="submitOfflineBooking(event)">
          <h3>Customer details</h3>
          <div class="form-row">
            <div class="field"><label>Full name</label><input name="name" autocomplete="name" value="${esc(offlineCustomerDraft.name)}" required /></div>
            <div class="field"><label>Mobile number</label><input name="phone" type="tel" autocomplete="tel" value="${esc(offlineCustomerDraft.phone)}" required /></div>
          </div>
          <div class="field"><label>Email address</label><input name="email" type="email" autocomplete="email" value="${esc(offlineCustomerDraft.email)}" required /></div>
          <div class="field"><label>Location</label><input name="location" autocomplete="address-level2" value="${esc(offlineCustomerDraft.location)}" required /></div>
          <button class="btn btn-primary" type="submit" ${offlineSelectedTime ? "" : "disabled"}>Confirm offline booking</button>
        </form>
        <aside class="card summary">
          <h3 style="margin:0">Booking summary</h3>
          <dl>
            <div class="summary-row"><dt>Date</dt><dd>${new Date(offlineSelectedDate + "T12:00:00").toLocaleDateString("en-IN",{day:"numeric",month:"long",year:"numeric"})}</dd></div>
            <div class="summary-row"><dt>Time</dt><dd>${offlineSelectedTime ? formatTime(offlineSelectedTime) + " – " + formatTime(addMinutes(offlineSelectedTime,10)) : "No available time"}</dd></div>
            <div class="summary-row total-row"><dt>Estimated charge</dt><dd>${rupees(amount)}</dd></div>
          </dl>
          <div class="notice">No account is needed. Your contact details will be shared with the business administrator for this reservation.</div>
        </aside>
      </div>${disclaimer()}
    </main></div>`;
}

function selectOfflineDate(date) {
  saveOfflineCustomerDraft();
  offlineSelectedDate = date;
  offlineSelectedTime = "";
  offlineBookingMessage = "";
  renderOfflineBooking();
}

function selectOfflineTime(time) {
  saveOfflineCustomerDraft();
  offlineSelectedTime = time;
  offlineBookingMessage = "";
  renderOfflineBooking();
}

function saveOfflineCustomerDraft() {
  const formElement = document.getElementById("offline-customer-form");
  if (!formElement) return;
  const form = new FormData(formElement);
  offlineCustomerDraft = {
    name: form.get("name"),
    phone: form.get("phone"),
    email: form.get("email"),
    location: form.get("location"),
  };
}

async function loadOfflineBooking() {
  if (!offlineToken) {
    offlineQrError = "This booking QR code is invalid.";
    routes();
    return;
  }
  try {
    offlineQrInfo = await api("/api/offline-booking/" + encodeURIComponent(offlineToken));
    databaseStatus = "online";
    offlineQrError = "";
    state = {
      ...state,
      settings: { ...defaults.settings, ...offlineQrInfo.settings },
      breaks: offlineQrInfo.breaks,
      availability: offlineQrInfo.availability,
    };
    routes();
  } catch (error) {
    databaseStatus = error.status ? "online" : "offline";
    offlineQrInfo = null;
    offlineQrError = error.message;
    routes();
  }
}

async function submitOfflineBooking(event) {
  event.preventDefault();
  const form = new FormData(event.target);
  offlineCustomerDraft = {
    name: form.get("name"),
    phone: form.get("phone"),
    email: form.get("email"),
    location: form.get("location"),
  };
  try {
    const { booking } = await api("/api/offline-booking/" + encodeURIComponent(offlineToken), {
      method: "POST",
      body: JSON.stringify({ ...offlineCustomerDraft, date: offlineSelectedDate, time: offlineSelectedTime }),
    });
    offlineBookingReceipt = booking;
    offlineBookingMessage = "";
    renderOfflineBooking();
  } catch (error) {
    offlineBookingMessage = error.message;
    if (error.status === 409 && error.message === "This time slot is full") {
      await loadOfflineBooking();
      offlineBookingMessage = "That time was just booked. Please choose another available time.";
      renderOfflineBooking();
    } else {
      renderOfflineBooking();
    }
  }
}

function selectDate(date) {
  selectedDate = date;
  selectedStart = timeSlots().find(time => isSlotAvailable(selectedDate, time, 10)) || "";
  renderBooking();
}

function selectTime(time) {
  selectedStart = time;
  renderBooking();
}

function confirmBooking() {
  if (!selectedStart || !isSlotAvailable(selectedDate, selectedStart, 10)) {
    toast("This time slot is no longer available.");
    return;
  }
  const duration = 10;
  const amount = (duration / 30) * state.settings.pricePerInterval;
  const bookingPayload = {
    date: selectedDate,
    time: selectedStart,
    duration,
  };
  api("/api/bookings", {
    method: "POST",
    body: JSON.stringify(bookingPayload),
  }).then(({ booking }) => {
    lastBookingConfirmation = booking;
    loadAtlasState().then(() => {
      toast("Booking confirmed.");
      navigate("bookings");
    });
  }).catch(error => toast(error.message));
}

function renderBookings() {
  const bookings = state.bookings.filter(booking => booking.userId === session.id).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
  const confirmation = lastBookingConfirmation
    ? `<div class="notice booking-confirmation"><strong>${getBookedCount(lastBookingConfirmation.date, lastBookingConfirmation.time, 10) >= state.settings.capacity ? "Booked / unavailable" : "Booking confirmed"}</strong><br>${new Date(lastBookingConfirmation.date + "T12:00:00").toLocaleDateString("en-IN",{day:"numeric",month:"long",year:"numeric"})}, ${formatTime(lastBookingConfirmation.time)}–${formatTime(lastBookingConfirmation.end)}.</div>`
    : "";
  document.getElementById("app").innerHTML = `
    <div class="app-shell">${topbar()}<main class="page">
      <div class="page-heading"><div><div class="eyebrow">Reservations</div><h1>My bookings</h1></div><button class="btn btn-primary" onclick="navigate('booking')">New booking</button></div>
      ${confirmation}
      <div class="card table-wrap">
        ${bookings.length ? `<table><thead><tr><th>Booking</th><th>Date</th><th>Time</th><th>Amount</th><th>Payment</th><th>Status</th></tr></thead><tbody>
          ${bookings.map(booking => `<tr><td><strong>${esc(booking.id)}</strong></td><td>${new Date(booking.date+"T12:00:00").toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric"})}</td><td>${formatTime(booking.time)} – ${formatTime(booking.end)}</td><td>${rupees(booking.amount)}</td><td>${esc(booking.method)}</td><td><span class="status status-${esc(booking.status)}">${esc(booking.status)}</span></td></tr>`).join("")}
        </tbody></table>` : `<div class="empty"><h3>No bookings yet</h3><p>Choose a time slot to make your first reservation.</p><button class="btn btn-primary" onclick="navigate('booking')">Book now</button></div>`}
      </div>${disclaimer()}
    </main></div>`;
}

function renderProfile() {
  document.getElementById("app").innerHTML = `
    <div class="app-shell">${topbar()}<main class="page"><div class="card form-card"><div class="eyebrow">Account</div><h1>Profile</h1>
      <form class="form-grid" onsubmit="updateProfile(event)">
        <div class="field"><label>Full name</label><input name="name" value="${esc(session.name)}" required /></div>
        <div class="field"><label>Mobile number</label><input name="phone" value="${esc(session.phone)}" required /></div>
        <div class="field"><label>Location</label><input name="location" value="${esc(session.location)}" required /></div>
        <div class="field"><label>Email address</label><input value="${esc(session.email)}" disabled /></div>
        <button class="btn btn-primary" type="submit">Save changes</button>
        <button class="btn btn-secondary" type="button" onclick="logout()">Log out</button>
      </form>
    </div>
    <div class="card form-card" style="margin-top:16px"><h2>Change password</h2>
      <form class="form-grid" onsubmit="changePassword(event)">
        <div class="field"><label>Current password</label><input name="currentPassword" type="password" autocomplete="current-password" required /></div>
        <div class="field"><label>New password</label><input name="newPassword" type="password" minlength="8" autocomplete="new-password" required /><small>${PASSWORD_REQUIREMENTS}</small></div>
        <div class="field"><label>Confirm new password</label><input name="confirmPassword" type="password" minlength="8" autocomplete="new-password" required /></div>
        <button class="btn btn-primary" type="submit">Update password</button>
      </form>
    </div>${disclaimer()}</main></div>`;
}

function renderAdmin() {
  const section = activePage.replace("admin-", "");
  const sections = {
    dashboard: "Dashboard",
    users: "Customers",
    bookings: "Bookings",
    employees: "Employees",
    settings: "Settings",
  };
  document.getElementById("app").innerHTML = `
    <div class="app-shell">${topbar()}<div class="sidebar-layout">
      <aside class="sidebar">
        ${Object.entries(sections).map(([key,label]) => `<button class="sidebar-link ${section===key?"active":""}" onclick="navigate('admin-${key}')">${label}</button>`).join("")}
      </aside>
      <main class="admin-content">${archivePanel()}${adminSection(section)}</main>
    </div></div>`;
}

function archivePanel() {
  if (state.archiveCandidates.length) {
    return `<div class="card archive-panel">
      <div><strong>${state.archiveCandidates.length} completed booking${state.archiveCandidates.length === 1 ? "" : "s"} reached the 30-day archive period.</strong>
        <p>A CSV download starts when you sign in. Save it before confirming deletion; only these completed bookings will be removed. Customer accounts are kept.</p>
      </div>
      <div class="archive-actions">
        <button class="btn btn-secondary" onclick="downloadArchiveCsv()">Download CSV again</button>
        <button class="btn btn-danger" onclick="confirmArchiveDeletion()" ${archiveDownloadReady && state.archiveCandidates.every(booking => downloadedArchiveIds.has(booking.id)) ? "" : "disabled"}>I saved the CSV — delete archived bookings</button>
      </div>
    </div>`;
  }
  if (state.archiveUntrackedCount) {
    return `<div class="notice archive-warning">${state.archiveUntrackedCount} completed booking${state.archiveUntrackedCount === 1 ? "" : "s"} lack a completion timestamp and will be kept until their completion date can be verified.</div>`;
  }
  return "";
}

function csvCell(value) {
  let text = String(value ?? "");
  if (/^\s*[=+\-@]/.test(text)) text = "'" + text;
  return `"${text.replace(/"/g, '""')}"`;
}

function downloadArchiveCsv() {
  const bookings = state.archiveCandidates;
  if (!bookings.length) return;
  const columns = [
    ["Booking ID", "id"],
    ["Customer name", "customerName"],
    ["Phone", "customerPhone"],
    ["Email", "customerEmail"],
    ["Location", "customerLocation"],
    ["Date", "date"],
    ["Start time", "time"],
    ["End time", "end"],
    ["Amount", "amount"],
    ["Payment method", "method"],
    ["Status", "status"],
    ["Source", "source"],
    ["Created at", "createdAt"],
    ["Completed at", "completedAt"],
  ];
  const csv = [
    columns.map(([label]) => csvCell(label)).join(","),
    ...bookings.map(booking => columns.map(([, key]) => csvCell(booking[key])).join(",")),
  ].join("\r\n");
  const blobUrl = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = `sbs-completed-bookings-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  downloadedArchiveIds = new Set(bookings.map(booking => booking.id));
  archiveDownloadReady = true;
  if (activePage.startsWith("admin")) renderAdmin();
}

function confirmArchiveDeletion() {
  if (!archiveDownloadReady || !state.archiveCandidates.length ||
      !state.archiveCandidates.every(booking => downloadedArchiveIds.has(booking.id))) {
    return toast("Download the archive before deleting these bookings.");
  }
  const bookingIds = state.archiveCandidates.map(booking => booking.id);
  if (!window.confirm(`Delete ${bookingIds.length} archived completed booking(s) from the database? Customer accounts will be kept.`)) return;
  api("/api/bookings/archive", {
    method: "POST",
    body: JSON.stringify({ bookingIds }),
  }).then(({ deletedCount }) => {
    archiveDownloadReady = false;
    downloadedArchiveIds.clear();
    loadAtlasState().then(() => toast(`${deletedCount} archived booking(s) deleted.`));
  }).catch(error => toast(error.message));
}

function renderEmployee() {
  document.getElementById("app").innerHTML = `
    <div class="app-shell">${topbar()}<main class="page">
      <div class="page-heading"><div><div class="eyebrow">Employee desk</div><h1>Offline booking</h1></div></div>
      <div class="card employee-qr-card">
        <div>
          <h2>Create a customer QR code</h2>
          <p>Customers scan the code, choose an available time, and enter their contact details. Each code can confirm one booking and expires after 30 minutes.</p>
          <button class="btn btn-primary" onclick="generateEmployeeQr()">Create unique QR code</button>
        </div>
        ${employeeQr ? `<div class="employee-qr-result">
          <img src="${employeeQr.qrCode}" alt="One-time offline booking QR code" />
          <div class="notice">Expires ${new Date(employeeQr.expiresAt).toLocaleTimeString("en-IN",{hour:"numeric",minute:"2-digit"})}. Share this code with one customer.</div>
          <button class="btn btn-secondary" onclick="copyEmployeeQrLink()">Copy booking link</button>
        </div>` : ""}
      </div>
      <div class="notice" style="margin-top:16px">Customer details and confirmed offline bookings are visible to the administrator in the Bookings section.</div>
      <div class="card setting-box" style="margin-top:16px"><h3>Change employee password</h3>
        <form class="form-grid" onsubmit="changePassword(event)">
          <div class="field"><label>Current password</label><input name="currentPassword" type="password" autocomplete="current-password" required /></div>
          <div class="field"><label>New password</label><input name="newPassword" type="password" minlength="8" autocomplete="new-password" required /><small>${PASSWORD_REQUIREMENTS}</small></div>
          <div class="field"><label>Confirm new password</label><input name="confirmPassword" type="password" minlength="8" autocomplete="new-password" required /></div>
          <button class="btn btn-primary" type="submit">Update password</button>
        </form>
      </div>
    </main></div>`;
}

function adminSection(section) {
  if (section === "users") return `
    <div class="page-heading"><div><div class="eyebrow">Customer management</div><h1>Customers</h1></div></div>
    <div class="card table-wrap"><table><thead><tr><th>Name</th><th>Phone</th><th>Email</th><th>Location</th><th>Status</th><th>Action</th></tr></thead><tbody>
      ${state.users.map(user => `<tr><td>${esc(user.name)}</td><td>${esc(user.phone)}</td><td>${esc(user.email)}</td><td>${esc(user.location)}</td><td><span class="status status-confirmed">${user.verified ? "Verified" : "Unverified"}</span></td><td><button class="btn btn-secondary btn-small" onclick="createAccountPasswordReset('users','${esc(user.id)}')">Create reset link</button></td></tr>`).join("")}
    </tbody></table></div>
    ${passwordResetPanel()}`;
  if (section === "bookings") return `
    <div class="page-heading"><div><div class="eyebrow">Reservations</div><h1>All bookings</h1></div></div>
    <div class="card table-wrap"><table><thead><tr><th>Booking</th><th>Customer contact</th><th>Date</th><th>Time</th><th>Amount</th><th>Payment</th><th>Source</th><th>Status</th><th>Action</th></tr></thead><tbody>
      ${state.bookings.map(booking => `<tr><td><strong>${esc(booking.id)}</strong></td><td><strong>${esc(booking.customerName)}</strong><small class="booking-contact">${esc(booking.customerPhone)} · ${esc(booking.customerEmail)}</small><small class="booking-contact">${esc(booking.customerLocation)}</small></td><td>${esc(booking.date)}</td><td>${formatTime(booking.time)} – ${formatTime(booking.end)}</td><td>${rupees(booking.amount)}</td><td>${esc(booking.method)}</td><td>${booking.source === "offline" ? "Offline QR" : "Online"}</td><td><span class="status status-${esc(booking.status)}">${esc(booking.status)}</span></td><td><select onchange="updateBookingStatus('${booking.id}',this.value)"><option value="confirmed" ${booking.status==="confirmed"?"selected":""}>Confirmed</option><option value="completed" ${booking.status==="completed"?"selected":""}>Completed</option><option value="expired" ${booking.status==="expired"?"selected":""}>Expired</option></select></td></tr>`).join("")}
    </tbody></table></div>`;
  if (section === "employees") return `
    <div class="page-heading"><div><div class="eyebrow">Staff access</div><h1>Employees</h1></div></div>
    <div class="card setting-box"><h3>Create employee account</h3>
      <form class="form-grid" onsubmit="createEmployee(event)">
        <div class="form-row">
          <div class="field"><label>Employee name</label><input name="name" required /></div>
          <div class="field"><label>Email address</label><input name="email" type="email" required /></div>
        </div>
        <div class="field"><label>Temporary password</label><input name="password" type="password" minlength="8" autocomplete="new-password" required /><small>${PASSWORD_REQUIREMENTS}</small></div>
        <button class="btn btn-primary" type="submit">Create employee</button>
      </form>
    </div>
    <div class="card table-wrap" style="margin-top:16px"><table><thead><tr><th>Name</th><th>Email</th><th>Created</th><th>Action</th></tr></thead><tbody>
      ${state.employees.map(employee => `<tr><td>${esc(employee.name)}</td><td>${esc(employee.email)}</td><td>${new Date(employee.createdAt).toLocaleDateString("en-IN")}</td><td><button class="btn btn-secondary btn-small" onclick="createAccountPasswordReset('employees','${esc(employee.id)}')">Create reset link</button></td></tr>`).join("")}
    </tbody></table></div>
    ${passwordResetPanel()}`;
  if (section === "settings") return `
    <div class="page-heading"><div><div class="eyebrow">Business configuration</div><h1>Settings</h1></div></div>
    <form onsubmit="saveSettings(event)">
      <div class="settings-grid">
        <div class="card setting-box"><h3>Business hours</h3>
          <div class="form-grid"><div class="field"><label>Opening time</label><input name="opening" type="time" value="${esc(state.settings.opening)}" /></div><div class="field"><label>Closing time</label><input name="closing" type="time" value="${esc(state.settings.closing)}" /></div></div>
        </div>
        <div class="card setting-box"><h3>Slot configuration</h3>
          <div class="form-grid">
            <div class="notice">Each reservation lasts 10 minutes. Start times are offered in 10-minute intervals.</div>
            <div class="field"><label>Price per 30 minutes (₹)</label><input name="pricePerInterval" type="number" min="0" step="1" value="${esc(state.settings.pricePerInterval)}" required /></div>
            <div class="field"><label>Capacity per overlapping time</label><input name="capacity" type="number" min="1" step="1" value="${esc(state.settings.capacity)}" required /></div>
          </div>
        </div>
      </div>
      <div class="card setting-box" style="margin-top:16px"><h3>Break times</h3><div class="form-grid" id="break-list">${state.breaks.map((breakItem,index)=>`<div class="form-row break-row"><div class="field"><label>Break ${index+1} start</label><input type="time" value="${esc(breakItem.start)}" data-break="${index}" data-part="start" required /></div><div class="field"><label>Break ${index+1} end</label><input type="time" value="${esc(breakItem.end)}" data-break="${index}" data-part="end" required /></div><button class="btn btn-danger btn-small break-remove" type="button" onclick="removeBreak(${index})">Remove</button></div>`).join("")}</div><button class="btn btn-secondary btn-small" style="margin-top:12px" type="button" onclick="addBreak()">Add break</button></div>
      <button class="btn btn-primary" style="margin-top:16px" type="submit">Save settings</button>
    </form>
    <div class="card setting-box" style="margin-top:16px"><h3>Admin password</h3>
      <form class="form-grid" onsubmit="changePassword(event)">
        <div class="field"><label>Current password</label><input name="currentPassword" type="password" autocomplete="current-password" required /></div>
        <div class="field"><label>New password</label><input name="newPassword" type="password" minlength="8" autocomplete="new-password" required /><small>${PASSWORD_REQUIREMENTS}</small></div>
        <div class="field"><label>Confirm new password</label><input name="confirmPassword" type="password" minlength="8" autocomplete="new-password" required /></div>
        <button class="btn btn-primary" type="submit">Update password</button>
      </form>
    </div>`;
  const today = new Date().toISOString().slice(0,10);
  const confirmed = state.bookings.filter(booking => booking.status === "confirmed").length;
  const todayBookings = state.bookings.filter(booking => booking.date === today).length;
  const revenue = state.bookings.filter(booking => booking.status === "confirmed" || booking.status === "completed").reduce((sum,booking)=>sum+booking.amount,0);
  const recentRows = state.bookings.slice(0,8).map(booking =>
    `<tr><td>${esc(booking.id)}</td><td>${esc(booking.customerName)}</td><td>${esc(booking.date)}</td><td>${formatTime(booking.time)}</td><td><span class="status status-${esc(booking.status)}">${esc(booking.status)}</span></td></tr>`
  ).join("");
  return `
    <div class="page-heading"><div><div class="eyebrow">Overview</div><h1>Dashboard</h1></div></div>
    <div class="grid-4">
      <div class="card stat-card"><span>Total customers</span><strong>${state.users.length}</strong></div>
      <div class="card stat-card"><span>Active bookings</span><strong>${confirmed}</strong></div>
      <div class="card stat-card"><span>Bookings today</span><strong>${todayBookings}</strong></div>
      <div class="card stat-card"><span>Projected revenue</span><strong>${rupees(revenue)}</strong></div>
    </div>
    <div class="card table-wrap" style="margin-top:16px"><div style="padding:18px 16px;border-bottom:1px solid var(--line)"><strong>Recent bookings</strong></div><table><thead><tr><th>Booking</th><th>Customer</th><th>Date</th><th>Time</th><th>Status</th></tr></thead><tbody>
      ${recentRows}
    </tbody></table></div>`;
}

function navigate(page, skipBookingRefresh = false) {
  if (page === activePage) {
    if (page === "booking" && session) loadAtlasState();
    else routes();
    return;
  }
  skipNextBookingRefresh = page === "booking" && skipBookingRefresh;
  location.hash = page;
  activePage = page;
  routes();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function register(event) {
  event.preventDefault();
  const form = new FormData(event.target);
  if (!isStrongPassword(form.get("password"))) return toast(PASSWORD_REQUIREMENTS);
  if (form.get("password") !== form.get("confirm")) return toast("Passwords do not match.");
  api("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      name: form.get("name"),
      phone: form.get("phone"),
      email: form.get("email"),
      location: form.get("location"),
      password: form.get("password"),
    }),
  }).then(({ user }) => {
    session = user;
    localStorage.setItem("sbs-session", JSON.stringify(session));
    toast("Account created.");
    loadAtlasState().then(() => navigate("booking", true));
  }).catch(error => toast(error.message));
}

function login(event) {
  event.preventDefault();
  const form = new FormData(event.target);
  api("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: form.get("email"), password: form.get("password") }),
  }).then(({ user }) => {
    session = user;
    adminSession = user.role === "admin";
    generatedPasswordReset = null;
    if (adminSession) {
      archiveDownloadReady = false;
      archiveAutoDownloadStarted = false;
      downloadedArchiveIds.clear();
    }
    localStorage.setItem("sbs-session", JSON.stringify(session));
    toast("Welcome back.");
    const destination = adminSession ? "admin-dashboard" : user.role === "employee" ? "employee-dashboard" : "booking";
    loadAtlasState().then(() => navigate(destination, destination === "booking"));
  }).catch(error => toast(error.message));
}

function submitPasswordReset(event) {
  event.preventDefault();
  const form = new FormData(event.target);
  const newPassword = form.get("newPassword");
  if (!isStrongPassword(newPassword)) return toast(PASSWORD_REQUIREMENTS);
  if (newPassword !== form.get("confirmPassword")) return toast("Passwords do not match.");
  api("/api/auth/reset-password", {
    method: "POST",
    body: JSON.stringify({ token: resetToken, newPassword }),
  }).then(() => {
    const url = new URL(location.href);
    url.searchParams.delete("resetToken");
    history.replaceState(null, "", url.pathname + url.search + url.hash);
    navigate("login");
    toast("Password updated. You can now log in.");
  }).catch(error => toast(error.message));
}

function logout() {
  api("/api/auth/logout", { method: "POST" }).catch(error => console.warn(error.message));
  session = null;
  adminSession = false;
  archiveDownloadReady = false;
  archiveAutoDownloadStarted = false;
  downloadedArchiveIds.clear();
  generatedPasswordReset = null;
  localStorage.removeItem("sbs-session");
  navigate("home");
}

function createAccountPasswordReset(collection, accountId) {
  api(`/api/${collection}/${encodeURIComponent(accountId)}/password-reset`, { method: "POST" }).then(data => {
    generatedPasswordReset = data;
    renderAdmin();
    toast("Password reset link created.");
  }).catch(error => toast(error.message));
}

function passwordResetPanel() {
  if (!generatedPasswordReset) {
    return `<div class="notice" style="margin-top:16px">Create a one-hour password reset link here, then copy and send it to the account holder yourself. No email is sent automatically.</div>`;
  }
  return `<div class="card setting-box" style="margin-top:16px"><h3>Password reset link for ${esc(generatedPasswordReset.email)}</h3>
    <p>Copy and send this link to the account holder. It expires ${new Date(generatedPasswordReset.expiresAt).toLocaleString("en-IN")} and creating another link invalidates this one.</p>
    <div class="form-row"><div class="field"><label>Reset link</label><input value="${esc(generatedPasswordReset.resetUrl)}" readonly /></div>
    <button class="btn btn-secondary" type="button" onclick="copyPasswordResetLink()">Copy link</button></div>
  </div>`;
}

async function copyPasswordResetLink() {
  try {
    await navigator.clipboard.writeText(generatedPasswordReset.resetUrl);
    toast("Password reset link copied.");
  } catch {
    toast("Could not copy the link. Select and copy it manually.");
  }
}

function createEmployee(event) {
  event.preventDefault();
  const form = new FormData(event.target);
  if (!isStrongPassword(form.get("password"))) return toast(PASSWORD_REQUIREMENTS);
  api("/api/employees", {
    method: "POST",
    body: JSON.stringify({
      name: form.get("name"),
      email: form.get("email"),
      password: form.get("password"),
    }),
  }).then(() => {
    loadAtlasState().then(() => toast("Employee account created."));
  }).catch(error => toast(error.message));
}

function generateEmployeeQr() {
  api("/api/employee/qr", { method: "POST" }).then(data => {
    employeeQr = data;
    renderEmployee();
  }).catch(error => toast(error.message));
}

async function copyEmployeeQrLink() {
  try {
    await navigator.clipboard.writeText(employeeQr.url);
    toast("Booking link copied.");
  } catch {
    toast("Could not copy the link. You can scan or open the QR code instead.");
  }
}

function updateProfile(event) {
  event.preventDefault();
  const form = new FormData(event.target);
  api("/api/users/" + encodeURIComponent(session.id), {
    method: "PATCH",
    body: JSON.stringify({
      name: form.get("name"),
      phone: form.get("phone"),
      location: form.get("location"),
    }),
  }).then(({ user }) => {
    session = user;
    localStorage.setItem("sbs-session", JSON.stringify(session));
    loadAtlasState().then(() => {
      toast("Profile updated.");
      navigate("profile");
    });
  }).catch(error => toast(error.message));
}

function changePassword(event) {
  event.preventDefault();
  const form = new FormData(event.target);
  const newPassword = form.get("newPassword");
  if (!isStrongPassword(newPassword)) return toast(PASSWORD_REQUIREMENTS);
  if (newPassword !== form.get("confirmPassword")) return toast("New passwords do not match.");
  api("/api/auth/password", {
    method: "POST",
    body: JSON.stringify({
      currentPassword: form.get("currentPassword"),
      newPassword,
    }),
  }).then(() => {
    event.target.reset();
    toast("Password updated successfully.");
  }).catch(error => toast(error.message));
}

function addBreak() {
  state.breaks.push({ id: `new-${Date.now()}`, start: "", end: "" });
  renderAdmin();
}

function removeBreak(index) {
  state.breaks.splice(index, 1);
  renderAdmin();
}

function saveSettings(event) {
  event.preventDefault();
  const form = new FormData(event.target);
  const opening = form.get("opening");
  const closing = form.get("closing");
  if (parseTime(opening) >= parseTime(closing)) return toast("Opening time must be before closing time.");
  const settings = {
    opening,
    closing,
    pricePerInterval: Number(form.get("pricePerInterval")),
    capacity: Number(form.get("capacity")),
  };
  const breaks = [];
  document.querySelectorAll("[data-break]").forEach(input => {
    const index = Number(input.dataset.break);
    breaks[index] ||= {};
    breaks[index][input.dataset.part] = input.value;
  });
  api("/api/settings", {
    method: "PUT",
    body: JSON.stringify({ settings, breaks }),
  }).then(() => {
    loadAtlasState().then(() => toast("Settings saved."));
  }).catch(error => toast(error.message));
}

function updateBookingStatus(id, status) {
  api("/api/bookings/" + encodeURIComponent(id) + "/status", {
    method: "PATCH",
    body: JSON.stringify({ status }),
  }).then(() => {
    loadAtlasState().then(() => toast("Booking status updated."));
  }).catch(error => toast(error.message));
}

function toast(message) {
  const region = document.getElementById("toast-region");
  const item = document.createElement("div");
  item.className = "toast";
  item.textContent = message;
  region.appendChild(item);
  setTimeout(() => item.remove(), 3200);
}

window.addEventListener("hashchange", () => {
  activePage = location.hash.replace("#", "") || "home";
  if (activePage === "booking" && session && !skipNextBookingRefresh) loadAtlasState();
  else routes();
  skipNextBookingRefresh = false;
});

window.addEventListener("focus", () => {
  if (activePage === "booking" && session) loadAtlasState();
});

if (activePage === "offline-booking") loadOfflineBooking();
else loadAtlasState();
