# Scheduling flow — SVG mockups (Phase 1)

Local, Figma-independent screens for the **click-to-edit** weekly schedule flow.

## Open locally

```bash
# from repo root
cd design/scheduling-flow
python3 -m http.server 4173 --bind 127.0.0.1
# then open http://127.0.0.1:4173/
```

Or open any `.svg` file directly in a browser.

## Files

| File | Screen |
| --- | --- |
| `01-weekly-schedule.svg` | Coordinator weekly grid |
| `02-visit-drawer-quick-actions.svg` | Selected visit + drawer + quick actions |
| `03-edit-visit-dialog.svg` | Create / edit visit modal |
| `04-constraint-conflict.svg` | Hard block / warning / override |
| `05-publish-week.svg` | Publish confirmation |

## Import into Figma later

1. Open the Parocare scheduling Figma file (or a new Design file).
2. Drag an SVG onto the canvas, or use **Place image** / copy-paste.
3. Prefer rebuilding with components when polishing; these SVGs are the interaction source of truth until then.

## Rules encoded in the screens

- No drag-and-drop.
- Click visit → drawer; menu for quick actions.
- Series scope: this occurrence / this and future / entire series.
- Completed visits are never rewritten.
- Publish does not treat open shifts as covered.
