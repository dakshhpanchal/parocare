# Remediation roadmap

The 12-step plan for working through Meri's review of Parocare. It is the permanent record of the plan, so any new conversation can pick it up. Keep the steps in this order; do not regroup them by technical layer.

Last updated: 31 December 2026.

## Status

| Step | Title | Status |
|---|---|---|
| 1 | Login and Security | **COMPLETE** |
| 2 | Staff, Roles and Permissions | **COMPLETE** |
| 3 | Settings and Areas | **IMPLEMENTATION IN PROGRESS** |
| 4 | Clients | IMPLEMENTATION IN PROGRESS (built; awaiting independent review) |
| 5 | Caregivers | IMPLEMENTATION IN PROGRESS (built; awaiting independent review) |
| 6 | Scheduling | IMPLEMENTATION IN PROGRESS (built; awaiting independent review) |
| 7 | Coverage | IMPLEMENTATION IN PROGRESS (built; awaiting independent review) |
| 8 | Caregiver App | NOT STARTED |
| 9 | Verification, Timesheets and Billing | NOT STARTED |
| 10 | Incidents and Reports | NOT STARTED |
| 11 | Admin Portal | NOT STARTED |
| 12 | Whole-Application Audit and Acceptance | NOT STARTED |

Step documents: [Step 2](./STEP_2.md) · [Step 3 audit](./STEP_3_AUDIT.md) · [Step 3 implementation](./STEP_3.md) · [Steps 4 and 5](./STEP_4_5.md) · [Steps 6 and 7](./STEP_6_7.md)

## Product authority and precedence

1. **The founder's document is the authority** for product requirements and approved decisions: [`documentation/reference/Parocare_Phase_1_Complete_Founder_Requirements_For_Engineer_03Nov2026.pdf`](./reference/Parocare_Phase_1_Complete_Founder_Requirements_For_Engineer_03Nov2026.pdf)
2. **Meri's review is the remediation checklist**: `documentation/reference/Parocare review – meri list (step by step).pdf`
3. If a review suggestion conflicts with an approved founder requirement or [`DECISIONS.md`](./DECISIONS.md), **the approved requirement wins**.

> **Meri's review is not in the repository.** On 30 December 2026 it was missing from the path above. The Step 3 audit read a copy with the same name from the owner's Downloads folder (6 pages, dated 25 December 2026, SHA-256 starting `bb734ccef709e655`). Add it at the path above so future conversations can read it.
>
> The review cites decisions by number (FD-1, FD-3, FD-6, FD-7). No document in the repository uses those numbers, so do not guess what they say. Ask the product owner for the list.

### Explicit constraints

- Contractor GPS remains OFF unless explicitly approved.
- Client signature remains optional and OFF by default.
- Scheduled hours, preferred weekly targets and actual hours remain distinct.
- Actual visit timestamps must never be overwritten by corrections.
- Employee and genuine independent contractor workflows remain separate.
- Tenant isolation, auditability and server-side authorization are mandatory.
- Deferred capabilities must not silently enter Phase 1.
- Existing approved support-session policy takes precedence over conflicting suggestions unless the product owner changes it.

Record every unresolved item as **OPEN / DECISION REQUIRED**. Do not silently turn suggestions into requirements.

## Workflow rules

- **Claude does not commit, stage or push**, and does not run destructive Git operations: no stash, reset, checkout, clean or discard.
- **A human controls every commit.** A step is not complete until a human has approved and made its commit.
- Work on one step at a time, starting with a read-only audit. Implementation starts only when a human asks for it.
- Never run destructive database operations, or change existing databases or Docker volumes. Test on isolated databases.
- Never report a test as passed unless it was run.
- Report uncertainty instead of inventing a product decision.

## When a step is complete

Every step needs all five:

1. **Implementation** of the agreed scope. Items awaiting a decision are listed as OPEN and left unbuilt.
2. **Independent audit** of the finished work, separate from the implementation, with its findings resolved or explicitly accepted.
3. **Regression tests** for each defect fixed, with the full backend, web and browser suites passing.
4. **Documentation**: the step document, plus any change to DECISIONS.md and ARCHITECTURE.md.
5. **Human-approved commit**, with its hash and message recorded here.

## The 12 steps

### Step 1 — Login and Security

- Password lockout and authentication security.
- Demo OTP exposure.
- Caregiver authentication on new devices.
- Security headers.
- Hosting and Canadian-region verification.

Status: **COMPLETE.**

### Step 2 — Staff, Roles and Permissions

- Staff account lifecycle and invitations.
- Roles, individual permissions and permission removal.
- Caregiver account/profile association.
- Staff filters and permission history.
- Authorization and tenant integrity.

Status: **COMPLETE.**
Commit: `ab6c09841dcaf82c012ff88abe4bc52bf906fa85`
Message: `feat(parocare): complete step 2 staff identity and access management`

### Step 3 — Settings and Areas

- Mandatory certificate, contractor GPS, client signature and geofence settings.
- Postal-prefix-based area mapping.
- Correct mapping of Doris's New Westminster address.
- Correct mapping of Margaret's alternate address and home address.
- Area deletion impact preview.
- Employee location collection and browser permission workflow.
- Postal-code auto-mapping with manual override.
- Geofence radius and caregiver disclosure.
- Out-of-geofence visit review.
- Decide whether postal-prefix changes affect existing addresses.
- Contractor location policy remains subject to explicit governance approval.

Status: **IMPLEMENTATION IN PROGRESS.** Findings: [STEP_3_AUDIT.md](./STEP_3_AUDIT.md). What was built, and the decisions still open: [STEP_3.md](./STEP_3.md). Not complete until it has been audited independently and a human has made the commit. Employee location, contractor location, geofencing and client signature are not built.

### Step 4 — Clients

- Client medical notes, allergies, care plans and status history.
- Duplicate-client detection.
- Valid client status transitions.
- Required address/contact validation.
- Duplicate contact prevention.
- Hospitalization return date and visit status consistency.
- Client area changes and their impact on caregiver matching.
- Visit history and dated notes.
- Verify primary contact behavior.

Status: **IMPLEMENTATION IN PROGRESS.** Built together with step 5: [STEP_4_5.md](./STEP_4_5.md). Not complete until it has been reviewed independently and a human has made the commit. Dated notes on clients are not approved and not built.

### Step 5 — Caregivers

- Certificate file uploads, verification history and verifier attribution.
- Controlled skill catalogue rather than free text.
- Availability display and validation.
- Employee/contractor and credential filters.
- Caregiver search reset behavior.
- Time-off approval impact confirmation.
- Required caregiver contact fields.
- Availability error messages.
- Official notes, emergency contact and address.
- Remaining availability scenarios.

Status: **IMPLEMENTATION IN PROGRESS.** Built together with step 4: [STEP_4_5.md](./STEP_4_5.md). Not complete until it has been reviewed independently and a human has made the commit. Certificate file upload is deferred. Official notes, emergency contact and address are not approved and not built. The remaining availability scenarios (5.12) are unverified: nobody has explained them.

### Step 6 — Scheduling

- Recurring series split/edit/cancel correctness.
- Start/end time validation.
- Visit-change reasons.
- Day-view date navigation.
- Required service validation.
- Publish-week caregiver notification details.
- Human-readable conflict errors.
- Time input and keyboard verification.

Review follow-up covers M1, M3, M4 and L4–L10, including series confirmation, publishing, historical diagnostics and concurrency.

Status: **AWAITING INDEPENDENT RE-REVIEW after RR1–RR7.** Built together with step 7: [STEP_6_7.md](./STEP_6_7.md). Not complete until it has been reviewed independently and a human has made the commit. "2 PM saved as 12" could not be reproduced in Chrome; other browsers were not tried.

### Step 7 — Coverage

- Call-off caregivers must not remain assignable.
- Gender and other eligibility restrictions.
- Call-off received-time capture and historical time entry.
- Offer state and duplicate-send prevention.
- Eligibility explanation and skill correctness.
- Employee assignment/offer workflow.
- Failed-email phone follow-up.

Review follow-up covers H1, M2, M5 and L1–L4, including replacement, ownership and call timing. The approved L3 limit for historical call entry is recorded in [DECISIONS.md](./DECISIONS.md#scheduling-and-coverage).

Status: **AWAITING INDEPENDENT RE-REVIEW after RR1–RR7.** Built together with step 6: [STEP_6_7.md](./STEP_6_7.md). Not complete until it has been reviewed independently and a human has made the commit. Escalation after a set time is not built. FD-6 and FD-7 are open.

### Step 8 — Caregiver App

- Mobile form layout and viewport behavior.
- Approved time-off visit status.
- Duplicate accept prevention.
- Useful, human-readable notifications.
- User session isolation after sign-out and account switching.

Status: **IMPLEMENTED 1 January 2027, awaiting review.** See [STEP_8_12.md](./STEP_8_12.md#step-8--caregiver-app).

### Step 9 — Verification, Timesheets and Billing

- Correcting clock-in/out and recording not-worked visits.
- Effective-dated rate history and historical billing correctness.
- Agreement history.
- Short/early visit warnings.
- Early clock-in display.
- Verification filters, bulk actions and accurate status badges.
- Prevent recording actual times for unassigned visits.
- Correction duration warnings.
- Missing/pending visit reconciliation.
- Review versus visit counts.
- Timesheet blocking visit visibility.
- Payable, billable and overtime hours.
- Timesheet and invoice exports.
- Invoice review exclusions and detail.
- Rounding policy.
- Short-visit display.
- Early clock-out reason.
- GST/PST tax treatment requires accountant/product confirmation.

Status: **IMPLEMENTED 1 January 2027, awaiting review.** See [STEP_8_12.md](./STEP_8_12.md#step-9--verification-timesheets-and-billing).

### Step 10 — Incidents and Reports

- Incident type, occurrence date/time and visit association.
- Incident filters and responsible-owner requirements.
- Severity definitions.
- Dashboard pending offers and ownership.
- Credential exception navigation.
- Correct labels and grammar.
- Report date ranges and period metadata.
- Human-readable report fields and values.
- Duplicate replacement activity.
- Approved-hours consistency.
- Timesheet visibility in reports.
- Screen/CSV column consistency.
- Incident improvements.
- Import test verification.

Status: **IMPLEMENTED 1 January 2027, awaiting review.** See [STEP_8_12.md](./STEP_8_12.md#step-10--incidents-and-reports). 10.9 (import test) waits for Meri's sample file.

### Step 11 — Admin Portal

- Mandatory operator MFA.
- Support-session approval/notification policy.
- Support-session concurrency policy.
- Human-readable agency/operator identity in session lists.
- Support-session access audit.
- Justification validation.
- Agency details in admin views.
- Agency creation timezone and province.
- Cleanup of test agencies only after explicit approval.
- Read-only session recording proposal.
- Server-enforced read-only support access.
- Agency suspension and duplicate-name validation.

Status: **IMPLEMENTED 1 January 2027, awaiting review.** See [STEP_8_12.md](./STEP_8_12.md#step-11--admin-portal). Session recording is not built; test agencies are not removed.

### Step 12 — Whole-Application Audit and Acceptance

- Owner-facing audit log interface.
- Consistent date formatting.
- Consistent search/filter coverage.
- Realistic geographically varied demo data.
- Verify cross-tenant data isolation.
- Test email failure flow.
- Decide whether lift/special skills require credentials.
- Full end-to-end founder acceptance testing.

Status: **IMPLEMENTED 1 January 2027, awaiting review.** Audit log, one date format, search coverage, demo data, isolation and email-failure tests; see [STEP_8_12.md](./STEP_8_12.md#step-12--whole-application). The lift-skill question and the founder's own acceptance run remain with the founder.

## OPEN / DECISION REQUIRED

Items the roadmap or Meri's review already marks as undecided. Each step's audit may add more.

| Step | Decision | Status |
|---|---|---|
| 1 | Server region (Canada). Still open question 3 in DECISIONS.md, although the step is complete | OPEN / DECISION REQUIRED |
| 3 | Contractor location: whether to collect it at all. OFF until approved | OPEN / DECISION REQUIRED |
| 3 | Employee location and geofencing | DECIDED 1 Jan 2027: built, OFF by default per agency, employees only, radius setting, disclosure, outside or missing goes to review |
| 3 | Whether prefix changes affect existing addresses. DECISIONS.md already says they never do in bulk; confirm or change it | OPEN / DECISION REQUIRED |
| 5 | Certificate files: where they are stored, which types and sizes, how long they are kept, who may open them | OPEN / DECISION REQUIRED |
| 5 | What the availability scenarios in item 5.12 of Meri's review are | OPEN / DECISION REQUIRED |
| 7 | FD-6 | DONE 1 Jan 2027: the review's own label for "the Not eligible list is too long; people without the skill show as Qualified". The skill check was fixed in steps 6–7 (test 'calls only someone with the credentials and skills qualified'); the Not eligible list is now closed by default |
| 7 | FD-7 | DECIDED 1 Jan 2027: employees may be assigned or offered; contractors offered only |
| 7 | Whether an uncovered visit should also escalate after a set time, and after how long | OPEN / DECISION REQUIRED |
| 9 | GST/PST on home care: ask an accountant | OPEN / DECISION REQUIRED |
| 9 | Rounding policy | DECIDED 1 Jan 2027: per agreement, up (default), nearest or down |
| 11 | Support sessions: approval or notification | DECIDED 1 Jan 2027: no approval; the owner is notified by email and in the app |
| 11 | Several support sessions at once | DECIDED 1 Jan 2027: one per operator; a new one ends the older |
| 11 | Recording read-only support sessions (a proposal) | OPEN / DECISION REQUIRED |
| 11 | Removing the test agencies: only after explicit approval | OPEN / DECISION REQUIRED |
| 12 | Whether lifting and other special skills need a credential | OPEN. Default meanwhile: skills are skills, credentials are separate; an agency that wants proof makes a credential type and requires it on the client |

The full Step 3 list is in [STEP_3_AUDIT.md](./STEP_3_AUDIT.md#questions-for-the-product-owner).

## How to resume in a new ChatGPT conversation

Paste this into the new conversation, in ChatGPT or another assistant that can read the repository:

> Before continuing, read these files in the Parocare repository, in this order:
>
> 1. `documentation/REMEDIATION_ROADMAP.md`
> 2. `documentation/DECISIONS.md`
> 3. `documentation/ARCHITECTURE.md`
> 4. The document for the current step, for example `documentation/STEP_3_AUDIT.md`
>
> Then tell me the current step, its status and its open decisions. Follow the workflow and precedence rules in the roadmap. Do not commit, stage or push. Do not start implementing until I ask.

If the assistant cannot open the repository, attach those files and both source PDFs. Compare the roadmap with `git log` first: if they disagree about a step's status, ask before continuing.
