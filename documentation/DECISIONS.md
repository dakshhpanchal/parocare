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

## Defaults in use, change if wrong

| Default | Where it matters |
|---|---|
| Open configuration (rates, offer deadline, geofence, approvers) stays blank; nothing is invented | Settings, scheduling, billing |
| Timesheet approval limited to Owner and Admin | Subphase 11 |
| Grants-screen wildcards such as `scheduling.*` are shorthand; exact strings are stored | Permissions |
| Token lifetimes: access 15 minutes, session 14 idle days, invitation 7 days, reset 1 hour | Identity |
| Deployment on AWS in a Canadian region (suggested, not required by any document) | Subphase 16 |

## Open questions for the product team

1. Which email provider?
2. Is the 4-hour offer deadline in the settings mockup approved, or blank per agency?
3. Who approves timesheets and constraint overrides?
4. Pay rates, bill rates and tax handling?
5. Timesheet period length?
6. Will any caregiver work for two agencies on Parocare? The current design needs a separate email for each.
7. Can one caregiver be both employee and contractor?
8. Does the authorization PRD's role management need screens in Phase 1?
9. Which parts of the general [frontend handover](./reference/Frontend-Observability-Handover.md) are intended for Parocare?
10. Should the repository stay public?

Still unset by the requirements: offer deadlines, rates, geofence policy, approvers, pilot pricing, and whether to enable drag-and-drop, GPS or signatures.
