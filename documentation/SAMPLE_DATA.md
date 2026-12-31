# Sample data

`npm run seed` fills one agency with realistic records so anyone can try the whole product. For development only: it refuses to run in production, and it never sends email.

## Run it

From `parocare-backend`, with the database running and migrated:

```bash
SEED_PASSWORD='choose-12-characters-or-more' npm run seed -- --dry-run   # changes nothing
SEED_PASSWORD='choose-12-characters-or-more' npm run seed
```

| Option | Meaning | Default |
|---|---|---|
| `--owner` | Owner's email. If the account exists, their agency is filled; otherwise a new agency is made | `owner@demo.example.com` |
| `--agency` | Name for a new agency | `Demo Home Care` |
| `--emails` | Addresses for sample people; must contain `{name}` | `{name}@demo.example.com` |
| `--dry-run` | Does everything, then undoes it | off |

- Accounts it creates use `SEED_PASSWORD`. Existing accounts keep their passwords.
- It uses what the agency already has: an active account with the caregiver role becomes the lead caregiver, and existing active clients get visits to assign (and a sample address if they have none).
- It all saves together or not at all, and an agency that already has caregivers is refused. To start over, seed another agency with a different `--owner` and `--emails`, or recreate the local database.
- Dates are relative to the day you run it.
- **After seeding, the app behaves normally.** If SMTP is configured, your own actions, and offers reaching their deadlines (6 days), send real email. Use addresses you own, or leave SMTP blank.

## What is in it

Two weeks of worked visits, this week published, and weekly visits planned 12 weeks ahead. "Lead" is the existing caregiver account, or Cara Giver in a new agency.

| Caregiver | Situation |
|---|---|
| Lead | Employee who can sign in; has a visit today for the clock |
| Asha Patel | Employee; has called off one visit |
| Noah Kim | Employee; First Aid expires in 10 days, so later visits are open; asked for time off |
| Grace Liu | Employee, weekdays only; approved time off clashes with a visit |
| Daniel Reyes | Employee; First Aid expires in 3 days; one override |
| Omar Haddad | Employee with no availability recorded; excluded by James Wong |
| Priya Shah, Sam Okafor | Contractors who can sign in, with offers |
| Lena Fischer | Contractor who cannot sign in, so cannot get offers |
| Mia Novak | No engagement and no credentials |
| Tom Baker | Inactive |

| Area | Postal prefixes | Drive to Downtown | to West Side | to East Side |
|---|---|---|---|---|
| West Side | V6H, V6J, V6K, V6R | 15 min | | 30 min |
| Downtown | V6B, V6E, V6G, V6Z | | 15 min | 15 min |
| East Side | V5L, V5N, V5T, V5V | 15 min | 30 min | |
| New Westminster | V3L, V3M | 40 min | 45 min | 30 min |

Each address has its own postal code and gets its area from it. Doris Campbell lives in New Westminster. Margaret Chen's home is in West Side and her daughter's house in East Side. Walter Price lives in Burnaby, which no area covers, so his address shows "No area: travel unknown" on purpose. The addresses are made up: only the city and the first three characters of each postal code are meant to match real places.

Margaret Chen and Doris Campbell are EP0; Margaret prefers a female caregiver and, like Doris Campbell and Robert Singh, has allergies, medical notes and a care plan; James Wong has pets, and Asha Patel is allergic to them.

Clients cover every status: Walter Price (inquiry), Nadia Petrova (on hold), Helen Brooks (hospitalized, with an expected return date), Ruth Alvarez (discharged), and the rest active.

## Things to try

| # | As | Do this | Expect |
|---|---|---|---|
| 1 | Office | Schedule, this week and last | Assigned, open, problem, completed and cancelled visits |
| 2 | Office | Open a completed visit from last week | Clock times, scheduled against actual, notes |
| 3 | Office | Next week, **Publish week** | Refused, listing the conflicts |
| 4 | Office | Coverage | Uncovered, offers waiting, accepted, escalated and problem |
| 5 | Office | Elena Rossi's accepted offer, **Confirm** | Visit covered by Sam |
| 6 | Office | The call-off, **Find cover**, assign someone | Leaves the queue |
| 7 | Office | New visit for James Wong with Omar Haddad | Blocked: excluded |
| 8 | Office | New visit with Daniel Reyes a week away | Blocked; an owner or admin may override with a reason |
| 9 | Scheduler | The same | Blocked, with no override |
| 10 | Office | New visit with Priya Shah | Told to send an offer |
| 11 | Office | Change Margaret Chen's status | Lists the future visits affected |
| 12 | Office | Caregivers, time-off requests, **Approve** one | Two waiting. Approving lists the affected visits first |
| 13 | Office | Edit one weekly visit: this, future, entire series | Only that part changes; past visits never do |
| 14 | Lead | Today's "Clock-in test" visit | Clock in, note, clock out |
| 15 | Priya | My offers | Accept or decline the waiting one |
| 16 | Office | Coverage | EP0 visits listed first; suggestions show areas and drive time |
| 17 | Office | An open EP1 visit in Coverage, Move to another day | Moved, with the family's agreement noted |
| 18 | Office | Settings, Areas | Add an area and set drive times |
| 19 | Owner | Sign in | Asked for a 6-digit code (shown on screen when `LOGIN_CODE_DEMO=true`) |
| 20 | Lead | My availability | Set weekly hours; the office sees them at once |
| 21 | Office | A new address with postal code `V6K 1A1` and no area | West Side filled in |
| 22 | Office | Schedule, a visit right after another across town | "Check travel" warning |
| 23 | Office | New client, Margaret Chen, born 1940-03-12 | A warning, then **Add anyway** |
| 24 | Owner | Caregivers, **Skills**, merge one skill into another | Lists who is affected before anything changes |
| 25 | Office | Coverage, an open visit of a client who isn't active | Says why it can't be assigned; no Assign button |
| 26 | Any caregiver | Type `/schedule` or `/clients` in the address bar | No access |
