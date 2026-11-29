#!/usr/bin/env node
/**
 * Build a local .fig archive that Figma can import (File → Import / drag into browser).
 * Uses openfig-core (unofficial). Visual screens are PNG-backed frames so import is reliable.
 *
 * Usage (from repo root or this folder):
 *   node design/scheduling-flow/scripts/build-fig.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const ARTIFACTS = process.env.PAROCARE_ARTIFACTS_DIR || join(ROOT, 'rasters');
const OUT_DIR = join(ROOT, 'fig');
const OUT_FILE = join(OUT_DIR, 'Parocare-Phase1-Scheduling-flow.fig');

// Resolve deps from a local install under scripts/node_modules or /tmp/fig-build
const require = createRequire(import.meta.url);
function load(mod) {
  try {
    return require(mod);
  } catch {
    return require(createRequire('/tmp/fig-build/package.json').resolve(mod));
  }
}

const {
  createEmptyFigDoc,
  encodeFigParts,
  assembleCanvasFig,
  createFigZip,
  hexToFigColor,
  cssColorToFigColor,
} = load('openfig-core');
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
  return {
    type: 'SOLID',
    color: hexToFigColor(hex),
    opacity,
    visible: true,
    blendMode: 'NORMAL',
  };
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
  const thumb = await sharp(full)
    .resize({ width: 320, withoutEnlargement: true })
    .png()
    .toBuffer();
  const fullHash = sha1Hex(full);
  const thumbHash = sha1Hex(thumb);
  return {
    full,
    thumb,
    fullHash,
    thumbHash,
    width: meta.width,
    height: meta.height,
  };
}

const SCREENS = [
  {
    name: '01 Weekly schedule — click to edit',
    file: '01-weekly-schedule.png',
    note: 'Phase 1: click visit to edit. No drag-and-drop.',
  },
  {
    name: '02 Visit selected — drawer + quick actions',
    file: '02-visit-drawer-quick-actions.png',
    note: 'Drawer + quick actions menu on selected visit.',
  },
  {
    name: '03 Create / edit visit',
    file: '03-edit-visit-dialog.png',
    note: 'Modal: client, location, times, assignment, series scope.',
  },
  {
    name: '04 Constraint conflict — override',
    file: '04-constraint-conflict.png',
    note: 'Hard block vs warning; override reason when permitted.',
  },
  {
    name: '05 Publish week',
    file: '05-publish-week.png',
    note: 'Change summary; open shifts stay uncovered after publish.',
  },
];

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });

  const doc = createEmptyFigDoc();
  doc.meta = {
    file_name: 'Parocare Phase 1 — Scheduling flow',
    version: 0,
    client_meta: {
      background_color: hexToFigColor('#F8FAFC'),
    },
  };

  const page = doc.message.nodeChanges.find((n) => n.type === 'CANVAS' && n.name === 'Page 1');
  if (!page) throw new Error('Page 1 canvas missing from empty fig doc');
  page.name = '01 — Scheduling flow';

  let nextLocal = Math.max(...doc.message.nodeChanges.map((n) => n.guid.localID)) + 1;
  const pageGuid = page.guid;
  let sibling = 0;

  const images = new Map();

  function guid() {
    const g = { sessionID: 1, localID: nextLocal++ };
    return g;
  }

  function push(node) {
    doc.message.nodeChanges.push(node);
    return node;
  }

  // Cover / instructions frame
  const coverGuid = guid();
  push({
    guid: coverGuid,
    type: 'FRAME',
    phase: 'CREATED',
    name: '00 Handoff — how to use',
    parentIndex: { guid: pageGuid, position: positionAt(sibling++) },
    visible: true,
    opacity: 1,
    size: { x: 720, y: 420 },
    transform: transform(0, 0),
    fillPaints: [solid('#FFFFFF')],
    strokePaints: [solid('#E2E8F0')],
    strokeWeight: 1,
    strokeAlign: 'INSIDE',
    cornerRadius: 12,
    frameMaskDisabled: true,
  });

  const coverLines = [
    { text: 'Parocare Phase 1 — Scheduling flow', size: 24, style: 'Semi Bold', y: 32, color: '#0F172A' },
    { text: 'Import: Figma file browser → Import → this .fig file (or drag onto drafts).', size: 14, style: 'Regular', y: 80, color: '#64748B' },
    { text: 'Interaction rule: click-to-edit + quick actions. Drag-and-drop is deferred.', size: 14, style: 'Regular', y: 112, color: '#0F172A' },
    { text: 'Screens 01–05 are PNG-backed frames (from design/scheduling-flow SVGs).', size: 14, style: 'Regular', y: 144, color: '#64748B' },
    { text: 'Editable SVG sources ship beside this file for rebuilds.', size: 14, style: 'Regular', y: 176, color: '#64748B' },
    { text: 'Tokens: primary #2563EB · bg #F8FAFC · surface #FFFFFF · text #0F172A · Inter', size: 13, style: 'Regular', y: 220, color: '#64748B' },
    { text: 'Permissions: scheduling.visits.* · assignments.assign · publication.publish', size: 13, style: 'Regular', y: 252, color: '#64748B' },
  ];

  for (let i = 0; i < coverLines.length; i++) {
    const line = coverLines[i];
    const post =
      line.style === 'Semi Bold'
        ? 'Inter-SemiBold'
        : line.style === 'Medium'
          ? 'Inter-Medium'
          : 'Inter-Regular';
    push({
      guid: guid(),
      type: 'TEXT',
      phase: 'CREATED',
      name: `Cover / ${i}`,
      parentIndex: { guid: coverGuid, position: positionAt(i) },
      visible: true,
      opacity: 1,
      size: { x: 656, y: line.size + 8 },
      transform: transform(32, line.y),
      textData: { characters: line.text },
      fontName: { family: 'Inter', style: line.style, postscript: post },
      fontSize: line.size,
      lineHeight: { value: 1.4, units: 'RAW' },
      letterSpacing: { value: 0, units: 'PERCENT' },
      textAutoResize: 'HEIGHT',
      textAlignHorizontal: 'LEFT',
      textAlignVertical: 'TOP',
      styleIdForText: { guid: { sessionID: 4294967295, localID: 4294967295 } },
      fillPaints: [solid(line.color)],
      strokeWeight: 0,
    });
  }

  // Screen frames with PNG fills
  let x = 800;
  for (const screen of SCREENS) {
    const pngPath = existsSync(join(ARTIFACTS, screen.file))
      ? join(ARTIFACTS, screen.file)
      : join(ROOT, screen.file.replace('.png', '.svg')); // fallback unused if png missing
    if (!existsSync(join(ARTIFACTS, screen.file))) {
      throw new Error(`Missing PNG: ${join(ARTIFACTS, screen.file)}. Generate from SVGs first.`);
    }
    const img = await imageEntry(join(ARTIFACTS, screen.file));
    images.set(img.fullHash, img.full);
    images.set(img.thumbHash, img.thumb);

    const frameGuid = guid();
    push({
      guid: frameGuid,
      type: 'FRAME',
      phase: 'CREATED',
      name: screen.name,
      parentIndex: { guid: pageGuid, position: positionAt(sibling++) },
      visible: true,
      opacity: 1,
      size: { x: 1440, y: 980 },
      transform: transform(x, 0),
      fillPaints: [solid('#F8FAFC')],
      strokePaints: [solid('#E2E8F0')],
      strokeWeight: 1,
      strokeAlign: 'INSIDE',
      cornerRadius: 0,
      frameMaskDisabled: true,
    });

    // Caption
    push({
      guid: guid(),
      type: 'TEXT',
      phase: 'CREATED',
      name: 'Caption',
      parentIndex: { guid: frameGuid, position: positionAt(0) },
      visible: true,
      opacity: 1,
      size: { x: 1400, y: 28 },
      transform: transform(20, 16),
      textData: { characters: screen.note },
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

    // Screen image
    push({
      guid: guid(),
      type: 'ROUNDED_RECTANGLE',
      phase: 'CREATED',
      name: 'Screen raster',
      parentIndex: { guid: frameGuid, position: positionAt(1) },
      visible: true,
      opacity: 1,
      proportionsConstrained: true,
      size: { x: 1440, y: 920 },
      transform: transform(0, 52),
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
          altText: screen.name,
        },
      ],
    });

    x += 1520;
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

  // Tiny thumbnail for the file browser (first screen scaled)
  const fileThumb = await sharp(join(ARTIFACTS, SCREENS[0].file))
    .resize({ width: 512, withoutEnlargement: true })
    .png()
    .toBuffer();

  const figZip = createFigZip({
    canvasFig,
    meta: doc.meta,
    thumbnail: new Uint8Array(fileThumb),
    images,
  });

  writeFileSync(OUT_FILE, figZip);
  console.log(
    JSON.stringify(
      {
        out: OUT_FILE,
        bytes: figZip.length,
        screens: SCREENS.length,
        images: images.size,
        nodes: doc.message.nodeChanges.length,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
