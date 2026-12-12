# SBS — Application Design Brief

## What to Build

Design a responsive web application for booking short office appointments. A customer selects a date and an available 10-minute start time, confirms the booking, then pays at the office.

The product is called **SBS**. It is an Indian business application: show prices in Indian rupees (₹) and use India business time (`Asia/Kolkata`).

**Important:** this is a time-slot and capacity system, not a numbered-seat reservation app. Do not add a seat map, seat numbers, customer cancellation, refunds, online payments, or automatic email/SMS notifications.

## People Who Use It

### Customer

- Create an account with name, phone, location, email, and password.
- Log in through the shared login screen.
- Select a date and time, review the booking summary and estimated price, then confirm.
- View booking history and update profile or password.
- Customers cannot cancel bookings.

### Employee

- Log in through the shared login screen.
- Create a QR code or booking link for a walk-in guest.
- Each QR code works once and expires after 30 minutes.
- Change their password.

### Guest

- Open a currently active employee QR link without an account.
- Choose an available date and time and submit name, phone, email, and location.
- See a clear booking confirmation.
- Guest bookings are marked as offline QR bookings and visible to the admin.

### Administrator

- Log in through the shared login screen.
- View a dashboard with customer, active-booking, today-booking, and revenue summaries.
- View customers and employees; create employees and one-time password reset links.
- View all bookings and update status to Confirmed, Completed, or Expired.
- Configure opening/closing times, breaks, price per 30 minutes, and overlapping capacity.
- Change the admin password.
- Review old completed bookings, download a CSV, then explicitly confirm deletion.

## Main Screens

1. **Home:** short product introduction, “Reserve a time slot” call to action, a visual preview of slots, and login/get-started navigation.
2. **Shared login and registration:** one login form for customers, employees, and admins; customer signup with clear strong-password requirements.
3. **Customer booking:** seven-day date strip, start-time grid, status for available/full/break slots, and a summary card showing date, time, and estimated charge.
4. **Customer bookings and profile:** booking history, profile editing, and password change.
5. **Guest QR booking:** QR expiry notice, date/time selection, guest contact form, booking summary, and confirmation.
6. **Employee desk:** create and share a one-time QR code; show expiry and explain how a guest uses it.
7. **Admin dashboard:** sidebar navigation to dashboard, customers, bookings, employees, and settings; use tables and summary cards for management tasks.

## Booking and Availability Rules

- A booking lasts exactly 10 minutes; start times are spaced 10 minutes apart.
- Admin-configured opening/closing hours define the daily schedule.
- A slot overlapping a configured break is unavailable.
- A booking consumes one unit of capacity for its full duration. Check overlapping bookings, not only identical start times.
- Capacity defaults to one. Admins may raise it.
- Price is based on the configured price per 30 minutes: `(10 / 30) × price per 30 minutes`, rounded to the nearest whole rupee. For example, ₹50 per 30 minutes gives ₹17 for one booking.
- Use `Asia/Kolkata` as the business timezone.
- Do not offer past dates. For today, hide any slot whose start time has already arrived. At exactly 2:00 PM, 2:00 PM is unavailable and 2:10 PM is the next possible start time.
- Recheck availability on the server when confirming a booking. A slot may fill or pass while the customer is viewing it.
- The same booking rules apply to customer bookings and guest bookings through employee QR codes.

## Password Requirements

All new accounts, password resets, and password changes require:

- At least 8 characters.
- At least one uppercase letter.
- At least one lowercase letter.
- At least one number.
- At least one symbol.

Validate on both the client and server. Never store plain-text passwords.

## Booking Status and Retention

- Supported statuses are Confirmed, Completed, and Expired.
- Do not offer cancellation or refund actions.
- When a booking is marked Completed, record its completion time.
- Completed bookings at least 30 days old can be exported to CSV. The admin must download/save the CSV and confirm before those bookings are deleted. Do not delete customer accounts as part of this archive flow.

## Visual and Interaction Style

- Clean, reassuring, business-friendly, and easy to use on mobile.
- Use the existing SBS identity: orange primary actions (`#EF7D32`), dark navy text/sidebar (`#101828`), white cards, and a pale gray page background (`#F7F8FA`).
- Use DM Sans for body text and Manrope for headings.
- Use a sticky top navigation bar, rounded cards/buttons, generous spacing, readable labels, and clear success/error feedback.
- Keep date and time selection obvious; distinguish selected, available, full, break, and elapsed slots accessibly.
- On small screens, stack layouts and keep booking actions and forms easy to reach.
- Include loading, empty, expired-QR, unavailable-slot, and booking-confirmation states.

## Implementation Reference

The current application uses static HTML/CSS/JavaScript, an Express API, MongoDB Atlas, bcryptjs, signed HttpOnly cookies, and locally generated QR codes. The main files are `public/index.html`, `public/styles.css`, `public/app.js`, and `server.js`. A recreation should keep secrets out of frontend code and environment files out of source control.
