# Demo guide

A 20-minute walk through Parocare on a laptop, with the sample agency. Rehearse it once the evening before.

## Setup

From the repository root, with Docker running and Node 22. The seed refuses an agency that already has caregivers; pick an owner email nobody has used.

```bash
cd parocare-backend
docker compose up -d
npm run db:migrate
SEED_PASSWORD='demo-password-2026' npm run seed -- --owner owner@pacific.example.com \
  --agency "Pacific Home Care" --emails '{name}@pacific.example.com'
OPERATOR_PASSWORD='demo-password-2026' npm run provision -- operator \
  --email ops@pacific.example.com --name "Support Operator"
```

In `parocare-backend/.env` set `LOGIN_CODE_DEMO=true`, so the sign-in code shows on screen instead of needing an inbox. Keep `NODE_ENV=development` there: in production the API refuses to start with this setting.

Build once, then start three terminals. Production mode is faster and hides the Next.js developer badge.

```bash
cd parocare-web && npm run build -w @parocare/web -w @parocare/admin

cd parocare-backend && npm run dev                      # API, http://localhost:3000
cd parocare-web && npm run start -w @parocare/web      # agency app, http://localhost:3001
cd parocare-web && npm run start -w @parocare/admin    # admin portal, http://localhost:3002
```

Check before you start: `curl localhost:3000/ready` answers 200, and the login page opens.

## Accounts

All use the password `demo-password-2026`.

| Who | Email | Shows |
|---|---|---|
| Owner | `owner@pacific.example.com` | Everything; two-step sign-in |
| Admin | `admin@pacific.example.com` | Office work; two-step sign-in |
| Scheduler | `scheduler@pacific.example.com` | Office work without overrides; no code |
| Caregiver (employee) | `cara@pacific.example.com` | Phone view, clock in and out |
| Caregiver (contractor) | `priya@pacific.example.com` | Offers to accept or decline |
| Caregiver (contractor) | `sam@pacific.example.com` | Has an accepted offer for Elena Rossi |
| Parocare operator | `ops@pacific.example.com` | Admin portal, port 3002; two-step sign-in |

Use a normal window for the office and a private window, at phone width, for the caregiver. Tabs in one window share a sign-in.

## The story (about 20 minutes)

| # | Screen | Do | Say |
|---|---|---|---|
| 1 | Login, as Owner | Enter the code from the green box | "Client health data, so owners and admins confirm with a code from their email." |
| 2 | Dashboard | Point at the six counts | "What needs attention today. Uncovered counts the next 12 weeks of planned visits." |
| 3 | Clients → Margaret Chen | Profile, then Requirements, then Locations | "Allergies, medical notes and care plan in one place. EP0: never miss her visit. Prefers a female caregiver." |
| 4 | Schedule | Point at a red Problem and an orange "Check travel"; switch to Day; search "Asha" | "Problems block; travel warnings only ask you to check the drive." |
| 5 | Schedule → New visit | James Wong with Omar Haddad | Blocked: the family excluded him. Then Daniel Reyes a week away: blocked by First Aid; as Owner, override with a reason |
| 6 | Coverage | Margaret's EP0 call-off at the top; open it | "Suggestions show who is qualified, nearby and free, with the drive. Not eligible, and why, at the bottom." |
| 7 | Coverage → Elena Rossi, 22 Dec | Offer history: Sam accepted; press Confirm | "Contractors get offers, not orders. Nothing counts as covered until the office confirms." |
| 8 | Phone window, Cara | My schedule → Doris Campbell | Allergies in red, care plan, Clock in, Add note. Then My availability and My time off |
| 9 | Visits, Timesheets, Billing | One exception, travel on a timesheet, an agreement's rate | "Scheduled, worked, paid and billed minutes stay separate. Invoice drafts, not payments." |
| 10 | Settings → Areas | Postal prefixes; drive times; add an address with `V6K 1A1` and no area to a client | West Side fills in. "New addresses land in the right area by themselves." |
| 11 | Import & export, Reports | Download a template; open a report | "Move in from spreadsheets; six fixed reports with CSV." |
| 12 | Admin portal, as operator | Agencies → Pacific Home Care → support session | "Parocare support is read-only, time-limited and logged, and the agency sees a banner." |

## Questions you may get

| Question | Answer |
|---|---|
| Can caregivers be tracked by GPS? | Not in Phase 1. Clock-in records time only; contractors are never tracked. |
| Does it send SMS? | Not yet: email and in-app. Phone follow-up is flagged when email fails. |
| Does it run payroll or take payments? | No. It produces approved hours and pay summaries, and invoice drafts, to use in your payroll and accounting tools. |
| Where is the data stored? | On the agency's chosen server; a Canadian region keeps it in Canada for BC privacy law. Not decided yet. |
| Can I build my own reports? | Six fixed reports with CSV export in Phase 1. |
| What if two schedulers edit the same visit? | The second save is refused with a message to reload; nothing is lost silently. |
| Is two-step sign-in for everyone? | Owners and admins now. Others can be added if the agency wants. |
| How does it handle overtime? | Not calculated yet. Hours per week are shown against preferred hours. Founder to decide. |
| Can a family see the schedule? | No client portal in Phase 1. |
| What happens when a caregiver calls off? | Shown in step 6: the visit goes to Coverage with suggestions, EP0 first. |

When you don't know: "Good question. I'll confirm with the founder and come back to you." Write it down.

## Tips

- Lead with a problem the agency has today, such as a call-off at 7 a.m., and show how Parocare finds cover.
- Say what is deliberately not in Phase 1 before they ask: SMS, payroll, payments, a report builder, GPS tracking.
- Sample addresses get their areas from their postal codes, except Walter Price's in Burnaby, which has no area on purpose. An agency seeded before this change still has the old addresses.
- Some sample visits use their status as the service name, such as "Offer accepted". It's sample data.
- The code in demo mode changes each sign-in. If the page sits for over 10 minutes, sign in again: "Send a new code" does not extend the time.
- If something errors, move on and come back to it; don't debug on stage. Keep the API terminal visible to you, not the audience.
