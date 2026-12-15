# Location Helpers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Postal prefixes fill address areas, Settings lists missing drive times that visits use, and the schedule shows travel warnings on assigned visits.

**Architecture:** Prefixes are a `text[]` column on `service_areas`, checked unique per agency in `AreaService` under the agency lock; the clients module gets an `areaForPostal` port. Missing pairs and visit warnings are pure functions over the existing `Travel` lookup and `Board`; warnings travel as a new `warnings` field on `VisitView`, separate from `problems` so Coverage (`needingCover`) is unchanged.

**Tech Stack:** Fastify + Zod + Drizzle + Vitest (PGlite and PostgreSQL via `engines`), Next.js + TanStack Query, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-15-location-helpers-design.md`

## Global Constraints

- Prefix format: upper-case, spaces removed, `^[A-Z]\d[A-Z]$` (e.g. `V6K`). A prefix belongs to at most one area per agency.
- An area chosen by hand always wins; auto-fill only when no area is given.
- On update, auto-fill only when no area is given **and** the postal code changed. Existing addresses are never rewritten in bulk.
- Missing-travel window: today to today + 28 days, statuses `scheduled`; only consecutive same-day visits of one caregiver; pairs with both areas known, different, and no stored time.
- Travel warnings never block, never enter `problems`, never change `needingCover`.
- Applied migrations are immutable: add `0013_area_postal_prefixes.sql`.
- After route/schema changes: `npm run openapi:export` (backend) then `npm run api:types` (web); review the diff.
- Copy style: plain, short sentences, curly apostrophes as in existing messages.

## Review Focus

1. Postal code `v6k2a1`, ` V6K 2A1 `, or a US ZIP `98101` — first two fill area by `V6K`; ZIP fills nothing and does not error. (Task 1 test.)
2. Prefix moved from one area to another in one save, or entered twice in one list — second area refused with a clear message; duplicates in one list are collapsed. (Task 1 test.)
3. Area removed after its prefixes were set — its prefixes stop matching (soft-deleted rows not consulted). (Task 1 test.)
4. Overnight visit or a cancelled visit between two others — cancelled visits ignored for missing pairs and warnings. (Task 2 and 3 tests.)
5. Visit in the past or already started — no warnings (same rule as `problems`: only `scheduled`, date ≥ today). (Task 3 test.)

---

### Task 1: Postal prefixes on areas and address auto-fill (backend)

**Files:**
- Create: `parocare-backend/src/database/migrations/0013_area_postal_prefixes.sql`
- Modify: `parocare-backend/src/modules/areas/domain/area.ts`, `.../areas/infrastructure/tables.ts`, `.../areas/application/area-service.ts`, `.../areas/presentation/area.routes.ts`, `.../areas/areas.module.ts`
- Modify: `parocare-backend/src/modules/clients/clients.module.ts`, `.../clients/application/client-service.ts`, `parocare-backend/src/modules/operations.ts`
- Test: `parocare-backend/tests/travel.test.ts` (unit), `parocare-backend/tests/location-helpers.integration.test.ts` (new; copy harness helpers from `matching.integration.test.ts`)

**Interfaces:**
- Produces: `normalizePrefixes(input: readonly string[]): string[]` and `prefixOf(postalCode: string): string | null` in `areas/domain/area.ts`; `Area.postalPrefixes: string[]`; lookup `areaForPostal(tenantId: string, postalCode: string): Promise<string | null>` on `AreasModule.lookup`; clients dep `areaForPostal` with the same signature.
- API: `POST /api/v1/agency/areas` and `PATCH /api/v1/agency/areas/:id` accept optional `postalPrefixes: string[]` (max 50 items); responses include `postalPrefixes`.

- [ ] **Step 1: Migration** — `ALTER TABLE service_areas ADD COLUMN postal_prefixes text[] NOT NULL DEFAULT '{}';`. Table column `postalPrefixes: text('postal_prefixes').array().notNull().default([])`.
- [ ] **Step 2: Failing unit tests** in `travel.test.ts` (or a new `areas.test.ts`):
  - `prefixOf(' v6k 2a1 ')` → `'V6K'`; `prefixOf('98101')` → `null`; `prefixOf('')` → `null`.
  - `normalizePrefixes(['v6k', 'V6K ', 'v6j'])` → `['V6J', 'V6K']`; `normalizePrefixes(['V6'])` throws `ValidationError` with message `“V6” isn’t a postal prefix. Use the first three characters, like V6K.`
- [ ] **Step 3: Implement** both functions; run `npx vitest run tests/travel.test.ts` → PASS.
- [ ] **Step 4: Failing integration tests** (`describe.each(engines)`):
  - `fills an address’s area from its postal prefix`: West has `['V6K']`; add client location with `postalCode: 'v6k 2a1', areaId: null` → `areaId === west.id`; with `areaId: east.id` → stays East; with `postalCode: '98101'` → `null`.
  - `on update fills only when the postal code changed and no area is given`: location saved with no area and postal `V5L 1A1` (no match); add `V5L` to East; PATCH same postal, `areaId: null` → still `null`; PATCH postal `V5L 2B2` → East.
  - `a prefix belongs to one area`: West `['V6K']`; PATCH East `postalPrefixes: ['V6K']` → `VALIDATION_ERROR`, message contains `V6K is already in West`.
  - `a removed area’s prefixes no longer match`: delete West; new location `V6K 1A1` → `areaId: null`.
  - Import: `POST` a clients CSV via the portability import (as in `portability.integration.test.ts`) with postal `V6K 1A1` → saved location has West.
- [ ] **Step 5: Implement**: `AreaService.add(actor, name, postalPrefixes = [])` and `rename` → `update(actor, id, { name, postalPrefixes?, version })` (keep route path); uniqueness check inside `assertNameFree`'s lock (rename the helper `assertFree`). `lookup.areaForPostal` lists live areas and returns the one whose `postalPrefixes` include `prefixOf(postalCode)`. In `ClientService.addLocation`: `areaId = liveArea(...) ?? await this.areaForPostal(tenantId, input.postalCode)`; in `updateLocation` only when `patch.areaId === null && patch.postalCode !== current.postalCode`. Wire the dep in `operations.ts`.
- [ ] **Step 6: Run** `cd parocare-backend && npx vitest run tests/location-helpers.integration.test.ts tests/matching.integration.test.ts tests/portability.integration.test.ts tests/migrations.test.ts` → PASS.
- [ ] **Step 7: Commit** `feat(areas): postal prefixes fill an address’s area`.

### Task 2: Missing travel times (backend)

**Files:**
- Modify: `parocare-backend/src/shared/eligibility/travel.ts`
- Modify: `parocare-backend/src/modules/scheduling/application/scheduling-service.ts`, `.../scheduling/presentation/scheduling.routes.ts`
- Test: `parocare-backend/tests/travel.test.ts`, `parocare-backend/tests/location-helpers.integration.test.ts`

**Interfaces:**
- Consumes: `Leg`, `Travel` from `travel.ts`.
- Produces: `missingPairs(visits: readonly Leg[], travel: Travel): Array<{ firstAreaId: string; secondAreaId: string; uses: number }>` (smaller id first, sorted by `uses` desc then area names); `SchedulingService.missingTravel(actor): Promise<same>` authorized with `P.agency.settings.read`; route `GET /api/v1/agency/travel/missing` → `{ pairs: [...] }` with `firstAreaName`, `secondAreaName` added.

- [ ] **Step 1: Failing unit test** `missingPairs`: using the `travel` fixture in `travel.test.ts`, Asha West 9:00 → North 11:00 → West 13:00 and Ben West → East: result `[{ firstAreaId: 'a', secondAreaId: 'c', uses: 2 }]` (West–East has a time; `no-area` and same-area legs ignored; unassigned legs ignored).
- [ ] **Step 2: Implement** by walking the same per-caregiver-day ordering as `incomingTravel` (extract the grouping into a shared private helper rather than duplicating it). Run unit test → PASS.
- [ ] **Step 3: Failing integration test** `lists missing travel times that visits use`: areas West/East/North, West–East set; Asha has West then North visits on two days within 28 days, plus a cancelled North visit → `pairs` = one West–North row with `uses: 2`; a caregiver account gets `FORBIDDEN`; other agency sees `[]`.
- [ ] **Step 4: Implement** service method (visits `scheduled`, today..today+28, the existing `travel` lookup) and route; run test → PASS.
- [ ] **Step 5: Commit** `feat(areas): list missing travel times that visits use`.

### Task 3: Travel warnings on scheduled visits (backend)

**Files:**
- Modify: `parocare-backend/src/modules/scheduling/application/board.ts`, `.../scheduling-service.ts` (`VisitView`, `views`), `.../scheduling.routes.ts` (visit schema)
- Test: `parocare-backend/tests/location-helpers.integration.test.ts`

**Interfaces:**
- Produces: `Board.warnings(visit: Visit): Problem[]` — `scheduled` visits with a caregiver only; returns findings with codes `travelTight` and `travelUnknown` from `check()`; `VisitView.warnings: Problem[]` (empty for past dates, like `problems`). Route schema adds `warnings: z.array(z.object({ code: z.string(), message: z.string() }))`.

- [ ] **Step 1: Failing integration test** `shows tight and unknown travel as warnings, not problems`: West–East 30 min; Asha West 9:00–10:00 then East 10:05 assigned (warning acknowledged at assignment) → week view: East visit `warnings` has `travelTight`, `problems` is `[]`; `GET /coverage` queue does not list it. Change East start to 11:00 → `warnings: []`. North visit after it (no time) → `travelUnknown`. Past-dated visit → `warnings: []`.
- [ ] **Step 2: Implement**; run `npx vitest run tests/location-helpers.integration.test.ts tests/operations.integration.test.ts` → PASS.
- [ ] **Step 3: Commit** `feat(schedule): show travel warnings on assigned visits`.

### Task 4: Web — prefixes, missing times, no-area flag, schedule warnings

**Files:**
- Regenerate: `parocare-backend/openapi.json`, `parocare-web/packages/api/src/generated/schema.ts`
- Modify: `parocare-web/apps/web/src/features/agency/areas/areas-panel.tsx`, `.../areas/model.ts`
- Modify: `parocare-web/apps/web/src/features/clients/records/locations-tab.tsx`
- Modify: `parocare-web/apps/web/src/features/scheduling/week/model.ts`, `model.test.ts`, `week-page.tsx`, `visit-drawer.tsx`

**Interfaces:**
- Consumes: Task 1–3 API shapes.
- Produces: `hasWarnings(visit: Visit): boolean` in week `model.ts`; `rowsFor('problems', …)` includes visits with problems **or** warnings.

- [ ] **Step 1:** `cd parocare-backend && npm run openapi:export`; `cd ../parocare-web && npm run api:types`; review diff limited to the new fields/route.
- [ ] **Step 2: Failing model test** in `model.test.ts`: a visit with `problems: []`, `warnings: [{ code: 'travelTight', … }]` → `toneOf` stays `'assigned'`, `hasWarnings` true, `rowsFor('problems', [it])` has one row.
- [ ] **Step 3: Implement** model; schedule block shows a small “Check travel” marker (text, not colour alone) when `hasWarnings`; drawer lists warnings under `aria-label="Travel warnings"` with heading “Check travel”, separate from Problems.
- [ ] **Step 4: Areas panel**: area dialog gets a “Postal prefixes” field (comma-separated, hint “First three characters, like V6K, V6J”); table shows prefixes column. Above the travel table, a “Missing travel times” list from `GET /agency/travel/missing`: “West and North — used by 2 visits”, with the same minutes input as `TravelTimes` (reuse its `save`); hidden when empty.
- [ ] **Step 5: Locations tab**: area cell shows `StatusBadge tone="warning"` “No area” when `areaId` is null and the user can read settings.
- [ ] **Step 6: Run** `cd parocare-web && npm run typecheck && npm run lint && npm test` → PASS.
- [ ] **Step 7: Commit** `feat(web): postal prefixes, missing travel times and travel warnings`.

### Task 5: End-to-end, docs, full validation

**Files:**
- Modify: `parocare-web/e2e/matching.spec.ts`
- Modify: `documentation/HANDOVER.md`, `documentation/DECISIONS.md`, `documentation/PHASE_1_PLAN.md`

- [ ] **Step 1: Playwright test** `postal prefix fills the area of a new address`: Settings → Areas, add area “Kitsilano” with prefixes `V6K`; add a client address with postal `V6K 2A1` and no area → Locations row shows “Kitsilano”; Settings shows no missing-time list for a single area.
- [ ] **Step 2:** Docs: DECISIONS “Matching, travel and priority” gains the prefix and update rules and the warnings rule; HANDOVER gets a “Location helpers — 15 December 2026” section; fix stale “PR #6 is open” (merged as `e049c94`).
- [ ] **Step 3: Full validation**: backend `npm run typecheck && npm run lint && npm test`; web `npm run typecheck && npm run lint && npm test && npm run build`; `npx playwright test` → all pass.
- [ ] **Step 4: Commit** `test(e2e): postal prefix auto-fill; docs: location helpers`.
