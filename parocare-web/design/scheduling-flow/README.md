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

## Import into Figma (recommended)

A local `.fig` is generated for drag-and-drop import:

```bash
# regenerate after SVG/PNG changes
node design/scheduling-flow/scripts/build-fig.mjs
```

Output: `design/scheduling-flow/fig/Parocare-Phase1-Scheduling-flow.fig`

1. In Figma: **Create new → Import → Import from computer** (or drag the `.fig` into the file browser / drafts).
2. You get one Design file with a cover frame plus screens 01–05 (PNG-backed frames + captions).
3. Keep the `.svg` files as the editable vector source; rebuild components in Figma from them when polishing.

Note: `.fig` is Figma’s proprietary format. This build uses the unofficial `openfig-core` encoder. Always open the file once in Figma to confirm import. If import fails after a Figma format change, use the SVGs instead.

## Import SVGs only

1. Open any Design file.
2. Drag an SVG onto the canvas, or use **Place image**.
3. Prefer rebuilding with components when polishing; SVGs remain the interaction source of truth.

## Rules encoded in the screens

- No drag-and-drop.
- Click visit → drawer; menu for quick actions.
- Series scope: this occurrence / this and future / entire series.
- Completed visits are never rewritten.
- Publish does not treat open shifts as covered.
