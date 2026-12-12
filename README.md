# SBS — Time Slot Booking

A responsive time-slot booking application with customer, employee, and admin panels.

## Quick start

```bash
npm install
cp .env.example .env
# Set MongoDB credentials, SESSION_SECRET, and the initial admin password in .env
npm start
```

Open `http://localhost:4173`.

Customers, employees, and administrators use the same **Log in** page. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` before the first start; the initial admin account is created in MongoDB once. Admins can create employee accounts, and employees can create one-use offline booking QR codes.

If a customer or employee forgets their password, an admin can create a one-time reset link in the Customers or Employees section and send it to them manually. The link expires after one hour, and creating a new one invalidates the old link. Email delivery is not configured.

New account passwords (including the initial admin password), password resets, and password changes must be at least 8 characters and include an uppercase letter, a lowercase letter, a number, and a symbol.

## Deploy to Vercel

Import this GitHub repository into Vercel. Add `MONGODB_URI`, `MONGODB_DB`, `SESSION_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `APP_BASE_URL` in the Vercel project’s Environment Variables settings, then deploy. Set `APP_BASE_URL` to the deployed HTTPS URL so QR codes and password reset links use the right address. Never commit `.env` or paste secrets into GitHub.

The deployed URL is public, but customers, employees, and admins still need an SBS account to use protected features. Guest booking is available only through an active employee QR code.

## Documentation

- [AI_CONTEXT.md](AI_CONTEXT.md) — project handoff and working context for future AI assistance.
- [APPLICATION_DESIGN_BRIEF.md](APPLICATION_DESIGN_BRIEF.md) — shareable product and design requirements.
- [AGENT_PROGRESS.md](AGENT_PROGRESS.md) — implementation and progress tracker for an AI coding agent.
- [PROJECT_GUIDE.md](PROJECT_GUIDE.md) — architecture, features, setup, and production guidance for developers.

## Scope

This version does not assign fixed seats, does not support cancellation, and leaves online payment as a future feature. Customers can book online or scan an employee-generated QR code to submit guest details and choose a slot. Offline QR codes are unique, single-use, and expire after 30 minutes. It supports configurable capacity, office-hours booking, and pay-at-office reservations.