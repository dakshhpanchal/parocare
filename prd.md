# PRD: Authorization (AuthZ)

| Field | Value |
| --- | --- |
| Product | Paro Care |
| Document | Authorization product requirements (research → v1 brief) |
| Status | Draft for discussion |
| Scope | **Authorization only** — Authentication (login, sessions, MFA, refresh) is out of scope |
| Related baseline | Current API uses flat permission strings (`users.create`, `users.read`, …); roles are not checked in code |

---

## 1. Problem

We need a clear product model for **who may do what** inside a tenant, so that:

- Every frontend module/submodule can show or hide actions (e.g. Preview) from permissions.
- Every sensitive backend API enforces the same rules (UI is never the security boundary).
- Admins can grant a **shared job role** to many people, then give **one person extra capability** without inventing a new job title (Manager A vs Manager B).

Without this, we either hard-code role names, explode custom roles per person, or leak actions in the UI that the API cannot safely allow.

---

## 2. Goals and non-goals

### Goals

1. Define a **hybrid** access model: roles for humans, permissions for the system, plus extras when needed.
2. Catalog product cases for UI, admin, scope, and security.
3. Specify how **effective permissions** drive buttons, nav, and API checks.
4. Cover the **Manager A / Manager B** story as a first-class requirement.
5. Give a starter **Module × Action** permission matrix (Users today; placeholders for next modules).

### Non-goals (this PRD)

- Authentication (identity proof, passwords, JWT issuance UX, refresh, MFA).
- Implementation details (tables, middleware vs service checks, token claim shape) — follow-up tech design.
- Field-level masking, relationship-based access (assigned patient only), and cross-tenant platform super-admin — deferred unless product later requires them.
- Per-user **deny** lists (strip a permission the role has) — not in v1.

---

## 3. Definitions

| Term | Meaning |
| --- | --- |
| **Authentication (AuthN)** | Who is this actor? (Deferred.) |
| **Authorization (AuthZ)** | What may this actor do, on which resources, inside which tenant? |
| **Permission** | Atomic capability string, e.g. `users.read`, `reports.export`. Runtime unit of enforcement. |
| **Role** | Named bundle of permissions (e.g. Manager). Admin-facing; not checked by name in app code. |
| **User extras** | Permissions granted directly to a user, on top of role(s). |
| **Effective permissions** | `union(all role permissions, user extras)`. What UI and API use. |
| **Tenant** | Org boundary; `tenant_id` from identity context; never from client body. |

---

## 4. Chosen product model: Hybrid RBAC + extras

**Decision:** Hybrid.

| Layer | Purpose |
| --- | --- |
| **Role** | Shared job baseline (Manager, Admin, Reception, …) |
| **Secondary role** | Reusable capability pack (e.g. Report Exporter) when many people may need the same extras |
| **User extras** | One-off additional permissions for a single person |
| **Permission strings** | Only thing UI gating and API authorization evaluate |

**Effective access formula (v1):**

```text
effective_permissions = union(permissions from all assigned roles, user extra permissions)
```

No deny/exclusion lists in v1.

**When to use which lever:**

| Situation | Use |
| --- | --- |
| Shared job baseline for many people | Role |
| Same extra needed by several people | Secondary role (capability pack) |
| One person needs more than peers | User extra permissions |
| Changing access for everyone in a job | Edit the role — do not edit one user |

**Anti-patterns:**

- Frontend/backend checks like `role === 'manager'`.
- Creating `manager_b` / one-off cloned roles as the normal path.
- Editing the shared Manager role just to unblock one person (that would also change Manager A).

---

## 5. Worked example: Manager A vs Manager B

**Story:** A and B are both Managers. Same job title and base access. Only B should get additional functionality (example: export reports).

| Person | Role(s) | Extra | Can export reports? |
| --- | --- | --- | --- |
| Manager A | Manager | — | No |
| Manager B | Manager | User extra `reports.export` **or** secondary role `Report Exporter` | Yes |

```text
Manager role  →  base permissions (A and B)
Manager B     →  base + extra
Manager A     →  base only
```

**Why pure RBAC is not enough alone:**

| Workaround | Problem |
| --- | --- |
| `Manager` vs `Manager+Export` roles | Role explosion; titles stop matching jobs |
| Put export on shared `Manager` | A gets it too |
| Clone `Manager-B-Custom` | Drift and audit confusion |
| Multiple roles / user extras | Fits hybrid — preferred |

**Admin must be able to:**

1. Assign the same base role to A and B.
2. Add additional permission(s) or a secondary role **only to B**.
3. See **effective access** for B, split into “From role(s)” vs “Additional”.
4. Answer audit question: “Why can B export?” → user extra or secondary role X, not Manager alone.

**Inheritance rules:**

- If Manager later gains a permission → A and B both get it.
- If Manager later loses a permission → A and B both lose it, unless B still has it via user extra or another role.

---

## 6. Permission hierarchy

```text
Tenant / Org
  └── Module              (e.g. Users, Patients, Reports)
        └── Submodule     (screen / feature area — only when UI truly splits)
              └── Action  (view | create | edit | delete | export | approve | …)
```

**Product language → system permission (convention):**

| Product language | System permission |
| --- | --- |
| View Users | `users.read` |
| Add User | `users.create` |
| Edit User | `users.update` |
| Remove User | `users.delete` |
| Export Reports | `reports.export` |

CRUD is the minimum set. Extra verbs (export, approve, assign, invite, manage settings) are added per module when the product needs them.

**Frontend example (Preview button):**

- Module/submodule action `view` → permission `patients.read` (example).
- With permission: show Preview; API `GET` allowed.
- Without: hide (or disable) Preview; API returns **403**.

---

## 7. Product cases

### A. Actors (v1 assumption)

| Actor | Notes |
| --- | --- |
| Org admin | Manages roles, membership, extras inside one tenant |
| Staff / operator | Day-to-day use under effective permissions |
| Read-only auditor | View (+ export if granted); no mutate |
| Deferred | Patient/family portal, platform super-admin, service bots |

*Open: confirm whether v1 is org staff only.*

### B. Scope

| Scope | v1 | Later |
| --- | --- | --- |
| Tenant-wide (all records in org, still tenant-isolated) | Yes | — |
| Own only / assigned only / team / field-level / status-gated | No | When a care-assignment (or similar) module needs it |

Tenant isolation is **not** a permission; it is always enforced.

### C. UI permission matrix (behavior rules)

| UI element | Typical permission | Denied behavior (v1 default) |
| --- | --- | --- |
| Nav / menu item | `module.read` | Hide |
| List page | `*.read` | Redirect or empty “no access” |
| Preview / View | `*.read` | Hide |
| Create / Add | `*.create` | Hide |
| Edit / Save | `*.update` | Hide or read-only mode |
| Delete | `*.delete` | Hide |
| Export / Print | `*.export` | Hide |
| Admin / settings | `*.manage` or admin role perms | Hide section |
| Bulk actions | Same as single action | Hide toolbar |

**Rules:**

1. **Hide** unauthorized primary actions by default (clutter down). Optional later: disable + tooltip for discovery.
2. Frontend permission map is **UX only**; backend always re-checks.
3. Partial access is valid (list yes, preview no → row actions filtered).
4. Drive UI from **effective permissions**, never role name.
5. Stale grants after admin changes: refresh strategy ties to AuthN later; AuthZ UX must assume permissions can change mid-day.

### D. Backend / security requirements

- Every sensitive read and every mutation declares required permission(s).
- Missing permission → **403 Forbidden** (not 401; 401 = not authenticated).
- Wrong tenant → empty / not found; do not leak cross-tenant existence where sensitive.
- Having `*.read` does not allow another tenant’s data (IDOR prevention via tenant scope).
- UI hide ≠ security; API is source of truth.
- Optional: audit log of denied (403) attempts and of grant changes.

### E. Administration

- Create / edit role → attach permission set → assign role to user (or on invite).
- Multiple roles → union.
- Grant **user extras** and/or **secondary roles**.
- Default role for new members.
- Last-admin protection (cannot remove sole admin).
- Clone role / templates by job function (careful: not a substitute for user extras).
- **Effective permissions preview** on the user detail screen.

### F. Lifecycle

- Deactivated user → no access (session invalidation is AuthN follow-up).
- New module ships → **fail closed** (no one has new permissions until granted); Admin role template may be updated deliberately.
- Feature flags ≠ permissions (flag = product available; permission = this user may use it).
- Soft-deleted / trash access → separate permission if product needs it (e.g. `*.read_deleted`).

### G. Same role, different capability

Covered in [§5](#5-worked-example-manager-a-vs-manager-b). Required for hybrid v1.

---

## 8. Permission catalog (v1 starter)

### Users (exists in backend today)

| Submodule / surface | Action | Permission | UI examples |
| --- | --- | --- | --- |
| Users list / detail | View | `users.read` | Nav, list, Preview |
| Users | Create | `users.create` | Add user |
| Users | Edit | `users.update` | Edit / Save |
| Users | Delete | `users.delete` | Remove / soft-delete |

### Placeholders (next modules — fill when epic starts)

| Module | Likely permissions (draft) | Notes |
| --- | --- | --- |
| Reports | `reports.read`, `reports.export` | Natural home for Manager B extra |
| Roles & access admin | `roles.read`, `roles.manage`, `members.assign` | Who may change AuthZ itself |
| Patients (future) | `patients.read/create/update/delete` | Confirm scope rules before ship |
| Settings | `settings.read`, `settings.manage` | Tenant configuration |

**Process:** Every new module epic includes an updated Module × Action row before UI is built.

---

## 9. Admin experience (v1)

1. **Roles** — list/create/edit; checklist of permissions; show member count.
2. **Assign role(s)** on user invite or user detail.
3. **Additional access** on user detail:
   - Add secondary role, and/or
   - Toggle individual extra permissions.
4. **Effective permissions** panel:
   - Grouped by source: Role: Manager / Role: Report Exporter / Direct grant.
5. **Danger states** — removing last admin; granting `roles.manage` to non-admins (confirm).
6. **Search & autocomplete** — see §9.1.

### 9.1 Search & autocomplete

Every **list** and every **catalog picker** includes search. Pickers use an **autocomplete combobox** (not a bare text field).

| Surface | Control | Matches | Notes |
| --- | --- | --- | --- |
| Roles list | Search field + **Search** button above table | Role name, description | Empty → “No roles match”; Enter or button submits |
| Users list | Search field + **Search** button above table | Name, email | Primary find path; debounce optional; button always available |
| Role edit — permissions | Filter field + **Search** button | Label + key (`export`, `users.read`) | Narrows checklist; Save still required |
| Add permission (user extras) | Autocomplete combobox | Grantable permissions not already effective | Show label + key; highlight match |
| Add role | Autocomplete combobox | Role name | Exclude already assigned |
| Assign members to role | User autocomplete | Name, email | When Members tab exists (later) |

**Not searched in v1:** Effective permissions panel (read-only audit), 403 page, global command palette.

**Autocomplete rules:**

- Placeholder e.g. `Search permissions…`; visible label on the control.
- Results show human label and system key (`Export reports` · `reports.export`).
- Keyboard: ↑↓ Enter Esc; mouse select; touch row ≥ 44px.
- Empty: `No permissions match “xyz”`.
- Already effective: omit or disabled “Already effective”.
- A11y: combobox / listbox pattern (`aria-expanded`, active descendant, result count).

**Hero flow:** Manager B → Add permission → type `export` → select `reports.export` → Additional access + Effective source “Additional”.

---

## 10. Error and empty states

| Situation | Product behavior |
| --- | --- |
| Not authenticated | 401 / login (AuthN) |
| Authenticated, no permission | 403; page or toast: “You don’t have access” |
| Nav item not permitted | Hidden |
| Deep link to forbidden screen | Dedicated no-access state (not a blank crash) |
| Admin views B’s access | Clear “from role” vs “additional” |

---

## 11. Success metrics (product)

- Admin can grant B an extra capability without changing A’s access or renaming roles.
- No production incident where UI offered an action the API rejected for missing permission (except race after revocation).
- New modules ship with a permission matrix before release.
- Support/audit can explain why a user has a given action from grant source.

---

## 12. Phasing

| Phase | Deliverable |
| --- | --- |
| **Now** | This PRD agreed; permission naming convention locked |
| **AuthZ v1 product** | Roles, role↔permission map, user↔role, user extras, effective preview; API continues to enforce permission strings |
| **Frontend gating** | Shared permission helper; module buttons/nav wired to effective list |
| **AuthN (separate PRD)** | Login, token lifecycle, how effective permissions are loaded/refreshed |
| **Later** | Own/assigned scope, field-level, ReBAC, portal actors, platform admin |

---

## 13. Open questions

1. v1 actors: org staff only, or also patient/family portal?
2. Is tenant-wide CRUD enough until clinical assignment exists?
3. Admin UX for Manager B: **user extras**, **secondary roles**, or **both** in v1? (PRD currently allows both; we can narrow.)
4. Hide vs disable as the default for denied secondary actions?
5. Is platform / cross-tenant super-admin in roadmap?
6. Who owns the Module × Action matrix as epics land (PM checklist)?
7. Search inside Effective permissions in v1? (Default: no.)

---

## 14. Figma screens (UI/UX)

**File:** [Paro Care — Authorization](https://www.figma.com/design/ExcgeSIe9KG10UqaUXCeaW)

| Frame | Purpose |
| --- | --- |
| 00 Cover — AuthZ UX map | IA flow + design principles |
| 01 Roles — List | Role baselines + **list search** |
| 02 Role — Edit Manager | Permission checklist + **permission filter** |
| 03 User — Manager A | Base only; empty extras; cannot export |
| 04 User — Manager B | Extras + **open Add permission autocomplete** |
| 05 / 05b Users | Preview gated + **list search** |
| 06 No access / 403 | Authenticated but unauthorized + recovery CTAs |
| 07 Search & autocomplete | Shared field + dropdown states (idle / results / empty) |

**UX principles applied:** clear hierarchy (title → status → roles → extras → effective), status feedback banners, hide unauthorized primary actions, source labels (not color alone), 403 recovery paths, list search + autocomplete pickers, consistent app shell.

---

## 15. Appendix — current technical baseline (context only)

Not requirements for AuthN; facts about today’s backend:

- Permissions: `users.create | users.read | users.update | users.delete` in `src/shared/auth/permissions.ts`.
- Checks live in application services; JWT carries `permissions[]` + `tenantId`.
- README rule: permissions are strings; roles are not checked in code.
- This PRD keeps that enforcement unit and adds the **product** layer (roles + extras → effective permissions).

---

## 16. Decision log

| Date | Decision |
| --- | --- |
| 2026-11-17 | AuthZ discussed before AuthN |
| 2026-11-17 | Hybrid model selected: roles + permissions + user extras / secondary roles |
| 2026-11-17 | Manager A vs B (same role, B gets more) is a required v1 case |
| 2026-11-17 | Runtime checks use effective permissions only, never role name |
| 2026-11-17 | Figma AuthZ screens drafted under uiuxdesign principles |
| 2026-11-17 | Search on lists; autocomplete on Add permission / Add role; no Effective search in v1 |
| TBD | Narrow extras UX to extras-only, secondary-roles-only, or both |
| TBD | Confirm personas and scope depth for v1 |
