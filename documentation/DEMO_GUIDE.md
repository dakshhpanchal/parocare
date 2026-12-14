# Demo guide

A 20-minute walk through Parocare on a laptop, with the sample agency. Rehearse it once the evening before.

## The evening before

From the repository root, with Docker running and Node 22:

```bash
cd parocare-backend
docker compose up -d
npm run db:migrate
SEED_PASSWORD='demo-password-2026' npm run seed -- --owner owner@demo.example.com --agency "Pacific Home Care"
```

For the admin portal, also create a Parocare operator:

```bash
OPERATOR_PASSWORD='demo-password-2026' npm run provision -- operator --email ops@demo.example.com --name "Support Operator"
```

In `parocare-backend/.env` set `LOGIN_CODE_DEMO=true`, so the sign-in code shows on screen instead of needing an inbox. Never set it on a real server.

Start three terminals:

```bash
cd parocare-backend && npm run dev     # API, http://localhost:3000
cd parocare-web && npm run dev:web     # agency app, http://localhost:3001
cd parocare-web && npm run dev:admin   # admin portal, http://localhost:3002 (optional)
```

Open every page in the walk-through once, so the first click on stage isn't slow while the page compiles.

If the seed refuses because the agency already has caregivers, seed a fresh one: change `--owner` and add `--emails '{name}@demo2.example.com'`.

## Accounts

All use the password `demo-password-2026`.

| Who | Email | Shows |
|---|---|---|
| Owner | `owner@demo.example.com` | Everything; two-step sign-in |
| Admin | `admin@demo.example.com` | Office work; two-step sign-in |
| Scheduler | `scheduler@demo.example.com` | Office work without overrides; no code |
| Caregiver (employee) | `cara@demo.example.com` | Phone view, clock in and out |
| Caregiver (contractor) | `priya@demo.example.com` | Offers to accept or decline |
| Parocare operator | `ops@demo.example.com` | Admin portal, port 3002 |

Use a normal window for the office and a private window, at phone width, for the caregiver. Tabs in one window share a sign-in.

## The story (about 20 minutes)

1. **Sign in as the Owner.** The 6-digit code step: "health data, so owners and admins confirm with a code". Enter the code from the green box.
2. **Dashboard.** What needs attention today.
3. **Clients → Margaret Chen.** Profile with allergies, medical notes and care plan; Requirements show EP0, prefers a female caregiver; Locations show the area.
4. **Schedule.** Week and day views, search, the "Check travel" warning and red problems; open a visit to see the drawer.
5. **New visit with Daniel Reyes a week away.** Blocked by an expiring credential; as Owner, override with a reason. Then try James Wong with Omar Haddad: blocked, excluded.
6. **Coverage.** EP0 first. Open a call-off: suggestions with area and drive time, "Not eligible — why", offer to a contractor; the offer history shows when each was sent and answered.
7. **Caregiver window, Priya.** My offers → Accept. Back in the office: Confirm.
8. **Caregiver window, Cara.** Today's visit: allergies box, care plan, Clock in, add a note, Clock out. Then My availability and My time off.
9. **Verification → Timesheets → Billing.** An exception reviewed with a reason; travel pay on the timesheet; an invoice draft with rate and lines.
10. **Settings → Areas.** Postal prefixes, drive times, and the missing travel times list. Add a client address with `V6K 1A1` and no area: West Side fills in.
11. **Import & export, Reports.** CSV import with a check before saving; six fixed reports.
12. **Admin portal (optional).** Agencies, a read-only support session, and the banner the agency sees.

## Tips

- Lead with a problem the agency has today, such as a call-off at 7 a.m., and show how Parocare finds cover.
- Say what is deliberately not in Phase 1 before they ask: SMS, payroll, payments, a report builder, GPS tracking.
- If something errors, move on to the next step and come back to it; don't debug on stage.
- Write down every question you can't answer; the founder decides product rules.
- Keep the API terminal visible to you, not the audience: errors show there first.
