# Slot Booking Application — Project Guide

## Overview

SBS is a responsive time-slot reservation application. It does not assign fixed seats: customers reserve a time window up to a configurable capacity.

## What the Application Includes

### Customer

- Registration and login
- Forgot-password request screen
- Profile management
- Date selection
- Time-slot selection
- Break-time exclusion
- Automatic price calculation
- Booking confirmation
- Booking history
- Pay-at-office workflow
- Guest booking from an employee QR code without creating an account

### Employee

- Shared login page with role-restricted employee access
- One-use QR generation for offline guest bookings
- Employee password changes

### Admin

- Admin login through the shared login form
- Admin password changes from Settings
- Dashboard summary
- Customer list with one-hour, one-time password reset links that admins can copy and send manually
- Employee account creation and list with password reset links
- All-booking list
- Booking status management
- 30-day completed-booking archive download and confirmed deletion
- Opening and closing hours
- Break periods
- Fixed 10-minute booking duration
- Start times spaced 10 minutes apart
- Base price
- Capacity per time slot

### Explicitly Removed

- Customer cancellation
- Admin cancellation
- Cancelled booking status
- Refund workflow

These features should remain absent unless the business owner explicitly changes the policy in the future.

## Running the Application

```bash
npm install
cp .env.example .env
# Configure Atlas credentials, session secret, and initial admin password in .env
npm start
```

Then open `http://localhost:4173`.

If customers scan QR codes from another device or admins share reset links, set `APP_BASE_URL` to a URL that device can reach (for example, the deployed HTTPS address or a LAN address). If unset, links use the host name used to open SBS.

Customers create an account from the registration screen. Customers, employees, and admins use the same login screen. The first admin is seeded once using `ADMIN_EMAIL` and `ADMIN_PASSWORD` from `.env`; admins can update their password under Settings. If a customer or employee forgets their password, an admin can create a one-time reset link from the Customers or Employees section and send it manually. Links expire after one hour; creating another link invalidates the previous one. SBS does not send reset emails automatically.

Passwords used for new account creation (including the initial admin account), password reset, or password change must be at least 8 characters and include an uppercase letter, a lowercase letter, a number, and a symbol.

Admins create employee accounts from the Employees section. Employees sign in through the same login screen, then create a QR code from the Employee desk. Each QR code is unique, single-use, and expires after 30 minutes. Scanning opens a guest form where the customer chooses an available date and time and enters their name, phone, email, and location. The resulting booking and customer contact details appear in the administrator's bookings list.

Account and booking data is stored in MongoDB Atlas when the server is running with `MONGODB_URI` configured.

### Completed-booking archive

When an administrator signs in, SBS automatically downloads a CSV containing completed bookings whose `completedAt` timestamp is at least 30 days old. The administrator must save the file and confirm deletion in the admin panel before those bookings are removed from MongoDB. Customer accounts are retained. Completed bookings without a known completion timestamp are excluded and shown as untracked. Changing a booking to Completed records its completion time.

### Vercel deployment

Vercel detects the exported Express app in `server.js` and serves assets from `public/`. Import the GitHub repository and add `MONGODB_URI`, `MONGODB_DB`, `SESSION_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `APP_BASE_URL` through the Vercel dashboard. Set `APP_BASE_URL` to the deployed HTTPS address. Do not commit `.env` or send environment values through chat. The application URL is public; application features still require the appropriate SBS account, except for single-use offline booking QR links.

## Pricing Model

All reservations last 10 minutes. The price uses a 30-minute base unit:

Start times are spaced 10 minutes apart.

```text
Estimated price = (slot duration / 30) × price per 30 minutes
```

Example: with a ₹50 price per 30 minutes, a 10-minute booking is rounded to ₹17.

## Capacity Model

The application is not a fixed-seat system. Each booking consumes one unit of capacity for its whole duration. Capacity defaults to one, so a confirmed booking makes the slot unavailable; administrators may raise capacity when simultaneous bookings are intended. The server checks availability against all overlapping confirmed reservations.

Capacity is checked server-side. For high-concurrency production use, make this check and the booking insert atomic with a MongoDB transaction or equivalent capacity-reservation design.

## State and Data

SBS stores application data in MongoDB Atlas. A signed, HttpOnly cookie stores the login session; the browser stores only the display identity.

MongoDB collections:

- `users`
- `admins`
- `employees`
- `bookings`
- `settings`
- `breaks`
- `offlineQrTokens` (stores hashed QR tokens and expiry state)
- Customer and employee records store only a hash and expiry for an active password-reset token

## Application Architecture

- HTML/CSS/JavaScript frontend
- Express API
- MongoDB Atlas
- bcrypt password hashing
- Local QR-code generation
- Signed HttpOnly login cookie
- Razorpay can be added later for online payment

## Booking Rule

Before accepting a booking, the server checks:

1. The user is authenticated, or an active one-use employee QR token is supplied.
2. The date is today or a future date, and a booking for today starts strictly after the current business time (Asia/Kolkata). Past dates and today's elapsed start times are unavailable.
3. The start time is not in a break.
4. The end time is before closing time.
5. The booking is exactly 10 minutes and the start time follows the 10-minute spacing.
6. Current confirmed bookings are below capacity.
7. The reservation is inserted successfully.

Offline QR tokens store only a hash of the random token. They can create one booking and are automatically removed after their 30-minute expiry.

## Security and Disclaimer

Before deployment:

- Set a unique, strong `SESSION_SECRET`.
- Change the initial admin password after first sign-in.
- Hash passwords through bcrypt (already used).
- Enable verified email where required.
- Use server authorization and Row Level Security.
- Validate every admin action.
- Do not store API secrets in JavaScript.
- Inform customers that confirmation, opening hours, and office policy must be checked directly with the business.
