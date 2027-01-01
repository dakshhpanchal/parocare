# Steps 8 to 12 of Meri's review — 1 January 2027

Built on branch `feat/review-steps-8-12`, on top of steps 1–7 (fork PR #1). Numbers below are those in `Parocare review – meri list (step by step).pdf`. Regression tests are in `parocare-backend/tests/review-steps.integration.test.ts`, `tests/review-rules.test.ts` and `tests/review-money-rules.test.ts`.

Checked on PGlite only: Docker was off, so the 74 PostgreSQL tests and the Playwright end-to-end run were skipped. Run them before release.

## Step 8 — Caregiver app

- Notices name the visit as people say it: "Mon 2 Feb, 9:00 AM–11:00 AM". In the app they also name the client. Email and phone follow-ups never do, because some recipients may not see clients (new `notifications.email_body`, migration 0029).
- A visit inside approved time off shows "Time off approved · office is finding cover".
- An offer can't be answered twice by a double tap.
- Signing out goes to the sign-in page without sending you back where you were.
- On phones, inputs use 16 px text (no zoom), and date and time fields fit the screen.

## Step 9 — Verification, timesheets and billing

- A clock-in long before the start is flagged ("Clocked in 11 h 13 min before the scheduled start"). Short and long visits say "Worked X of Y scheduled".
- The office can correct the clock-in time as well as the clock-out. The clock record itself never changes, and a reason is kept.
- "Not worked" is allowed after a clock-in, for people who may correct clock times.
- Leaving early asks the caregiver why. The reason is kept as a visit note and is optional, so a press always counts.
- Visits page: search, issue filter, bulk "Accept N as clocked", and durations in hours and minutes.
- Timesheets: Visits, Payable and Overtime columns. The period page lists the visits still to decide and has a payroll CSV.
- Billing agreements:
  - rounding up, to the nearest step, or down (migration 0030);
  - a rate is never changed in place once it is in use. "Change from a date" ends the old agreement and starts a new one.
- Invoice drafts: show time, service and caregiver, list what was left out and why, and download as CSV.

## Step 10 — Incidents and reports

- Incidents have:
  - a type (incident, complaint, medication, mistake, other);
  - when it happened and when the office found out (migration 0031);
  - a link to one of the client's visits that day.
- The incident list can be searched and filtered by type, severity, client and caregiver.
- Severity has no default, and its meaning is shown.
- An incident needs an owner before it can be resolved.
- Dashboard:
  - shows offers waiting for an answer and the visits you are finding cover for;
  - uses correct singular and plural ("1 open incident");
  - the credentials card opens the credentials report.
- Reports:
  - a period picker (this week, last 14 days, this month, last month, custom). The period is written into the CSV and its filename;
  - plain words instead of codes, and hours and dollars instead of minutes and cents;
  - one row per call-off;
  - columns on screen match the CSV;
  - a note explains that "Approved work hours" counts approved periods only.
- Not done: 10.9 (an import test) needs Meri's sample file.

## Step 11 — Admin portal

- Operator sign-in already needed an emailed code, and support access was already read-only on the server.
- Support sessions:
  - the owner is told in the app and by email. The email leaves out the reason, which may name a client;
  - no agency approval is needed;
  - an operator can have only one session open at a time. A new one ends the older;
  - the reason must be at least 20 characters;
  - every agency page opened is recorded and listed on the session;
  - lists show agency and operator names.
- Agencies:
  - created with a province and a Canadian timezone (migration 0032);
  - a name already in use is refused;
  - the agency page shows the owner, their email and sign-in state, and the number of people with an account.
- Not done: recording the screen of support sessions (it was only a proposal), and removing test agencies (only with explicit approval).

## Step 12 — Whole application

- **Audit log for owners and admins:** a new `agency.audit.read` permission. It shows who did what and when, by name, and which fields changed, never their values. It can be filtered by person, record and dates, and other agencies' entries never appear.
- **Demo data:** clients in Richmond (a new area) and North Vancouver, as well as Vancouver, New Westminster and Burnaby.
- **One date and time format everywhere** (`packages/ui/src/dates.ts`, used by the agency app and the admin portal): dates "2 Feb 2026", days "Mon 2 Feb", times "9:00 AM", moments "2 Feb 2026, 9:00 AM". This covers clock-ins, notes, change history, call times, timesheets, credentials, notices and the admin lists, and the backend's visit-change text and refusals. Time fields you type into still take 24-hour "09:00".
- **Search:** billing agreements, invoice drafts and the coverage queue now have a search box, like clients, caregivers, incidents, visits and the audit log. Short lists inside one record (contacts, addresses, engagements) and the pay-period list have none.
- **Email failure flow:** already covered by `tests/notifications.integration.test.ts`: retries, a phone follow-up when email keeps failing (acceptance scenario H), success on a later attempt, a manual retry, or recording that someone phoned.
- **Fixed on the way:** the visit review dialog could show a correctly clocked time as "Corrected", because it filled its fields before the clock records arrived. It now waits for them.
- **FD-6** turned out to be Meri's label for a finding, not a missing document. People without the skill were already no longer shown as suitable; the long "Not eligible" list on the cover page is now closed until opened.
- **Not done:** the founder's own acceptance run, which only the founder can do.

## Earlier decisions built here

- **FD-7:** employees can be offered a visit as well as assigned. Contractors are offered only.
- **Employee location check** (founder §6.3, migration 0033):
  - OFF by default, with an agency setting and a radius (50–2000 m, default 200);
  - the office puts a pin on each client address (latitude and longitude);
  - for employees only, the phone is asked for its position once per press, and the caregiver is told why;
  - a press more than the radius away (plus up to 100 m for a weak fix), or with no location shared, is flagged on the Visits page;
  - a contractor's position is never kept.
