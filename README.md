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

## Documentation

- [AGENT_PROGRESS.md](AGENT_PROGRESS.md) — implementation and progress tracker for an AI coding agent.
- [PROJECT_GUIDE.md](PROJECT_GUIDE.md) — architecture, features, setup, and production guidance for developers.

## Scope

This version does not assign fixed seats, does not support cancellation, and leaves online payment as a future feature. Customers can book online or scan an employee-generated QR code to submit guest details and choose a slot. Offline QR codes are unique, single-use, and expire after 30 minutes. It supports configurable capacity, office-hours booking, and pay-at-office reservations.