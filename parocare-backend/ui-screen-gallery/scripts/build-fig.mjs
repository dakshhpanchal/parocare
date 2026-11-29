#!/usr/bin/env node
/**
 * Build importable .fig from all Phase 1 screen PNGs under artifacts or local rasters/.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const RASTERS = join(ROOT, 'rasters');
const ARTIFACTS = '/opt/cursor/artifacts/phase1-screens';
const OUT_DIR = join(ROOT, 'fig');
const OUT_FILE = join(OUT_DIR, 'Parocare-Phase1-UI-screens.fig');

const require = createRequire(import.meta.url);
function load(mod) {
  try {
    return require(mod);
  } catch {
    return require(createRequire(join(__dirname, 'package.json')).resolve(mod));
  }
}

const { createEmptyFigDoc, encodeFigParts, assembleCanvasFig, createFigZip, hexToFigColor } = load('openfig-core');
const { compress } = load('@mongodb-js/zstd');
const sharp = load('sharp');

const FIRST = 0x21;
const LAST = 0x7d;
const BASE = LAST - FIRST + 1;
const MORE = '~';
function positionAt(index) {
  let out = '';
  let n = index;
  while (n >= BASE) {
    out += MORE;
    n -= BASE;
  }
  return out + String.fromCharCode(FIRST + n);
}
function solid(hex, opacity = 1) {
  return { type: 'SOLID', color: hexToFigColor(hex), opacity, visible: true, blendMode: 'NORMAL' };
}
function transform(x, y) {
  return { m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: y };
}
function sha1Hex(buf) {
  return createHash('sha1').update(buf).digest('hex');
}
function sha1Bytes(buf) {
  return createHash('sha1').update(buf).digest();
}

async function imageEntry(pngPath) {
  const full = readFileSync(pngPath);
  const meta = await sharp(full).metadata();
  const thumb = await sharp(full).resize({ width: 320, withoutEnlargement: true }).png().toBuffer();
  return {
    full,
    thumb,
    fullHash: sha1Hex(full),
    thumbHash: sha1Hex(thumb),
    width: meta.width,
    height: meta.height,
  };
}

function collectPngs() {
  const dirs = [RASTERS, ARTIFACTS];
  const found = new Map();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.png')) continue;
      // prefer first occurrence; ARTIFACTS second so local rasters win if both
      if (!found.has(name)) found.set(name, join(dir, name));
    }
  }
  // Prefer ARTIFACTS listing if rasters empty: re-scan artifacts into map if needed
  if (found.size === 0 && existsSync(ARTIFACTS)) {
    for (const name of readdirSync(ARTIFACTS)) {
      if (name.endsWith('.png')) found.set(name, join(ARTIFACTS, name));
    }
  }
  return [...found.entries()]
    .map(([name, path]) => ({ name, path }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const pngs = collectPngs();
  if (pngs.length === 0) throw new Error('No PNGs found. Run rasterize first.');

  const doc = createEmptyFigDoc();
  doc.meta = { file_name: 'Parocare Phase 1 — UI screens', version: 0 };
  const page = doc.message.nodeChanges.find((n) => n.type === 'CANVAS' && n.name === 'Page 1');
  page.name = 'Phase 1 screens';
  let nextLocal = Math.max(...doc.message.nodeChanges.map((n) => n.guid.localID)) + 1;
  const pageGuid = page.guid;
  let sibling = 0;
  const images = new Map();
  const guid = () => ({ sessionID: 1, localID: nextLocal++ });
  const push = (n) => doc.message.nodeChanges.push(n);

  // Cover
  const coverGuid = guid();
  push({
    guid: coverGuid,
    type: 'FRAME',
    phase: 'CREATED',
    name: '00 Cover — Phase 1 modules',
    parentIndex: { guid: pageGuid, position: positionAt(sibling++) },
    visible: true,
    opacity: 1,
    size: { x: 900, y: 520 },
    transform: transform(0, 0),
    fillPaints: [solid('#FFFFFF')],
    strokePaints: [solid('#E2E8F0')],
    strokeWeight: 1,
    strokeAlign: 'INSIDE',
    cornerRadius: 12,
    frameMaskDisabled: true,
  });
  const lines = [
    ['Parocare Phase 1 — UI screens', 24, 'Semi Bold', '#0F172A'],
    [`${pngs.length} screens across auth, ops, clients, caregivers, scheduling, coverage,`, 14, 'Regular', '#64748B'],
    ['verification, caregiver web, incidents, timesheets, billing, reporting, identity, admin.', 14, 'Regular', '#64748B'],
    ['Scheduling: click-to-edit + quick actions. Drag-and-drop deferred.', 14, 'Medium', '#0F172A'],
    ['Import: Figma → Create new → Import → this .fig file.', 14, 'Regular', '#64748B'],
    ['Source SVGs: design/phase1-screens/**. Rebuild: scripts/generate + rasterize + build-fig.', 13, 'Regular', '#64748B'],
  ];
  lines.forEach(([t, size, style, color], i) => {
    const post = style === 'Semi Bold' ? 'Inter-SemiBold' : style === 'Medium' ? 'Inter-Medium' : 'Inter-Regular';
    push({
      guid: guid(),
      type: 'TEXT',
      phase: 'CREATED',
      name: `Cover ${i}`,
      parentIndex: { guid: coverGuid, position: positionAt(i) },
      visible: true,
      opacity: 1,
      size: { x: 820, y: size + 10 },
      transform: transform(40, 40 + i * 48),
      textData: { characters: t },
      fontName: { family: 'Inter', style, postscript: post },
      fontSize: size,
      lineHeight: { value: 1.4, units: 'RAW' },
      letterSpacing: { value: 0, units: 'PERCENT' },
      textAutoResize: 'HEIGHT',
      textAlignHorizontal: 'LEFT',
      textAlignVertical: 'TOP',
      styleIdForText: { guid: { sessionID: 4294967295, localID: 4294967295 } },
      fillPaints: [solid(color)],
      strokeWeight: 0,
    });
  });

  let x = 980;
  let y = 0;
  let col = 0;
  for (const { name, path } of pngs) {
    const img = await imageEntry(path);
    images.set(img.fullHash, img.full);
    images.set(img.thumbHash, img.thumb);
    const frameGuid = guid();
    const label = name.replace(/\.png$/, '');
    push({
      guid: frameGuid,
      type: 'FRAME',
      phase: 'CREATED',
      name: label,
      parentIndex: { guid: pageGuid, position: positionAt(sibling++) },
      visible: true,
      opacity: 1,
      size: { x: 1440, y: 960 },
      transform: transform(x, y),
      fillPaints: [solid('#F8FAFC')],
      strokePaints: [solid('#E2E8F0')],
      strokeWeight: 1,
      strokeAlign: 'INSIDE',
      cornerRadius: 0,
      frameMaskDisabled: true,
    });
    push({
      guid: guid(),
      type: 'TEXT',
      phase: 'CREATED',
      name: 'Label',
      parentIndex: { guid: frameGuid, position: positionAt(0) },
      visible: true,
      opacity: 1,
      size: { x: 1400, y: 24 },
      transform: transform(16, 14),
      textData: { characters: label },
      fontName: { family: 'Inter', style: 'Medium', postscript: 'Inter-Medium' },
      fontSize: 13,
      lineHeight: { value: 1.4, units: 'RAW' },
      letterSpacing: { value: 0, units: 'PERCENT' },
      textAutoResize: 'HEIGHT',
      textAlignHorizontal: 'LEFT',
      textAlignVertical: 'TOP',
      styleIdForText: { guid: { sessionID: 4294967295, localID: 4294967295 } },
      fillPaints: [solid('#64748B')],
      strokeWeight: 0,
    });
    push({
      guid: guid(),
      type: 'ROUNDED_RECTANGLE',
      phase: 'CREATED',
      name: 'Raster',
      parentIndex: { guid: frameGuid, position: positionAt(1) },
      visible: true,
      opacity: 1,
      proportionsConstrained: true,
      size: { x: 1440, y: 920 },
      transform: transform(0, 40),
      cornerRadius: 0,
      strokeWeight: 0,
      fillPaints: [
        {
          type: 'IMAGE',
          opacity: 1,
          visible: true,
          blendMode: 'NORMAL',
          transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 },
          image: { hash: sha1Bytes(img.full), name: img.fullHash },
          imageThumbnail: { hash: sha1Bytes(img.thumb), name: img.thumbHash },
          imageScaleMode: 'FILL',
          scale: 1,
          originalImageWidth: img.width,
          originalImageHeight: img.height,
          thumbHash: new Uint8Array(0),
          altText: label,
        },
      ],
    });
    col += 1;
    x += 1520;
    if (col % 4 === 0) {
      x = 980;
      y += 1040;
    }
  }

  const parts = encodeFigParts(doc);
  const messageCompressed = await compress(Buffer.from(parts.messageRaw), 3);
  const canvasFig = assembleCanvasFig({
    prelude: parts.prelude,
    version: parts.version,
    schemaCompressed: parts.schemaCompressed,
    messageCompressed: new Uint8Array(messageCompressed),
    passThrough: parts.passThrough,
  });
  const fileThumb = await sharp(pngs[0].path).resize({ width: 512, withoutEnlargement: true }).png().toBuffer();
  const figZip = createFigZip({
    canvasFig,
    meta: doc.meta,
    thumbnail: new Uint8Array(fileThumb),
    images,
  });
  writeFileSync(OUT_FILE, figZip);
  console.log(JSON.stringify({ out: OUT_FILE, bytes: figZip.length, screens: pngs.length, nodes: doc.message.nodeChanges.length }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
