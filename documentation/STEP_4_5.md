# Steps 4 and 5 · Clients and Caregivers

**Implemented, not complete.** They still need an independent review, and a human makes the commit. The rules approved for them are in [DECISIONS.md](./DECISIONS.md#clients-and-caregivers). X1–X7 are related defects found while auditing Meri's list.

## What changed

### Step 4: Clients

| Finding | Behaviour now |
|---|---|
| 4.1 History | Each change to allergies, medical notes or the care plan keeps the text before and after, who made it and when (**Health history** tab). Status history shows who and the time too |
| 4.2, 4.8 Duplicates | Adding a client who may already be there asks first, and **Add anyway** goes on. The same question comes when a later edit or a new contact makes two clients alike |
| 4.3, X2 Status | Only the approved changes are possible. The dialog starts with nothing selected and lists only those |
| 4.4 Address and contact | A client needs both to become active, also when imported. The New client form asks for them when the status is Active |
| 4.5 Same contact twice | Refused when the name and the phone or email match, however they are written |
| 4.6 Return from hospital | Optional expected return date, which can be corrected. Status history keeps each date. It changes no visit |
| 4.7 Visits tab | Upcoming visits show their problems, for example "Client is hospitalized" |
| 4.9 Moved client | Already worked: matching uses the address of the visit. Now has a test |
| 4.10 Visit history | A cancelled visit shows why |
| 4.11, X3 Primary contact | Still only one. The first contact becomes primary, and removing the primary one passes that on. With several others left, the office chooses who |
| X1 Audit log | Names the fields whose values changed, not every field that was sent |
| X4 Client not active | Nobody new can be assigned, also not by changing a recurring visit for "This and future" or the entire series. The API refuses such a change as a whole, also when only the saved caregiver would fill visits that are open (that last case no longer occurs, see [STEP_6_7.md](./STEP_6_7.md#rules-worth-knowing)). Visits keep the caregiver they had, and other changes to them still work. Coverage says why nobody can be assigned, and shows no Assign, Offer or Confirm. The schedule hides **Find cover** and locks the caregiver choice. Offers can still be withdrawn |
| X7 Hints | Shown under large text boxes |

### Step 5: Caregivers

| Finding | Behaviour now |
|---|---|
| 5.1 Credentials | **Mark as verified** records who and when. **History** lists every change with the old and new dates, so a renewal keeps the dates it replaced |
| 5.2, 5.9 Skills | One list per agency, under Caregivers → **Skills**. Profiles and client requirements choose from it |
| 5.3 Availability | **All day** instead of 00:00–00:00, "Midnight, at the end of the day", and plain From and Until labels. What is stored did not change |
| 5.4 Filters | Employee or contractor; credentials missing, expired, expiring or not yet valid. They work with search, status and pages |
| 5.5 Search | Emptying the box brings the whole list back, for clients and caregivers |
| 5.6 Time off | Approving lists the affected visits first, and is not possible until that list is known. If it changed meanwhile, the new list is shown instead |
| 5.7 Contact details | A phone number is required for new, imported and edited caregivers; an email for anyone who signs in. Someone whose older record lacks these can still be made inactive |
| 5.8 Availability errors | Name the row, the day or date, and what is wrong |
| X5 Not yet valid | Counted in the caregiver list, which said "Nothing due" |
| X6 Time-off decisions | Show who decided and when |

## Rules worth knowing

**Existing policies did not change.** Which caregiver may work a visit, what an Owner or Admin may override, publishing, recurring visits, visit verification, timesheets and billing are as they were. Verification is for information: an unverified credential still counts.

**Possible duplicates** use the import rule, where a blank birth date matches any, plus the same name with the same contact phone. An imported row like that is skipped; someone who really is another person can be added by hand. The message names clients of the own agency only.

**Older records are not rewritten.** An active client without an address or a contact with a phone or email stays active and editable, and its page says what is missing. It needs both the next time it becomes active. A caregiver without a phone number is asked for one at the next edit of the profile, unless that edit makes them inactive and leaves the contact details as they were. Making them active again, or editing them while inactive, asks for it.

**Verification ends when a credential changes**, because what was checked is no longer what is recorded. Saving without a change keeps it.

**Skills.** Office staff who edit caregivers or client requirements can add one. Renaming, merging and removing affect others, so only an Owner or Admin can. A merge first lists every caregiver and client it touches, and is refused if that changed. A skill in use cannot be removed.

## API

| Route | Change |
|---|---|
| `POST /api/v1/clients` | Optional `contact` and `location`, both required for `active`. Optional `confirmDuplicate`. 409 `POSSIBLE_DUPLICATE` |
| `PATCH /api/v1/clients/{id}`, `POST` and `PATCH …/contacts` | Optional `confirmDuplicate`, same 409. Contacts: 409 `DUPLICATE_CONTACT` |
| `GET /api/v1/clients/{id}` | New `expectedReturnOn` and `missing` |
| `POST /api/v1/clients/{id}/status` | Optional `expectedReturnOn`. 422 for a change that isn't allowed, or when something is missing |
| `PATCH /api/v1/clients/{id}/expected-return` | New. Needs `clients.records.changeStatus` |
| `GET /api/v1/clients/{id}/health-history` | New. Needs `clients.records.read` |
| `DELETE …/contacts/{itemId}?primaryId=` | Who takes over. 409 `PRIMARY_CONTACT_NEEDED` when someone has to choose |
| `/api/v1/skills`, `/{id}`, `/{id}/merge-impact`, `/{id}/merge` | New. 409 `SKILL_IN_USE`, `SKILL_IMPACT_CHANGED` |
| `GET /api/v1/caregivers` | New filters `engagement` and `credentials`; 403 without permission to read those. New count `notYetValid` |
| `POST /api/v1/caregivers/{id}/credentials/{itemId}/verification` | New. Needs `caregivers.credentials.update` |
| `GET /api/v1/caregivers/{id}/credentials/history` | New. Needs `caregivers.credentials.read` |
| `GET /api/v1/time-off/{id}/impact` | Now `{ visits, token }` instead of a list |
| `POST /api/v1/time-off/{id}/decision` | Approving needs `confirmed`, the token. 409 `TIME_OFF_IMPACT_CHANGED` |

Deploy the API and the web app from the same commit, and have staff reload open tabs: an older page cannot approve time off. See [Updating](../deploy/README.md#updating). Import files for caregivers need a `phone` column.

## Audit entries

| Action | Details |
|---|---|
| `clients.record.*`, `clients.contact.*` | When someone chose "Add anyway": `duplicateConfirmed` and the ids of the matching clients |
| `clients.record.expectedReturnChanged` | New |
| `caregivers.credential.verified`, `.unverified` | New |
| `agency.skill.*` | Names, and the affected counts of a merge |
| `caregivers.profile.skillReplaced`, `clients.requirements.skillReplaced` | Written for each record a rename or merge touched |

They hold no health text, reasons or contact details. Health text is only in its own history table, for people who may read the client.

## Migration 0021

`0021_client_history_credentials_skills.sql` only adds columns and tables. Older migrations did not change.

- **History** of status, health and credentials can be added to, never edited or deleted. The database refuses it, also for the application itself.
- **Skills** are filled from those in use. Spellings that differ only in capitals or spacing become one, written the way it is used most. Everything else stays separate for a person to merge. No caregiver loses a skill or a match.
- Every new table is tied to its agency, and a history row can only point to a record of the same agency.

## Tests

Run on 31 December 2026 from a copy of the working tree, against throwaway databases.

| Suite | Passed | Failed | Skipped |
|---|---|---|---|
| Backend on PostgreSQL 16 | 442 | 0 | 0 |
| Backend on PGlite | 414 | 0 | 39, which all ran on PostgreSQL |
| Backend, no database | 245 | 0 | 0 |
| Web | 258 | 0 | 0 |
| Admin | 13 | 0 | 0 |
| Playwright | 51 | 0 | 0 |

Type checks, lint and production builds passed for the backend and the web workspace. The browser tests ran against development servers, not the production build.

The rollback queries in the deployment guide were run on a throwaway PostgreSQL database, with edits made the way the older version makes them. They found and cleared exactly those credentials.

The migration was also run with the real command on an empty PostgreSQL database, and on one filled with sample data by the step 3 version. There, the caregivers, clients, credentials and visits that were compared stayed the same.

| Topic | File |
|---|---|
| Status table, duplicates, contacts | `parocare-backend/tests/client-rules.test.ts`, `clients.integration.test.ts` |
| Verification, filters, contact details, availability, time off | `caregiver-rules.test.ts`, `caregivers.integration.test.ts` |
| Recurring changes while a client is not active | `operations.integration.test.ts` |
| Skill list | `skills.integration.test.ts` |
| Upgrade of an empty and a filled database | `steps-4-5-upgrade.integration.test.ts` |
| Imports | `import-rows.test.ts`, `portability.integration.test.ts` |
| Other agencies and missing permissions, audit of changed fields | `records.integration.test.ts` |
| Screens | `client-records.test.tsx`, `caregivers.test.tsx`, `time.test.ts`, `skill-list.test.tsx`, `cover-visit.test.tsx`, `paused-client.test.tsx`, `search-bar.test.tsx`, `form-dialog.test.tsx` |
| In a browser | `parocare-web/e2e/clients.spec.ts`, `caregivers.spec.ts` |

## Known limitations

- History starts with this version. What was overwritten earlier is gone, and a credential added earlier has no history until it changes.
- An active client can still lose the last contact who can be reached: by removing that contact, or by editing it so that both the phone and the email are blank. Neither is refused, and the client stays active. The client's page then says that a contact with a phone number or email is missing, and one is needed the next time the client becomes active.
- **Accepted, low severity:** "Add anyway" is not tied to the clients that the warning named. If another matching client appears between the warning and that click, the new client is saved without a warning about that one. This is not prevented. The audit entry does list every client that matched when it was saved.
- While a client is not active, a recurring change that would also assign open visits is refused as a whole. The visits can be changed one at a time.
- Before a client is active, the status dialog does not say what is missing. The refusal does.
- An import row with a skill that is not on the list is refused. Add the skill first.
- After a rollback, the older version can edit a credential without ending its verification or adding to its history. Those verifications have to be cleared before updating again; [the deployment guide](../deploy/README.md#going-back-before-credential-verification) has the steps. It can also save skills that are not on the list. Those stay on that record and cannot be chosen elsewhere.
- A client saved by the older version keeps no health history for that edit.

## Not built

| Item | Why |
|---|---|
| Certificate file upload (part of 5.1) | Deferred to a separate task. It first needs a storage decision: where files are kept, which types and sizes, for how long, and who may open them |
| Dated notes on clients (part of 4.10) | Outside the approved scope |
| Official notes (5.10), emergency contact and address (5.11) of caregivers | Outside the approved scope |
| Meri's availability scenarios (5.12) | **Unverified.** The list names "5.2, 5.3, 5.5" and "Add day" without saying what should happen. Someone has to ask Meri; no behaviour was assumed |
