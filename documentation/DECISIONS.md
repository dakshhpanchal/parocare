# Decisions and open questions

## Decided

| Decision | Basis |
|---|---|
| Follow the PRD where other material differs | Frozen Founder requirements take precedence |
| One email address belongs to one agency | Approved 30 Nov 2026 |
| Access token in memory; refresh token in a secure cookie | Approved 30 Nov 2026; replaces the PRD's browser-storage sessions |
| Standard roles plus individual extras; no role editor in Phase 1 | Approved 30 Nov 2026 |
| Office staff may grant caregiver-role permissions they do not hold | Needed so caregivers can be invited |
| Permissions are `module.submodule.action` strings, identical in both apps | Web catalog convention |
| Caregivers get `selfService.*` permissions limited to their own records | Need-to-know requirement |
| Employee and contractor engagements are separate records | PRD |
| Timesheet periods every two weeks from Monday 5 January 2026 | Approved 13 Dec 2026 |
| Owners and Admins approve timesheets; Schedulers submit | Approved 13 Dec 2026 |
| Pay rates per engagement | Approved 13 Dec 2026 |
| Contractor offer deadline unset until each agency sets it | Approved 13 Dec 2026 |
| One hourly bill rate per client agreement | Approved 13 Dec 2026 |
| Tax only when a client's agreement sets a percentage | Approved 13 Dec 2026 |
| Verification tolerance 15 minutes, per agency | Approved 13 Dec 2026 |
| Only missing or expired credentials may be overridden, by Owners and Admins, with a reason | Approved 13 Dec 2026 |
| One email belongs to one agency, caregivers included | Reconfirmed 13 Dec 2026 |
| No role editor in Phase 1 | Reconfirmed 13 Dec 2026 |
| Imported caregivers default to onboarding | Approved 13 Dec 2026 |
| Demo requests are stored, listed in the admin portal, and emailed to `DEMO_REQUEST_NOTIFY_EMAIL` when set | Approved 13 Dec 2026 |
| Pilot email through Gmail / Google Workspace SMTP | Approved 13 Dec 2026 |
| Hosting on the founder's existing Oracle Cloud VPS, with Docker Compose | Approved 13 Dec 2026 |
| This fork (`dakshhpanchal/parocare`) deploys to an Azure VM instead, same Docker Compose setup, images built on the fork | Chosen 18 Dec 2026 |
| The repository stays public | Approved 13 Dec 2026 |
| Owners and Admins confirm sign-in with a 6-digit emailed code (10 minutes, 5 tries); Schedulers and caregivers don't | Chosen 15 Dec 2026 for the demo; founder to confirm |
| Five wrong passwords in a row lock the account for 15 minutes, for agency accounts and platform operators alike | Approved 30 Dec 2026 |
| Platform operators must confirm every sign-in with a second step; a password alone is never enough | Approved 30 Dec 2026; uses the same emailed 6-digit code as Owners and Admins |
| A sign-in must be finished within 10 minutes of the password being accepted; sending a new code does not extend it | Approved 30 Dec 2026 |
| A password change, or a new lock, ends every sign-in of that account still waiting for a code | Approved 30 Dec 2026 |
| Only waiting ends a lock. Locks and their ends are audited, and the person is told. There is no administrator unlock yet | Approved 30 Dec 2026 |
| Wrong emailed codes never count as wrong passwords. They have their own limit: 5 per sign-in, and a limit across sign-ins | Approved 30 Dec 2026; the numbers of the second limit are open question 4 |
| Only a completed sign-in, including the code, sets the count of wrong passwords back to zero | Approved 30 Dec 2026 |
| Caregivers may set their own weekly availability | Chosen 15 Dec 2026 (founder requirements §6.1) |
| Travel pay is fixed when a pay period is submitted, with a warning first if any drive time is unknown | Approved 31 Dec 2026 |
| New invoice drafts for a submitted or approved pay period use the drives and normal travel stored with that period | Approved 31 Dec 2026 |
| An older approved period whose calculated travel doesn't match the travel paid is flagged for manual review. No extra travel is billed for it until a verified amount is entered | Approved 31 Dec 2026 |
| Only Owners and Admins may stop requiring a credential of every caregiver | Approved 31 Dec 2026 |

## Scheduling eligibility rules

Approved 1 Dec 2026. The same rules apply to every agency for now; per-agency settings can be added later.

| Case | Result |
|---|---|
| Employee and contractor engagements | One at a time; can change over time |
| Outside recorded availability | Blocked |
| No availability recorded | Warning |
| Required credential missing or not valid on the visit date | Blocked |
| Missing skill | Blocked (changed 14 Dec 2026, see below) |
| Above preferred weekly hours | Warning |
| Credential shown as expiring | Within 30 days |
| Credential types | Created by each agency; none preset |
| Time off | Whole days |

## Matching, travel and priority

Chosen by the team on 14 December 2026 (items A1 to A4). The founder still needs to say whether some skills need a licence; until then a skill is a plain label.

| Case | Result |
|---|---|
| Client needs a skill the caregiver doesn't have | Blocked, and it can't be overridden |
| Client wants a female or male caregiver, and ticked "only this gender" | Blocked if the caregiver's gender differs or isn't recorded |
| Client prefers a gender, not strictly | Warning |
| Pets in the home and the caregiver is allergic | Warning |
| Someone smokes in the home and the caregiver wants smoke-free homes | Warning |
| Visit is outside the caregiver's main areas | Warning |
| Not enough time to drive from the previous visit or to the next one | Warning |
| Drive from the previous visit is longer than normal | Warning: tell the client first, they pay the extra |
| Drive time between the two areas isn't set | Warning |

**Areas.** Each agency names its own areas (for example Kitsilano or North Shore) and sets the usual drive between each pair. Inside one area the drive counts as the agency's normal travel time, 15 minutes unless changed in Settings. Each client address and caregiver can have areas.

**Travel pay.** The estimated drive between two visits on the same day is paid at the caregiver's rate and shown as travel on the timesheet. The drive from home to the first visit isn't paid. For example: visits at 9:00 in West and 11:00 in East, 30 minutes apart, pay 30 minutes of travel. The estimate follows today's areas and drive times until the pay period is submitted, and is then fixed. A drive with no known time isn't paid: whoever submits the period is warned and sees which drives they are. Reopening the period works travel out again.

**Travel billing.** Only the minutes above normal travel are billed, and only when the office ticked "Client was told about extra travel" on that visit. With the example above and normal travel of 15 minutes, the East client pays 15 extra minutes if they were told, and nothing extra if not. Once the pay period is submitted, new drafts use the drives and the normal travel kept with it; before that, today's. Drafts already made keep their amounts.

**Travel in older approved periods.** Older versions stored only how much travel was paid, not which drives. An upgrade works the drives out from today's settings and compares them with what was paid, for each caregiver and for employee and contractor work separately. A period that differs anywhere, or whose normal travel was changed after approval, is flagged as a whole. Its visits can be invoiced, without extra travel. An Owner or Admin lifts the flag by entering the drives and the normal travel that applied. The drives have to add up to what was paid, because pay never changes.

**Postal prefixes.** An area can list postal prefixes (the first three characters, like V6K); a prefix belongs to one area. A new or imported address with no area chosen gets the area of its prefix. When an address is edited, the area is filled only if none is chosen and the postal code changed. Existing addresses are never changed in bulk.

**Travel warnings on the schedule.** Upcoming assigned visits show a tight or unknown drive as "Check travel". These are warnings only: they never block and never send a visit to Coverage. Settings → Areas lists the area pairs that the next four weeks' visits drive between with no time set.

**Priority.** EP0 clients are never missed: their visits come first in the coverage list and can't be moved, only covered. EP1 visits that nobody can take can be moved to another day from the coverage page, with a note of what the family agreed. New clients are EP1.

## Verification rules

Confirmed 13 Dec 2026.

| Choice | Detail |
|---|---|
| Review tolerance | 15 minutes, set per agency in Settings (0–240) |
| What is flagged | Not covered, no clock-in, no clock-out, late start, early finish, short, long |
| What "short" means | Small lateness and early leaving that add up past the tolerance; larger ones are named on their own |
| Decisions | Accept the clocked times, record actual times, or not worked; each needs a reason. Decisions are never edited: a later one counts |
| Who decides | Owners, Admins and Schedulers may review; recording corrected times requires additional authorization |
| Caregiver told of a correction | Yes, in the app and by email, with the visit date and the recorded times |
| Queue window | The last two months |

## Product behavior

Confirmed 13 Dec 2026.

- Time-off declines currently require a reason of up to 500 characters. Caregivers receive in-app and email notices when requests are approved or declined; decline notices include the reason.
- A phone-recorded clock-in remains evidence and cannot be changed during office correction. The clock-out may be corrected. Visits that are pending or need review block timesheet submission.
- Credential overrides are limited to missing or expired credentials, require a reason, and are available to Owners and Admins. Scheduling conflicts, exclusions and time off are not overridable.
- Publishing applies changes to published visits immediately; weeks with conflicts cannot be published. Client status changes flag future visits but do not cancel them.
- Recurring visits are created 12 weeks ahead and topped up weekly; a series pauses while its client is inactive.
- A confirmed contractor visit cannot be changed in time, place or service; it must be reopened and offered again. Before confirmation, an offer shows city and service, not client or address.
- Clock-in is allowed on the visit day until the visit ends; clock-out is allowed until the end of the following day. Entry instructions are hidden after the visit.
- Emails do not name clients. Linking a caregiver account is restricted to Owners and Admins.

- Imported clients default to *inquiry* unless the file says otherwise.
- An import row is a possible duplicate when a client has the same name and the same (or a blank) birth date, or a caregiver has the same email, or the same name and phone number. Duplicates are skipped, never merged.

## Clients and caregivers

Approved 31 Dec 2026 for remediation steps 4 and 5. How each works is in [STEP_4_5.md](./STEP_4_5.md).

| Topic | Decision |
|---|---|
| Client status | Inquiry → Active or Discharged. Active, On hold and Hospitalized → each other or Discharged. Discharged → Active. Never back to Inquiry. Every change needs a reason |
| Possible duplicate client | A warning, not a block, when the name and birth date match, or the name and a contact's phone. "Add anyway" is recorded. Clients are never merged, and another agency's clients are never mentioned |
| Address and contact | An inquiry needs neither. To become active a client needs an address and a contact with a phone or email. Imports follow the same rule. Existing records are not rewritten; an active client that lacks one shows it |
| Certificate files | Deferred to a separate task, which needs a storage decision first |
| Verified credentials | Who verified a credential and when is recorded, with its history. For information only: an unverified credential still counts |
| Skills | One list per agency, made from the skills in use. Only capitals and spacing are merged automatically; a person reviews any other merge. A skill outside the list is refused |
| Caregiver contact details | A phone number is required for new, imported and edited caregivers. An email only for someone who signs in. Existing records are asked for it at their next edit, but not to make someone inactive |

## Scheduling and coverage

Approved 31 Dec 2026 for remediation steps 6 and 7. How each works is in [STEP_6_7.md](./STEP_6_7.md). A missing skill stays a hard block, as decided above.

| Topic | Decision |
|---|---|
| Entire series | Cancelling includes every part that "This and future" split off. An edit applies only the fields that were changed |
| Series time edits (M1) | Start and end form one range. When affected visits have different ranges, show the impact and require explicit confirmation before applying one range to all of them |
| Overnight visits | Only when someone selects "Ends next day". The same start and end time is not valid |
| Changing a published visit | Needs a reason, which is kept with the old and new values |
| Service | Free text, required for new visits. Older visits without one are not rewritten |
| Called-off caregiver | Can't be put back on that visit, without override, while it is on the same date. If the date changes, it is looked at again |
| Call-off recorded by mistake | Can be corrected with a reason. The entry stays in the history |
| Call-off timing (L2) | A scheduled visit can be called off until its actual end, including after midnight. A reason is required. From the scheduled start, record the actual time the call came in. Missed visits belong to step 9 |
| Earliest call received (L3) | For every visit, accept calls from the earlier of the visit creation instant and midnight in the agency timezone 12 weeks before the visit date. Reject earlier times. This validation leaves existing history intact |
| Escalation | When the last live offer is withdrawn, declined or expires. One named person is responsible for finding cover. No timed rule |

## Defaults in use; confirm if needed

| Default | Where it matters |
|---|---|
| Rates, offer deadlines and approvers remain unset until an agency configures them | Settings, scheduling, billing |
| There is no geofence setting and no location is collected. Building either needs its own approved decision | Visits |
| Pay periods default to every two weeks from Monday 5 January 2026; weekly and twice-monthly periods are also available | Timesheets |
| Owners and Admins approve timesheets; Schedulers may submit | Timesheets |
| Pay and bill rates remain blank until entered; without rates, totals show hours only | Timesheets and invoice drafts |
| Tax is applied only when a client's agreement sets a percentage | Invoice drafts |
| Access tokens last 15 minutes; sessions last 14 idle days; invitations last 7 days; password resets last 1 hour | Identity |

## Open questions for the product team

Answered on 13 December 2026; see **Decided** above. Still open:

1. A domain name for production. Until one is chosen, the deployment uses `sslip.io` names built from the server's IP address.
2. Which parts of the general [frontend handover](./reference/Frontend-Observability-Handover.md) apply to Parocare.
3. The region of the server (Oracle VPS, or the Azure VM for this fork). A Canadian region keeps data in Canada, which simplifies the BC privacy (PIPA) review.
4. How many wrong emailed codes across sign-ins stop new codes, and for how long. It is built with 10 wrong codes in 15 minutes, which nobody has confirmed.

## Reporting definitions

Subphase 14 provides a dashboard and six fixed reports: visit counts, approved work hours, continuity, replacement activity, credential status, and timesheet and invoice-draft totals. Date filters use inclusive calendar dates. A period or invoice draft that overlaps the selected range is included as a whole; approved hours are not prorated. Approved work hours come from approved timesheets and classify employee and contractor hours separately.

Continuity is the share of completed, verified visits assigned to the most frequent caregiver for a client. Unassigned completed visits remain in the denominator; cancelled, pending and needs-review visits are excluded. Credential status is interpreted for the selected date (or the agency's local current date), and missing status applies to mandatory credentials only. Reports are permission-gated and can be exported as CSV.

## Support-session decisions

Subphase 15 support is time-limited, audited, and read-only. A platform operator may start a session for an active or suspended agency without changing its status. The session needs a reason of at least 20 characters and lasts exactly 60 minutes; it cannot be extended or reopened. Only the operator who started it can end it.

Changed 1 January 2027 (product owner): no agency approval is needed, but every owner is told in the app and by email when a session starts. The email leaves out the reason, because it may name a client. An operator has one session open at a time: starting another ends the older one. Every agency page opened during a session is recorded and shown on the session.

Support access is tied to its originating operator and one target agency. The agency experience displays a persistent indicator identifying support mode and read-only access. Agency data can be viewed but not changed while support is active. Ending or expiry immediately removes support access; ordinary agency authentication remains separate. Start and end are auditable, with the operator, agency and session identified and without justification or credentials in audit details.

## Review remediation decisions · 1 January 2027

Chosen by the product owner while fixing steps 8 to 12 of Meri's review. Details in [STEP_8_12.md](./STEP_8_12.md).

- **FD-7.** Employees can be assigned directly or sent an offer. Contractors are only ever offered.
- **Employee location check (founder §6.3).** Built and OFF by default for every agency.
  - Only employees are asked. A contractor's position is never kept.
  - When it is on, the phone is asked for its position once per clock press, and the caregiver is told why.
  - A press farther from the client's pin than the agency's radius (50–2000 m, default 200; a weak fix gets up to 100 m more), or with no location shared, is flagged for review.
  - Without a pin on the address, nothing is compared.
- **Rounding.** Each billing agreement rounds up (default), to the nearest step, or down.
- **Changing a rate.** A rate in use is never changed in place. "Change from a date" ends the agreement the day before and starts a new one, so old visits keep the old rate.
- **Tax.** GST/PST stays a per-agreement percentage. The agency's accountant decides it; Parocare gives no tax advice.
- **Overtime.** The timesheet shows an estimate for employees only, using the BC rule: over 8 hours a day, plus straight time over 40 hours a week, Monday to Sunday. Payroll decides.
- **Clock-ins.**
  - A clock-in long before the start is accepted and flagged, not refused.
  - A reason for leaving early is asked for but optional, so a press always counts.
  - The office may correct the clock-in time. The original press stays on record.
- **Incidents.** A type, when it happened and when the office found out are recorded. Severity has no default. An incident can't be resolved without an owner.
- **Lifting and other special skills.** Still open. Until decided, a skill is not a credential. An agency that wants proof creates a credential type and requires it on the client.
