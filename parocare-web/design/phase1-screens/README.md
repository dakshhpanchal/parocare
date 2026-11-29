# Phase 1 UI screens

SVG mockups for every Phase 1 module from the founder PRD / user-journey discussion, plus an importable `.fig`.

## Modules covered

| Module | Screens |
| --- | --- |
| Auth | Login, accept invite, notifications inbox |
| Dashboard | Ops home / action queue |
| Clients | List, detail, status-change impact |
| Caregivers | List, detail (credentials), time-off inbox |
| Scheduling | Weekly grid, drawer + quick actions, edit, conflict, publish |
| Coverage | Queue, suggestions & offers |
| Caregiver web | My schedule, visit clock |
| Verification | Exception queue, clock correction |
| Incidents | List, detail |
| Timesheets | Periods, period detail |
| Billing | Agreements, invoice drafts |
| Reporting | Fixed basic reports |
| Identity | Staff list, invite, grants |
| Agency | Settings |
| Admin (`apps/admin`) | Agency directory, detail, support session |

**Scheduling rule:** click-to-edit + quick actions. **No drag-and-drop** until Founder decision.

## Preview

```bash
cd design/phase1-screens
python3 -m http.server 4174 --bind 127.0.0.1
# open http://127.0.0.1:4174/
```

## Rebuild SVGs / PNGs / .fig

```bash
cd design/phase1-screens/scripts
npm install
npm run all
```

Output `.fig`: `fig/Parocare-Phase1-UI-screens.fig`

Import in Figma: **Create new → Import → Import from computer** (or drag into Drafts).

## Design tokens

Follows `DESIGN_SYSTEM.md`: Inter, primary `#2563EB`, bg `#F8FAFC`, surface `#FFFFFF`, semantic success/warning/error/info.
