# Agent Development Progress

## Purpose

This file is for the coding agent and maintainer to track implementation status. Update this file after each development phase.

## Product Decisions

- Application: time-slot booking.
- No fixed seat is selected.
- One time slot has a configurable capacity.
- Customers can book and view bookings.
- Customers cannot cancel bookings.
- Admin can manage users, settings, bookings, and statuses.
- Admin can create employee accounts; employees can create single-use offline booking QR codes.
- QR customers can book as guests and their contact details are available to the admin.
- Completed bookings are exported after 30 days and deleted only after admin confirmation.
- Online payment is intentionally not implemented yet.
- Customers may pay at the office.
- User and admin authentication use MongoDB Atlas and signed HttpOnly cookies.

## Production Notes

The application uses an Express API with MongoDB Atlas for users, admins, employees, bookings, settings, breaks, and expiring offline QR tokens. Configure Atlas, `SESSION_SECRET`, and the one-time admin seed credentials in `.env`.

## Phase Tracking

| Phase | Status | Work |
|---|---|---|
| Project structure | Complete | Static HTML, CSS, and JavaScript application |
| Customer registration | Complete | MongoDB account creation and HttpOnly session |
| Customer login | Complete | Shared login form for customers, employees, and admins |
| Forgot password | Complete | Admin-created one-hour customer and employee reset links; manually shared, stored as hashes, and usable once |
| Customer profile | Complete | Profile update and password change |
| Slot booking | Complete | Date, fixed 10-minute duration, price, overlapping capacity, break checks |
| Double-booking protection | Demo complete | Capacity check in the application; production requires database transaction |
| Booking history | Complete (demo) | Customer booking list |
| Cancellation | Removed | No cancel action is implemented |
| Admin login | Complete | Initial account seeded from environment; shared login form |
| Admin dashboard | Complete | Summary cards and recent bookings |
| Employee accounts | Complete | Admin creates employee logins and reset links; employees can change passwords |
| Offline QR booking | Complete | Unique 30-minute QR codes, guest details, single-use booking flow |
| Booking retention | Complete | 30-day completion-based CSV export; deletion requires admin confirmation |
| Vercel readiness | Complete | Express auto-detection, public assets, and secret-excluding deployment config |
| Customer management | Complete (demo) | Read customer records and create password reset links |
| Booking management | Complete (demo) | Confirmed, completed, and expired statuses |
| Opening and closing hours | Complete | Editable admin settings |
| Break management | Complete | Admin can add, edit, and remove breaks |
| Capacity management | Complete | Editable capacity across overlapping reservations |
| Price management | Complete | Editable 30-minute base price; bookings are fixed at 10 minutes |
| Reports | Partial | Dashboard summaries only |
| Online payment | Pending | Razorpay or another provider to be added later |
| Email / SMS notifications | Pending | Requires provider integration |
| Email verification | Pending | Demo flag only |
| Database migration | Complete | MongoDB Atlas collections are used |
| Security hardening | Pending | Server authorization, RLS, validation, secret management |
| Testing | Pending | Add unit and end-to-end tests |
| Deployment | Pending | Configure hosting and environment |

## Agent Instructions

1. Keep cancellation functionality excluded from all customer and admin UI.
2. Keep payment integration behind a separate feature module until requested.
3. Preserve time-zone and DST decisions in production; validate server-side availability.
4. Store no passwords in plain text in production.
5. Require server-side overlap and capacity checks for every booking.
6. Add migrations and seed data before replacing local demo storage.
7. Update this table when a phase changes from Pending to Complete.
