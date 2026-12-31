# Steps 6 and 7 · Scheduling and Coverage

**Awaiting independent re-review.** The independent review rejected the earlier implementation. The RR1–RR7 corrections below still need independent review and a human commit. The approved rules are in [DECISIONS.md](./DECISIONS.md#scheduling-and-coverage). 6.1b, 6.9 and 7.1b are related defects found while auditing Meri's list.

## What changed

### Step 6: Scheduling

| Finding | Behaviour now |
|---|---|
| 6.1 Split series | "This and future" still splits a series, but the parts stay linked. **Entire series** and **This and future** reach every part, from whichever part they are chosen. The message says how many visits changed |
| 6.1b Moved visits | A visit that was moved counts on the day it is on now. The visit someone chose is always included |
| 6.2 Overnight | An end before the start is refused until **Ends next day** is ticked, also when a visit is moved from Coverage. Equal times are refused |
| 6.3 Reasons | Changing a published visit needs a reason. **Changes** in the visit details lists each one with the values before and after, who and when |
| 6.4 Date | **Go to date** in the day and the week view |
| 6.5 Service | Required for new visits and series. Free text, as before |
| 6.6 Publishing | Names people being notified, those with visits published earlier and those needing a phone call. Delivery is not assumed |
| 6.7 Error messages | No ids. They say what happened and what to do. The id is in the server log with the request number |
| 6.8 Time entry | The form says the times and the length in words, for example "2:00 PM to 4:30 PM, 2 hours 30 minutes". That "2 PM was saved as 12" could not be reproduced |
| 6.9 Publishing at a busy moment | Visits are locked in one order. If the database still ends a change to let another through, scheduling tries it again, up to three times in all. After that, and for any other change, the person is asked to try again |

### Step 7: Coverage

| Finding | Behaviour now |
|---|---|
| 7.1 Called-off caregiver | Blocked for that visit on that date, wherever someone is assigned, offered or confirmed. It can't be overridden |
| 7.1b Replacing a contractor | Another contractor can be confirmed after one calls off or is taken off. The first offer stays in the history as confirmed and **Ended** |
| 7.2 Gender rule | Already worked. Now has a test for a rule that was added after someone accepted |
| 7.3 Time of the call | The time received is separate from the entry time. Just now is available only before the scheduled start |
| 7.4 Offer state | The latest offer to each person takes the place of **Send offer** while it is waiting or accepted. After that the button says **Send another offer** |
| 7.5 "Qualified" | Only for someone with the credentials and skills, and an engagement on that date |
| 7.6, 7.7 | Already worked: employees are assigned, contractors get an offer, and a failed email asks for a phone call. Nothing was added |
| 7.8 Escalation | A visit escalates when its last live offer is declined, expires or is withdrawn, also when a change to the visit withdraws it. One named person is **finding cover** |

## Rules worth knowing

### Targeted corrections after re-review

- **RR1A.** An editor that waits for a visit reads the agency timezone after the wait and holds it through validation and save. A change to the local day during series selection forces a new attempt with the correct set of visits. Open visits also have database duration validation.
- **RR1B.** Visit verification covers missed past visits, including published visits without a caregiver and assigned drafts. Only a reasoned **Not worked** decision qualifies, with no clock evidence and the latest decision controlling. A timezone change preserves the original interval. Assigned visits retain their booking and exclusion protection. Unassigned visits retain their scheduled duration without reserving a caregiver. It leaves the visit, assignment, published status, entered times and review history intact. This grants no right to edit, cancel or call off a past visit.
- **RR3.** Both preview methods apply the save check for a proposed contractor replacement. They return `OFFER_REQUIRED` before issuing a token. The contractor offer workflow remains separate.
- **RR7.** On permanent email failure, the office reminder and the phone follow-up list identify the original schedule change from the saved notice. Each failed delivery stays independent. A manual retry uses that delivery, and exhausting retries again does not create a second reminder. Before dispatch the sender checks the original caregiver's current account link and access. An unverified link routes the notice to Coverage for phone contact. A message already handed to the mail server cannot be recalled.

### Re-review corrections

- **RR1 · Scheduling.** The agency setting accepts exact timezone names shared by the API and PostgreSQL. A timezone change that would introduce an invalid active interval or a new caregiver overlap fails with the date and time of the conflict. Existing exceptions stay available for review. Completed bookings keep their stored intervals.
- **RR2 and RR3 · Scheduling.** Review applies to every series edit that replaces a caregiver or leaves a previously assigned visit open, including service and location edits. Changing a range across different times still requires confirmation. The form previews the whole proposed edit, including instructions, and shows the current and proposed assignments and reasons for any losses. Back to editing writes nothing. Save recomputes the plan under lock. A different proposal, target set or outcome requires a fresh review.
- **RR4 · Coverage.** Unlinking or replacing the sign-in account withdraws pending offers in the same transaction and records the original recipient in an outbox event. The worker rechecks the visit and escalates if it still needs cover and has no accepted or answerable offer. A replacement account needs a new offer.
- **RR5 and RR6 · Self-service.** After locking the visit, responses and both clock actions lock the caregiver and recheck the current link, active profile and account permission. Revoked access cannot create a response or clock event.
- **RR7 · Office follow-up.** A bulk schedule notice keeps each original date and time range for changes and removals, and the new range for additions. The office can distinguish same-day commitments even if delivery fails after removal. The delivery transaction still produces one reminder per intended communication per office recipient. Client and service details stay out of email.

### Independent review follow-up

**Step 6**

- **R1 and R5.** Generation locks the caregiver before loading the eligibility board. A change to contractor leaves new occurrences open for the offer workflow. Assignment checks the actual end after lock waits. Moving an assigned visit also checks the proposed end, including when the caregiver stays the same.
- **R2.** Resolve both endpoints in the agency zone before checking duration, overlaps, availability, travel gaps, weekly minutes, clock-in and verification. A skipped time moves forward and a repeated time uses the first occurrence. Reject zero or negative elapsed time. In Vancouver on 8 March 2026, 02:30 resolves to 03:30, so a 03:15 start overlaps an overnight visit ending at 02:30.
- **R3.** A series time review shows the date, current range, caregiver and reason for each assignment that would be lost, even when all the current times match. Review and save use the same sequence of eligibility checks. Save locks the visits and caregivers, recomputes the consequences and rejects a changed confirmation before writing the series.
- **R8.** Publication counts and messages use the same set of locked drafts. The result flags drafts discovered outside that set. Review and publish again for those visits.
- **R9.** If a caregiver loses access before the worker prepares a schedule change email, the same transaction cancels the delivery and puts a phone reminder in Coverage staff inboxes. The stored notice keeps the original caregiver and visit details even after removal. The delivery lock prevents duplicate reminders on replay. This also applies on automatic retries. An email already handed to the sender cannot be recalled.

**Step 7**

- **R4 and R7.** Assignments and offers require the version from the reviewed visit. A conflict refreshes Coverage for a new review. Only active accounts with permission to respond can receive offers. Access is held during creation. Pending offers that lose access stop counting as answerable immediately. The account event withdraws them and escalates if the last live offer is gone.
- **R6.** Whichever transaction first replaces an owner who lost access also queues the staff notice. The competing edit or account event rechecks ownership under the visit lock.

### Step 6 review findings

- **M1 and L5.** Only fields changed on the chosen visit carry across linked parts. Start and end form one range. Changing 09:00–11:00 to 08:00–11:00 also proposes 08:00–11:00 for a later 14:00–16:00 part. The preview shows current times, durations, counts and date spans, including future repeats. Back to editing saves nothing. The API checks the confirmation against the proposed range, current targets and series parts under lock. A stale preview must be reviewed again. An unchanged single save creates no exception.
- **D2 and L4.** This and future uses current dates, including the chosen moved visit. Entire series reaches every linked part. Edits skip other individual exceptions. Cancellation includes them. Clocked-in and completed visits keep their history. No employee assignment after the actual end, including when generating a series. An occurrence that cannot be assigned is left open and reported.
- **M3, L8 and L9.** Publishing queues one notice per reachable caregiver with new visits. The weekly lists include earlier published days, exclude cancellations and survive a retry. “Being told” describes queued work. For changes to published visits, the person making the change gets a named phone reminder in Notifications for each affected caregiver without a working account. Edit and cancellation results also list them, including anyone removed. A series sends one reminder per person. The person who just called off needs no return call. Provider delivery failures continue through the existing delivery follow-up workflow. See Founder Requirements §7.1.
- **M4, L6 and L7.** See the migration and deployment notes below.
- **L10.** The PostgreSQL tests run real publish, edit and cancellation requests while holding selected rows to observe lock order. Series changes take the root, then linked parts, then visits in ascending ID order. Publication takes visits in the same order and records ownership in the same write. A competing edit can succeed or encounter a stale version. The locked draft set must be wholly published without a partial edit.

**Open visits stay open.** Changing the time of a series no longer puts its saved caregiver on visits that were made open. This replaces the last case of X4 in [STEP_4_5.md](./STEP_4_5.md): with nobody to assign, the change is possible while the client is not active.

**Which changes need a reason.** Editing a published visit and making it open. For a series, as soon as one of the affected visits is published. These don't ask again: cancelling and call-offs have a reason of their own, moving from Coverage uses what the family agreed, and assigning cover fills a visit that was already announced as open.

### Step 7 review findings

**H1.** Replacing or removing the caregiver ends the previous confirmed offer even if their engagement changed to employee before confirmation. The confirmation remains in offer history.

**Call-offs (L1–L4).**

- The block holds while the visit is on the date it had. On another date it is a warning, so someone asks first.
- **Correct** is for a call-off recorded by mistake, and needs a reason. The entry stays and is marked. Nobody is put back by it: the office assigns or offers again, with the usual checks.
- Enter a reason. From the exact scheduled start, enter the actual date and time received, even for a call that came in before the start. Future times are refused. A scheduled visit can be called off or covered by an employee until its exact end, including overnight. An actual clock-in is protected work evidence. Contractor offers and confirmation still have to precede the start.
- **L3.** The earliest allowed received time is the earlier of the visit creation instant and agency-local midnight 12 weeks before the visit date. The exact boundary is accepted. This applies to one-off and recurring visits. Existing history stays intact.
- The agency clock resolves skipped times forward and repeated times to their first occurrence. The API compares instants and supplies `started` and `ended` for display.
- A corrected call-off is left out of the replacement activity report.

**M2 and M5.** Publishing an open visit, opening a published visit, recording a call-off or sending an offer establishes a named owner. A valid owner stays responsible. Otherwise the person taking the action takes over if eligible, or an active colleague who can send offers does. A published open visit can only be handed to another eligible person. When an account loses access, the outbox worker reassigns outstanding visits and alerts Coverage. Refresh to see the new owner.

The queue flags older open visits without an owner. Publishing the week also assigns owners to previously published open visits dated today or later that have not ended, without repeating notices. Cover or cancellation ends ownership. Escalation survives unrelated edits and handovers. Only cover, cancellation or a new active offer clears it. Nothing escalates by time alone.

**Older records are not rewritten.** A visit without a service, or one of exactly 24 hours, can still be opened, moved, reassigned and edited. The new rules apply once someone changes that field.

## API

| Route | Change |
|---|---|
| `POST /api/v1/schedule/visits`, `/series` | `service` is required |
| `POST /api/v1/schedule/visits/{id}/time-impact` | Send scope (future or all), version, date, both minutes, locationId, caregiverId, service and instructions. Returns groups, `affected`, `lostAssignments` and a token when review is required. The earlier GET remains available for proposals without service or instruction changes |
| `PUT /api/v1/schedule/visits/{id}` | Send the reviewed token as `confirmedTimes`. 409 `TIMES_DIFFER` for missing or stale confirmation. 422 `CHANGE_REASON_REQUIRED` for a missing published change reason. No change returns zero for a single visit and 422 for a series. Both edit and cancel return `unreachable` phone lists |
| `GET /api/v1/schedule/visits/{id}/changes` | New. Needs `scheduling.visits.read` |
| `GET` and `POST /api/v1/schedule/publication` | `notified` and `caregivers` cover this publication. `publishedEarlier` and `unreachable` include the whole week. POST reports `remainingDrafts` outside the lock set |
| `POST /api/v1/coverage/visits/{id}/call-off` | **Requires `received`:** `{ date, minute }`, or null for just now before the start |
| `GET /api/v1/coverage/visits/{id}/call-offs` | New. Needs `coverage.callOffs.read` |
| `POST /api/v1/coverage/call-offs/{id}/correction` | New. Needs `coverage.callOffs.create` |
| `GET /api/v1/coverage/staff` | New. Needs `coverage.callOffs.read` |
| `PUT /api/v1/coverage/visits/{id}/owner` | New. Needs `coverage.offers.create` |
| `GET /api/v1/coverage`, `…/suggestions` | New `owner`. Suggestions have `offer`, null without permission to see offers |
| `POST /api/v1/coverage/visits/{id}/assign`, `…/offers` | Require the reviewed `version`. A stale version returns 409 `CONFLICT` |
| `GET /api/v1/coverage/visits/{id}/offers`, `/me/offers` | Office history includes `canAnswer` and `endedText`. Caregivers see `ended` |
| `GET /api/v1/notifications/follow-ups` | `scheduleDetails` contains the stored schedule notice for a failed schedule change and is null for other kinds. Existing delivery permissions apply |
| Any | 409 `BUSY`: nothing was saved, try again |

No permission or role was added.

## Audit entries

| Action | When |
|---|---|
| `coverage.callOff.corrected` | A call-off was marked as a mistake |
| `coverage.offer.ended` | A confirmed contractor no longer has the visit |
| `scheduling.series.timesReplaced` | Different time ranges were explicitly confirmed |
| `scheduling.visit.coverOwnerChanged` | Someone else is finding cover |

As before, the audit log holds field names and no reasons. The reasons and the old and new values are in `visit_change_history`, for people who may read visits.

## Migration 0022

`0022_scheduling_coverage.sql` adds columns and one table, and narrows one index. No visit, offer or call-off is removed, and no status changes.

- **Split series** are linked through the audit log, where the old and the new part share one request. Only a pair that can't be mistaken is linked: one part ended and one created, by the same person, for the same client and weekdays, with the later one starting after the earlier one ended. The rest stay separate.
- **Confirmed offers** whose contractor no longer has the visit are marked as ended, "Ended before this was recorded".
- **Call-offs** get the date the visit had, so existing ones block too. When the call came in stays empty, because nobody knows.
- `visit_change_history` can be added to, never edited or deleted. The database refuses it, also for the application itself.

**M4.** Run the [read-only diagnostic](../deploy/scripts/unlinked-series.sql) using the [deployment instructions](../deploy/README.md#reviewing-unlinked-series-after-migration-0022). It matches pre-upgrade parts by agency, client and weekdays, even when the earlier part ended well before the later start. Review the gap and shared-request indicator with the agency. Manage ambiguous parts separately. Never infer a link from the query.

**L6.** For a visit moved repeatedly before 0022, the last move note can give an intermediate date for an earlier call-off. Original dates cannot always be reconstructed. No speculative repair is applied.

## Migrations 0023–0028

The original database exclusion used wall-clock labels. On 8 March 2026 in Vancouver it allowed an actual overlap across the skipped hour and rejected a visit ending at 03:30 beside one entered at 02:30 that starts at 03:30. Application checks alone could not allow that valid assignment.

`0023_visit_booking_intervals.sql` replaces that exclusion with a GiST constraint on resolved, half-open intervals. A trigger keeps one derived row per assigned, non-cancelled, non-deleted visit. Booking writes and an agency timezone refresh take conflicting transaction locks. A busy response rolls back the entire save so staff can try again.

The upgrade and timezone refresh leave visit rows, original labels and history intact. Existing pairs may already overlap and can coexist. Every new assignment or retiming must have positive duration and avoid every existing booking. A historical reversed range has no bookable interval and clock-in is blocked. Review existing exceptions with the agency. See the [deployment checks](../deploy/README.md#booking-intervals-in-migration-0023).

Before 0023 and 0024 the migration runner checks every stored timezone, including agencies without visits. Migration 0024 replaces the timezone refresh function. It compares old and proposed overlaps by visit pair and rebuilds the active index entries together. Migration 0025 widens the notification body to keep all visit times in long series reminders.

Migration 0026 protects open visit durations and replaces the timezone refresh function. Migration 0027 adds the original caregiver reference and an office warning flag to email deliveries. Neither migration changes visit or decision history. Existing queued schedule changes without a verifiable caregiver reference require phone follow-up.

Scheduling locks a caregiver for assignment with `FOR NO KEY UPDATE`. This serializes competing assignments and profile changes while allowing the `FOR KEY SHARE` check on the outgoing recipient in 0027. Two schedulers swapping caregivers can queue both sets of notices before either save commits.

Migration 0028 updates timezone refresh to recognize the latest reasoned **Not worked** decision independently of publication or assignment. On the first timezone change after review, it saves the original interval of a missed open visit in `missed_open_visit_intervals`. Subsequent changes keep that interval. The migration itself leaves visits, bookings and Verification records untouched.

## Deploying

**L7.** Deploy the API and web applications together and [reload open tabs](../deploy/README.md#staff-with-an-open-tab). The server cannot distinguish a stale form's automatic overnight conversion from a deliberate next-day end.

The version before this one runs on the upgraded database, but it doesn't keep the new rules. After going back, some records have to be repaired before updating again: [the deployment guide](../deploy/README.md#going-back-before-call-off-blocks) has the steps.

## Tests

### Targeted correction verification

The combined backend run passed 1,364 tests. All 70 PGlite skips had passing PostgreSQL counterparts. The affected PostgreSQL rerun passed 244 cases, including both assigned and open visits waiting on a row lock during a timezone change. Tests also exercise the historical Verification decision, both contractor preview methods, independent failures, manual retries, long reminders and replacement during dispatch. Web passed 303 tests, admin passed 13 and Chrome passed all 16 scenarios in the notifications, operations and verification suites. Independent review remains outstanding.

### RR1–RR7 verification

The combined backend run passed 1,352 tests in 52 files. All 68 PGlite skips had passing PostgreSQL 16 counterparts. PostgreSQL passed 128 scheduling and coverage tests, 78 operations tests and 11 upgrade tests. The concurrency cases use held database locks and observed waiters. Upgrade tests cover incompatible names, open visits, completed booking instants and pre-existing conflicts.

The web suite passed 302 tests and admin passed 13. Chrome passed all 55 scenarios. After the final check for an old access event affecting a replacement account, the unlink, contractor and competing booking scenarios passed again. Type checks, lint, API contract comparisons and production builds passed. Independent re-review is still required.

### R1–R9 verification

With migration 0023, the combined backend run passed 1,316 tests in 52 files. All 60 PGlite skips had a passing PostgreSQL 16 counterpart. PostgreSQL passed 108 scheduling and coverage cases, 78 operations cases and nine upgrade cases. The tests include adjacent spring-transition bookings, conflicting actual instants, clock-in on a reversed range, a concurrent timezone change, and preservation of existing visit rows across 0023.

Earlier verification in a disposable code copy with protections deliberately disabled produced at least one failing PostgreSQL regression for each of R1–R9.

The web suite passed 300 tests and admin passed 13. Chrome passed all 55 scenarios, including the two-session R3 scenario. A read-only comparison after the run matched all 1,030 assigned visit intervals with their database entries. A competing booking invalidated the confirmation and the scheduler reviewed the new loss of cover before saving. Type checks, lint, contract comparisons and production builds passed. Independent re-review remains outstanding.

### Historical results before R1–R9

The combined backend run passed 1,277 tests across 52 files. Each of the 52 PGlite skips had a passing PostgreSQL 16 counterpart. PostgreSQL passed 87 scheduling and coverage cases and seven upgrade cases. Removing visit lock ordering in a disposable copy caused three failures, including the concurrent publication and series edit.

The web suite passed 298 tests, admin passed 13 and Chrome passed 54 against development servers. Type checks, lint, API contract comparisons and production builds passed. These results still require independent review.

### Original implementation

Historical run before review on 31 December 2026, against throwaway databases. These counts predate the review fixes.

| Suite | Passed | Failed | Skipped |
|---|---|---|---|
| Backend, on PGlite and PostgreSQL 16 | 1212 | 0 | 44, which need PostgreSQL and ran there |
| Web | 290 | 0 | 0 |
| Admin | 13 | 0 | 0 |
| Playwright | 53 | 0 | 0 |

Type checks, lint and production builds passed for the backend and the web workspace. The browser tests ran against development servers, not the production build. The repair and listing queries in the deployment guide and above were run on both engines.

| Topic | File |
|---|---|
| Every finding above, tenant isolation and permissions of the new routes, publishing against bulk changes on PostgreSQL | `parocare-backend/tests/scheduling-coverage.integration.test.ts` |
| Upgrade of old splits, contractor offers and call-offs | `steps-6-7-upgrade.integration.test.ts` |
| The call-off rule | `eligibility.test.ts` |
| Screens | `visit-form.test.tsx`, `visit-drawer.test.tsx`, `week-page.test.tsx`, `cover-history.test.tsx`, `clock-text.test.ts` |
| In a browser | `parocare-web/e2e/operations.spec.ts` |

## Known limitations

- Reasons are kept from this version on. Earlier changes have only the field names in the audit log.
- Time entry was checked in Chrome only, not in Safari, Firefox or on phones.
- Someone who declined, or whose offer expired, can still be sent another offer, as before. The page now shows what they answered.
- The **Not eligible** list is still open by default. Meri suggests shortening it; see FD-6.

## Open

| Item | Status |
|---|---|
| FD-6 | **OPEN / DECISION REQUIRED.** Cited by Meri's review next to the eligibility list. No document defines it, and nothing was assumed or built |
| FD-7 | **OPEN / DECISION REQUIRED.** Cited next to employee assignment. Same |
| Escalation after a set time | **OPEN / DECISION REQUIRED.** No timed escalation rule is implemented |
