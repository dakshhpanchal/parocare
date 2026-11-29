#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RASTERS = join(ROOT, 'rasters');
const ARTIFACTS = process.env.PAROCARE_ARTIFACTS_DIR || '';

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === 'scripts' || name === 'fig' || name === 'rasters' || name === 'node_modules') continue;
      walk(p, out);
    } else if (name.endsWith('.svg')) out.push(p);
  }
  return out;
}

mkdirSync(RASTERS, { recursive: true });
if (ARTIFACTS) mkdirSync(ARTIFACTS, { recursive: true });

const svgs = walk(ROOT);
const py = `
import sys
from pathlib import Path
try:
    import cairosvg
except ImportError:
    import subprocess
    subprocess.check_call([sys.executable, '-m', 'pip', 'install', '-q', 'cairosvg'])
    import cairosvg

root = Path(${JSON.stringify(ROOT)})
rasters = Path(${JSON.stringify(RASTERS)})
artifacts = Path(${JSON.stringify(ARTIFACTS)}) if ${JSON.stringify(ARTIFACTS)} else None
paths = ${JSON.stringify(svgs)}
for p in paths:
    src = Path(p)
    # flat name: module__filename.png
    rel = src.relative_to(root)
    flat = '__'.join(rel.with_suffix('.png').parts)
    targets = [rasters / flat] + ([artifacts / flat] if artifacts else [])
    for dest in targets:
        cairosvg.svg2png(url=str(src), write_to=str(dest), output_width=1440)
        print(dest)
`;

const r = spawnSync('python3', ['-c', py], { encoding: 'utf8' });
if (r.status !== 0) {
  console.error(r.stderr || r.stdout);
  process.exit(r.status || 1);
}
console.log(r.stdout.trim());
console.log(JSON.stringify({ svgCount: svgs.length }, null, 2));
