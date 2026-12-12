# SBS Project Context for Future AI Help

When continuing this project in a new chat, tell the assistant:

> Read `AI_CONTEXT.md` and `PROJECT_GUIDE.md` first, then inspect the current Git status and continue my requested change without overwriting unrelated work.

This file is a project handoff, not automatic model memory. It gives a future assistant the main product decisions and working context.

## Product

- SBS is a responsive time-slot booking application for a business in India.
- Customers reserve a time, not a numbered or physical seat. Capacity controls how many reservations can overlap.
- Business time is `Asia/Kolkata`; prices use INR.
- Reservations are fixed at 10 minutes, with start times every 10 minutes.
- Today's slots that have already started are unavailable. For example, at 2:00 PM, the next start time is 2:10 PM. The server must enforce this as well as the UI.
- Opening/closing hours, breaks, price, and capacity are managed by an admin.
- Customers pay at the office. Online payments, cancellation, email/SMS notifications, and booking refunds are not part of the current product.
- Passwords set for new accounts, resets, or changes require at least 8 characters and an uppercase letter, a lowercase letter, a number, and a symbol.
- See `PROJECT_GUIDE.md` for the fuller product and operating rules.

## Roles

- **Customer:** register/login, update profile, book an available time, see booking history, and change password.
- **Employee:** login, create a unique single-use QR booking link for a walk-in customer, and change password.
- **Guest:** use an active employee QR link to submit contact details and book without creating an account.
- **Admin:** manage customers, employees, bookings, business hours, breaks, price, capacity, and password reset links; review archived bookings.

## Technical Context

- Frontend: static HTML, CSS, and browser JavaScript in `public/`.
- Backend: Express app in `server.js`.
- Database: MongoDB Atlas.
- Password hashing: bcryptjs.
- QR codes: locally generated with the `qrcode` package.
- Authentication: signed HttpOnly session cookie.
- Main local run command: `npm start` (after local environment configuration).
- Never inspect, paste, commit, or share `.env` values or other credentials.

## Existing Visual Direction

- Friendly, clean booking/dashboard interface.
- DM Sans body text and Manrope headings.
- Warm orange primary actions, dark navy text/sidebar, white cards, and a light gray page background.
- Rounded cards and controls, clear slot/date buttons, strong labels, and responsive layouts for mobile.
- Follow `public/styles.css` and existing UI patterns rather than introducing a new visual system.

## Working Preferences

- Make the requested change directly when the requirement is clear; keep the scope focused.
- Preserve the existing product rules above and check related customer, employee, guest, and admin paths when a change affects them.
- Validate changes with the smallest relevant check and report what changed and what was checked in plain, concise language.
- After making a requested project change, validate it and publish the intended changes to the configured GitHub branch. Check branch/status first, and do not include unrelated edits.
- Never publish `.env` files, credentials, or other secrets. Safe placeholder updates to `.env.example` are allowed.
