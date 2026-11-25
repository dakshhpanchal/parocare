# Phase 1 UI — teammate handoff (editable Figma Design files)

Full product requirements (client wants, architecture, repos, all screens): [`docs/PRD-Phase-1.md`](../../docs/PRD-Phase-1.md).

These are **real Figma Design files** with screens imported as **editable SVG vector layers** (not flat PNG dumps). Double-click a screen in Figma to select text, shapes, and groups.

**Master file (all 35 screens, overlap fixes, normal layer names):**  
https://www.figma.com/design/R5lOlF0pCnpQrGQSH8XYGy  
`Parocare Phase 1 — All flows`

Layer names: `module__NN-name.svg` only — no `FIXED` suffix.

---

## How to read this

1. Prefer a **per-module flow file** below when reviewing one area.
2. Use the **Primary ops journey** table for the end-to-end spine.
3. Scheduling rule: **click-to-edit + quick actions. No drag-and-drop.**

---

## Per-module Design files (flow-wise)

| Module | Figma Design file |
| --- | --- |
| Auth | [Parocare Phase 1 — Auth flow](https://www.figma.com/design/Lc04rgLrsp1o4ZHYCTE0GJ) |
| Dashboard | [Parocare Phase 1 — Dashboard flow](https://www.figma.com/design/uUflSYGWE3CFUpFEugBsZj) |
| Clients | [Parocare Phase 1 — Clients flow](https://www.figma.com/design/AanWpLFH9gCLiiuhtIvx7A) |
| Caregivers | [Parocare Phase 1 — Caregivers flow](https://www.figma.com/design/rFOKNk1QdZj1ZrT4wTIQnX) |
| Scheduling | [Parocare Phase 1 — Scheduling flow](https://www.figma.com/design/iql9CJNVC4XGPbEOxcYf5D) |
| Coverage | [Parocare Phase 1 — Coverage flow](https://www.figma.com/design/nfeayFk7mUNY0tJF8hTBVl) |
| Caregiver web | [Parocare Phase 1 — Caregiver web flow](https://www.figma.com/design/PcI96gLViSEdc1ytZnlkDA) |
| Verification | [Parocare Phase 1 — Verification flow](https://www.figma.com/design/yevoW2Eg1Fn7BsRlHujaRz) |
| Timesheets | [Parocare Phase 1 — Timesheets flow](https://www.figma.com/design/tjRwfQn6P5vQpHTV6d7qM4) |
| Billing | [Parocare Phase 1 — Billing flow](https://www.figma.com/design/UaGl69z6KA9rs842TUEnlN) |
| Incidents | [Parocare Phase 1 — Incidents flow](https://www.figma.com/design/VJsr2EUEl4khkFfEFVTRcl) |
| Reporting | [Parocare Phase 1 — Reporting flow](https://www.figma.com/design/392YNDLxnKEw1fx9iJEP52) |
| Identity | [Parocare Phase 1 — Identity flow](https://www.figma.com/design/xNSgni5eYr6YOiN5ZXZHuB) |
| Agency | [Parocare Phase 1 — Agency flow](https://www.figma.com/design/J3FRTF88nAQ7MDR2Ly6t5X) |
| Admin | [Parocare Phase 1 — Admin flow](https://www.figma.com/design/u9XKRcfeO2Z9TWOow2PSwH) |

**Cleanup:** older draft copies that still contain `*-FIXED` layers (or pre-fix overlaps) can be deleted from Figma drafts. Use the links above only.

Legacy PNG dump (reference only): https://www.figma.com/design/DtSlcsVWalXaBBWK1Xzs42

FigJam maps: [Modules](https://www.figma.com/board/UPZ6V2NY5NXaHVys3BQSEt) · [Primary ops journey](https://www.figma.com/board/4Ut1tBAnRZsx1qpJhV6B1Y)

---

## Primary ops journey (review order)

| Step | Module | Screen layer | What teammate should understand |
| --- | --- | --- | --- |
| 1 | Auth | `auth__01-login` | Agency staff sign-in |
| 2 | Auth | `auth__02-accept-invite` | Invite activation |
| 3 | Dashboard | `dashboard__01-ops-home` | Action queue: uncovered, offers, clocks, incidents |
| 4 | Clients | `clients__01-client-list` | Status filters (Inquiry → Discharged) |
| 5 | Clients | `clients__02-client-detail` | Contacts / requirements / locations tabs |
| 6 | Clients | `clients__03-status-change` | Impacted future visits; history preserved |
| 7 | Caregivers | `caregivers__01-caregiver-list` | Employee vs contractor paths |
| 8 | Caregivers | `caregivers__02-caregiver-detail` | Credentials; hard-block if missing |
| 9 | Caregivers | `caregivers__03-time-off-inbox` | Approve/decline; flag affected visits |
| 10 | Scheduling | `scheduling__01-weekly-schedule` | Click cells; **no DnD** |
| 11 | Scheduling | `scheduling__02-visit-drawer-quick-actions` | Drawer + quick actions menu |
| 12 | Scheduling | `scheduling__03-edit-visit-dialog` | Series scope: this / future / series |
| 13 | Scheduling | `scheduling__04-constraint-conflict` | Hard block vs warning + override reason |
| 14 | Scheduling | `scheduling__05-publish-week` | Summary; open shifts stay uncovered |
| 15 | Coverage | `coverage__01-coverage-queue` | Call-offs / escalations |
| 16 | Coverage | `coverage__02-suggestions-and-offers` | Plain-language eligibility; offer vs assign |
| 17 | Caregiver web | `caregiver-web__01-my-schedule` | Mobile web schedule |
| 18 | Caregiver web | `caregiver-web__02-visit-clock` | Clock in/out; GPS/signature OFF defaults |
| 19 | Verification | `verification__01-exception-queue` | Short visit / missing clock-out |
| 20 | Verification | `verification__02-clock-correction` | Correction keeps original evidence |
| 21 | Timesheets | `timesheets__01-periods` | Period list |
| 22 | Timesheets | `timesheets__02-period-detail` | Actual vs payable distinct |
| 23 | Billing | `billing__01-agreements` | Agreement rules (no invented rates) |
| 24 | Billing | `billing__02-invoice-drafts` | Drafts only; no payment collection |
| 25 | Incidents | `incidents__01-incident-list` + `02-detail` | Structured records; no SOS |
| 26 | Reporting | `reporting__01-basic-reports` | Fixed reports only |
| 27 | Identity | `identity__01-staff-list` → `02-invite` → `03-grants` | Staff + permissions |
| 28 | Agency | `agency__01-settings` | Tenant settings |
| 29 | Admin | `admin__01-agency-directory` → `02-detail` → `03-support-session` | Platform only (`apps/admin`) |

Also: `auth__03-notifications-inbox` (offers / schedule / exceptions).

---

## Module catalog

### Auth / shell
- Login → Accept invite → Notifications inbox

### Dashboard
- Ops home (action lists)

### Clients
- List → Detail → Status change (impact preview)

### Caregivers
- List → Detail (credentials) → Time-off inbox

### Scheduling (office)
- Weekly grid → Drawer + quick actions → Edit visit → Conflict/override → Publish  
- **Constraint:** no drag-and-drop until Founder decision

### Coverage
- Queue → Suggestions & offers (employee assign vs contractor offer)

### Caregiver web + verification
- My schedule → Visit clock → Exception queue → Clock correction

### Timesheets + billing
- Periods → Period detail → Agreements → Invoice drafts  
- Keep **actual / employee payable / contractor payable / client billable** distinct

### Incidents / reporting / identity / agency
- Incidents list/detail · Fixed reports · Staff/invite/grants · Settings

### Admin (`apps/admin`)
- Agency directory → Agency detail (activate/suspend) → Support session (time-limited, audited)

---

## Repo paths

- SVGs (source of Figma vectors): `design/phase1-screens/<module>/`
- Inventory: `design/phase1-screens/SCREEN_INVENTORY.md`
- Local `.fig` archive: `design/phase1-screens/fig/Parocare-Phase1-UI-screens.fig`
