# Location helpers: postal prefixes, missing travel, schedule travel warnings

Approved 15 Dec 2026. Small change; short design.

## Why
Areas and drive times (A2) only help when every address has an area and every pair that
visits actually use has a time. Today both depend on the office remembering, and travel
problems found at assignment time vanish from the schedule afterwards.

## Goals
1. **Postal prefixes.** Each area holds the agency's own 3-character postal prefixes
   (FSA, e.g. `V6K`). A prefix belongs to at most one area. Saving or importing an address
   with no area fills it from the prefix; an area chosen by hand always wins. The client's
   Locations tab flags addresses with no area.
2. **Missing travel times.** Settings → Areas lists area pairs with no time that same-day
   visits in the next 4 weeks use, most used first, with a count, editable in place.
3. **Schedule travel warnings.** Assigned upcoming visits show `travelTight` and
   `travelUnknown` as warnings (not problems) in week/day views, the drawer and the
   Problems filter. Never blocking.

## Non-goals / anti-goals
No built-in BC postal table, no geocoding or outside API, no GPS, no blocking, no scores,
no automatic rescheduling. Existing addresses are not rewritten silently.

## Approaches
- Agency-entered prefixes per area (chosen): matches agency-named areas; no data to maintain.
- Built-in BC FSA→neighbourhood table: names wouldn't match the agency's areas.
- Geocoding addresses: outside service, privacy review, out of scope.

## Builder's calls
Migration `0013`; prefix normalization (upper-case, no spaces, `^[A-Z]\d[A-Z]$`); API shape;
copy; whether the drawer separates warnings from problems.
