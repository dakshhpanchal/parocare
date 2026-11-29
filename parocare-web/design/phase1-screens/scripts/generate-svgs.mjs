#!/usr/bin/env node
/**
 * Generate Phase 1 SVG screens for every module (PRD / user-journey map).
 * Tokens follow DESIGN_SYSTEM.md.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const C = {
  primary: '#2563EB',
  primaryFg: '#FFFFFF',
  bg: '#F8FAFC',
  surface: '#FFFFFF',
  muted: '#F1F5F9',
  text: '#0F172A',
  textSec: '#64748B',
  border: '#E2E8F0',
  success: '#16A34A',
  warning: '#D97706',
  error: '#DC2626',
  info: '#0284C7',
};

const esc = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

function text(x, y, content, { size = 14, weight = 400, fill = C.text, anchor = 'start' } = {}) {
  return `<text x="${x}" y="${y}" font-family="Inter, ui-sans-serif, system-ui, sans-serif" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(content)}</text>`;
}

function rect(x, y, w, h, { fill = C.surface, stroke = null, rx = 0, opacity = 1 } = {}) {
  const s = stroke ? ` stroke="${stroke}"` : '';
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}"${s} opacity="${opacity}"/>`;
}

function button(x, y, w, label, variant = 'primary') {
  const fill = variant === 'primary' ? C.primary : variant === 'danger' ? C.error : variant === 'subtle' ? C.muted : C.surface;
  const stroke = variant === 'outline' || variant === 'neutral' ? C.border : null;
  const fg = variant === 'primary' || variant === 'danger' ? C.primaryFg : C.text;
  return `${rect(x, y, w, 36, { fill, stroke, rx: 8 })}${text(x + w / 2, y + 23, label, { size: 13, weight: 500, fill: fg, anchor: 'middle' })}`;
}

function badge(x, y, label, tone = 'muted') {
  const map = {
    muted: { bg: C.muted, fg: C.textSec },
    success: { bg: C.success, fg: C.primaryFg },
    warning: { bg: C.warning, fg: C.primaryFg },
    error: { bg: C.error, fg: C.primaryFg },
    info: { bg: C.info, fg: C.primaryFg },
    primary: { bg: C.primary, fg: C.primaryFg },
  };
  const t = map[tone] || map.muted;
  const w = Math.max(56, label.length * 7 + 16);
  return `${rect(x, y, w, 24, { fill: t.bg, rx: 6 })}${text(x + 8, y + 16, label, { size: 12, weight: 500, fill: t.fg })}`;
}

function annotation(msg) {
  return `${rect(0, 0, 1440, 40, { fill: C.muted })}${text(24, 25, msg, { size: 12, weight: 500 })}`;
}

function sidebar(active) {
  const items = ['Dashboard', 'Schedule', 'Coverage', 'Clients', 'Caregivers', 'Timesheets', 'Billing', 'Incidents', 'Staff', 'Settings'];
  let y = 140;
  let out = `${rect(0, 40, 248, 880, { fill: C.surface, stroke: C.border })}${text(24, 76, 'Parocare', { size: 18, weight: 600 })}${text(24, 96, 'Pacific Home Care', { size: 12, fill: C.textSec })}`;
  for (const name of items) {
    const on = name === active;
    if (on) out += rect(16, y - 24, 216, 40, { fill: C.muted, rx: 8 });
    out += text(36, y, name, { size: 14, weight: on ? 500 : 400, fill: on ? C.primary : C.text });
    y += 40;
  }
  return out;
}

function pageHeader(title, subtitle, actions = '') {
  return `${text(276, 88, title, { size: 24, weight: 600 })}${text(276, 112, subtitle, { size: 14, fill: C.textSec })}${actions}`;
}

function table(x, y, cols, rows) {
  const colW = cols.map((c) => c.w);
  const total = colW.reduce((a, b) => a + b, 0);
  let out = rect(x, y, total, 48 + rows.length * 52, { fill: C.surface, stroke: C.border, rx: 12 });
  let cx = x;
  cols.forEach((c) => {
    out += text(cx + 16, y + 30, c.label, { size: 12, weight: 600, fill: C.textSec });
    cx += c.w;
  });
  out += `<line x1="${x}" y1="${y + 48}" x2="${x + total}" y2="${y + 48}" stroke="${C.border}"/>`;
  rows.forEach((row, i) => {
    const ry = y + 48 + i * 52;
    let rx = x;
    row.forEach((cell, j) => {
      if (typeof cell === 'object' && cell.badge) {
        out += badge(rx + 16, ry + 14, cell.badge, cell.tone || 'muted');
      } else {
        out += text(rx + 16, ry + 32, String(cell), { size: 13, fill: j === 0 ? C.text : C.textSec, weight: j === 0 ? 500 : 400 });
      }
      rx += colW[j];
    });
    if (i < rows.length - 1) out += `<line x1="${x}" y1="${ry + 52}" x2="${x + total}" y2="${ry + 52}" stroke="${C.border}"/>`;
  });
  return out;
}

function field(x, y, w, label, value) {
  return `${text(x, y, label, { size: 13, weight: 500 })}${rect(x, y + 8, w, 40, { fill: C.surface, stroke: C.border, rx: 8 })}${text(x + 14, y + 34, value, { size: 14 })}`;
}

function wrap(title, desc, body) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="920" viewBox="0 0 1440 920" role="img" aria-labelledby="title desc">
  <title id="title">${esc(title)}</title>
  <desc id="desc">${esc(desc)}</desc>
  ${rect(0, 0, 1440, 920, { fill: C.bg })}
  ${body}
</svg>
`;
}

function shellScreen({ moduleFolder, file, title, desc, note, activeNav, headerTitle, headerSub, headerActions, content }) {
  const body = `${annotation(note)}
${sidebar(activeNav)}
${pageHeader(headerTitle, headerSub, headerActions)}
${content}`;
  return { path: join(ROOT, moduleFolder, file), svg: wrap(title, desc, body) };
}

function modalScreen({ moduleFolder, file, title, desc, note, dialogTitle, dialogSub, content, footer }) {
  const body = `${rect(0, 0, 1440, 920, { fill: '#0F172A', opacity: 0.45 })}
  ${annotation(note)}
  ${rect(440, 80, 560, 760, { fill: C.surface, rx: 12 })}
  ${text(464, 124, dialogTitle, { size: 20, weight: 600 })}
  ${text(464, 148, dialogSub, { size: 13, fill: C.textSec })}
  ${content}
  ${footer || ''}`;
  return { path: join(ROOT, moduleFolder, file), svg: wrap(title, desc, body) };
}

const screens = [];

// ——— Auth ———
screens.push({
  path: join(ROOT, 'auth/01-login.svg'),
  svg: wrap('Login', 'Agency staff sign in', `
  ${rect(0, 0, 1440, 920, { fill: C.bg })}
  ${rect(470, 180, 500, 520, { fill: C.surface, stroke: C.border, rx: 12 })}
  ${text(720, 240, 'Parocare', { size: 28, weight: 600, anchor: 'middle' })}
  ${text(720, 272, 'Sign in to your agency workspace', { size: 14, fill: C.textSec, anchor: 'middle' })}
  ${field(510, 320, 420, 'Email', 'owner@pacifichomecare.ca')}
  ${field(510, 420, 420, 'Password', '••••••••••••')}
  ${button(510, 520, 420, 'Sign in', 'primary')}
  ${text(720, 590, 'Forgot password? · Accept invite', { size: 13, fill: C.primary, anchor: 'middle' })}
  ${text(720, 640, 'Session keys: parocare.web.session', { size: 12, fill: C.textSec, anchor: 'middle' })}
`),
});

screens.push({
  path: join(ROOT, 'auth/02-accept-invite.svg'),
  svg: wrap('Accept invite', 'Activate invited account', `
  ${rect(0, 0, 1440, 920, { fill: C.bg })}
  ${rect(470, 160, 500, 560, { fill: C.surface, stroke: C.border, rx: 12 })}
  ${text(720, 220, 'Accept invitation', { size: 24, weight: 600, anchor: 'middle' })}
  ${text(720, 252, 'Pacific Home Care · Scheduler role', { size: 14, fill: C.textSec, anchor: 'middle' })}
  ${field(510, 300, 420, 'Full name', 'Jordan Lee')}
  ${field(510, 400, 420, 'Password', 'Create a password')}
  ${field(510, 500, 420, 'Confirm password', 'Repeat password')}
  ${button(510, 600, 420, 'Activate account', 'primary')}
`),
});

screens.push(
  shellScreen({
    moduleFolder: 'auth',
    file: '03-notifications-inbox.svg',
    title: 'Notifications inbox',
    desc: 'In-app notifications for schedule and offers',
    note: 'notifications.inbox.read · Email + website only (SMS deferred)',
    activeNav: 'Dashboard',
    headerTitle: 'Notifications',
    headerSub: 'Offers, schedule changes, and operational exceptions',
    headerActions: button(1260, 68, 140, 'Mark all read', 'subtle'),
    content: `
      ${rect(276, 140, 1132, 700, { fill: C.surface, stroke: C.border, rx: 12 })}
      ${[
        ['Offer accepted', 'Priya Shah accepted Sat 15 Nov 13:00–15:00', '2m ago', 'info'],
        ['Schedule published', 'Week of 10 Nov published to 12 caregivers', '1h ago', 'success'],
        ['Uncovered visit', 'Wed 12 Nov open shift still uncovered', '3h ago', 'warning'],
        ['Missing clock-out', 'Asha Patel · Mon 10 Nov 09:00 visit', 'Yesterday', 'error'],
        ['Time-off request', 'Noah Kim requested Fri 14 Nov', 'Yesterday', 'muted'],
      ]
        .map(
          ([t, d, when, tone], i) => {
            const y = i * 112;
            return `
        ${rect(300, 168 + y, 1084, 96, { fill: C.muted, rx: 8 })}
        ${badge(320, 184 + y, tone === 'info' ? 'Offer' : tone === 'success' ? 'Schedule' : tone === 'warning' ? 'Coverage' : tone === 'error' ? 'Verification' : 'Caregiver', tone)}
        ${text(1360, 200 + y, when, { size: 12, fill: C.textSec, anchor: 'end' })}
        ${text(320, 232 + y, t, { size: 15, weight: 600 })}
        ${text(320, 254 + y, d, { size: 13, fill: C.textSec })}
      `;
          },
        )
        .join('')}
    `,
  }),
);

// ——— Dashboard ———
screens.push(
  shellScreen({
    moduleFolder: 'dashboard',
    file: '01-ops-home.svg',
    title: 'Operations dashboard',
    desc: 'Owner/scheduler action lists',
    note: 'reporting.dashboard.read · Action lists for uncovered, offers, clocks, exceptions, incidents',
    activeNav: 'Dashboard',
    headerTitle: 'Operations home',
    headerSub: 'What needs attention today across scheduling, coverage, and verification',
    headerActions: button(1260, 68, 140, 'Export report', 'neutral'),
    content: `
      ${[
        ['Uncovered visits', '3', 'warning'],
        ['Pending offers', '5', 'info'],
        ['Missing clocks', '2', 'error'],
        ['Open incidents', '1', 'muted'],
      ]
        .map(
          ([label, n, tone], i) => `
        ${rect(276 + i * 286, 140, 270, 110, { fill: C.surface, stroke: C.border, rx: 12 })}
        ${text(296 + i * 286, 180, label, { size: 13, fill: C.textSec })}
        ${text(296 + i * 286, 220, n, { size: 32, weight: 600, fill: tone === 'warning' ? C.warning : tone === 'error' ? C.error : tone === 'info' ? C.info : C.text })}
      `,
        )
        .join('')}
      ${text(276, 300, 'Action queue', { size: 18, weight: 600 })}
      ${table(
        276,
        320,
        [
          { label: 'Priority', w: 140 },
          { label: 'Item', w: 520 },
          { label: 'Module', w: 200 },
          { label: 'Owner', w: 272 },
        ],
        [
          [{ badge: 'High', tone: 'error' }, 'Open shift Wed 12 · 09:00 Margaret Chen', 'Coverage', 'Jordan Lee'],
          [{ badge: 'High', tone: 'warning' }, 'Offer expired — no acceptance', 'Coverage', 'Jordan Lee'],
          [{ badge: 'Med', tone: 'info' }, 'Missing clock-out Mon 10', 'Verification', 'Asha Patel'],
          [{ badge: 'Med', tone: 'muted' }, 'Credential expires in 7 days', 'Caregivers', 'Admin'],
          [{ badge: 'Low', tone: 'success' }, 'Timesheet period ready to approve', 'Timesheets', 'Owner'],
        ],
      )}
    `,
  }),
);

// ——— Clients ———
screens.push(
  shellScreen({
    moduleFolder: 'clients',
    file: '01-client-list.svg',
    title: 'Client list',
    desc: 'Searchable client directory with status filters',
    note: 'clients.records.read · Status: Inquiry, Active, On Hold, Hospitalized, Discharged',
    activeNav: 'Clients',
    headerTitle: 'Clients',
    headerSub: 'Manage client records, contacts, requirements, and locations',
    headerActions: button(1268, 68, 132, 'New client', 'primary'),
    content: `
      ${rect(276, 136, 320, 40, { fill: C.surface, stroke: C.border, rx: 8 })}${text(292, 162, 'Search clients…', { size: 13, fill: C.textSec })}
      ${['All', 'Active', 'On Hold', 'Hospitalized', 'Inquiry'].map((t, i) => `${rect(620 + i * 100, 136, 92, 40, { fill: i === 1 ? C.primary : C.muted, rx: 8 })}${text(666 + i * 100, 162, t, { size: 13, weight: 500, fill: i === 1 ? C.primaryFg : C.text, anchor: 'middle' })}`).join('')}
      ${table(
        276,
        200,
        [
          { label: 'Client', w: 280 },
          { label: 'Status', w: 160 },
          { label: 'Primary contact', w: 280 },
          { label: 'Next visit', w: 200 },
          { label: 'Locations', w: 212 },
        ],
        [
          ['Margaret Chen', { badge: 'Active', tone: 'success' }, 'David Chen (son)', 'Mon 10 · 09:00', '2'],
          ['James Wong', { badge: 'Active', tone: 'success' }, 'Lisa Wong', 'Thu 13 · 09:00', '1'],
          ['Helen Brooks', { badge: 'Hospitalized', tone: 'warning' }, 'Care home desk', '— flagged', '1'],
          ['Elena Rossi', { badge: 'On Hold', tone: 'muted' }, 'Marco Rossi', '—', '1'],
          ['New inquiry', { badge: 'Inquiry', tone: 'info' }, '—', '—', '0'],
        ],
      )}
    `,
  }),
);

screens.push(
  shellScreen({
    moduleFolder: 'clients',
    file: '02-client-detail.svg',
    title: 'Client detail',
    desc: 'Client profile tabs: contacts, requirements, locations, history',
    note: 'clients.records.update · contacts · requirements · locations',
    activeNav: 'Clients',
    headerTitle: 'Margaret Chen',
    headerSub: 'Active · Personal care · 2 locations',
    headerActions: `${badge(1120, 72, 'Active', 'success')}${button(1220, 68, 180, 'Change status', 'neutral')}`,
    content: `
      ${['Profile', 'Contacts', 'Requirements', 'Locations', 'Visit history'].map((t, i) => `${rect(276 + i * 140, 140, 128, 36, { fill: i === 0 ? C.primary : C.muted, rx: 8 })}${text(340 + i * 140, 163, t, { size: 13, weight: 500, fill: i === 0 ? C.primaryFg : C.text, anchor: 'middle' })}`).join('')}
      ${rect(276, 200, 720, 560, { fill: C.surface, stroke: C.border, rx: 12 })}
      ${field(300, 240, 320, 'Preferred name', 'Margaret Chen')}
      ${field(650, 240, 320, 'Date of birth', '12 Mar 1942')}
      ${field(300, 340, 670, 'Service notes', 'Prefers morning visits · No pets')}
      ${field(300, 440, 670, 'Exclusions', 'Do not assign Caregiver X')}
      ${rect(1020, 200, 388, 560, { fill: C.surface, stroke: C.border, rx: 12 })}
      ${text(1044, 240, 'Care requirements', { size: 16, weight: 600 })}
      ${text(1044, 280, 'Service: Personal care', { size: 13, fill: C.textSec })}
      ${text(1044, 308, 'Frequency: Mon/Wed/Fri', { size: 13, fill: C.textSec })}
      ${text(1044, 336, 'Credential: First Aid', { size: 13, fill: C.textSec })}
      ${text(1044, 380, 'Impact rule', { size: 14, weight: 600 })}
      ${text(1044, 408, 'Status changes must preview', { size: 13, fill: C.textSec })}
      ${text(1044, 428, 'impacted future visits without', { size: 13, fill: C.textSec })}
      ${text(1044, 448, 'erasing history (scenario E).', { size: 13, fill: C.textSec })}
    `,
  }),
);

screens.push(
  modalScreen({
    moduleFolder: 'clients',
    file: '03-status-change.svg',
    title: 'Client status change',
    desc: 'Preview impacted future visits before status change',
    note: 'clients.records.changeStatus · Do not erase past visits',
    dialogTitle: 'Change client status',
    dialogSub: 'Margaret Chen · Active → Hospitalized',
    content: `
      ${field(464, 180, 512, 'New status', 'Hospitalized')}
      ${field(464, 280, 512, 'Reason', 'Admitted to VGH · expected 5 days')}
      ${rect(464, 380, 512, 220, { fill: C.muted, rx: 8 })}
      ${text(480, 412, 'Impacted future visits (4)', { size: 13, weight: 600 })}
      ${text(480, 444, '• Mon 10 Nov 09:00 — flag for handling', { size: 13 })}
      ${text(480, 472, '• Wed 12 Nov 09:00 — flag for handling', { size: 13 })}
      ${text(480, 500, '• Fri 14 Nov 09:00 — flag for handling', { size: 13 })}
      ${text(480, 528, 'Past visits remain historical.', { size: 13, fill: C.textSec })}
      ${text(480, 560, 'No silent cancel without authorization.', { size: 13, fill: C.textSec })}
    `,
    footer: `${button(700, 760, 100, 'Cancel', 'subtle')}${button(820, 760, 156, 'Confirm status', 'primary')}`,
  }),
);

// ——— Caregivers ———
screens.push(
  shellScreen({
    moduleFolder: 'caregivers',
    file: '01-caregiver-list.svg',
    title: 'Caregiver list',
    desc: 'Employees and contractors directory',
    note: 'caregivers.profiles.read · Keep employee vs contractor engagement paths separate',
    activeNav: 'Caregivers',
    headerTitle: 'Caregivers',
    headerSub: 'Profiles, credentials, availability, and engagement path',
    headerActions: button(1240, 68, 160, 'New caregiver', 'primary'),
    content: table(
      276,
      140,
      [
        { label: 'Caregiver', w: 260 },
        { label: 'Engagement', w: 160 },
        { label: 'Status', w: 140 },
        { label: 'Credentials', w: 220 },
        { label: 'Preferred hrs', w: 180 },
        { label: 'This week', w: 172 },
      ],
      [
        ['Asha Patel', 'Employee', { badge: 'Active', tone: 'success' }, 'First Aid OK', '37.5', '34 scheduled'],
        ['Priya Shah', 'Contractor', { badge: 'Active', tone: 'success' }, 'First Aid OK', '20', '16 scheduled'],
        ['Noah Kim', 'Employee', { badge: 'Active', tone: 'success' }, 'Expires 7d', '37.5', '28 scheduled'],
        ['Caregiver X', 'Employee', { badge: 'Inactive', tone: 'muted' }, '—', '—', '—'],
      ],
    ),
  }),
);

screens.push(
  shellScreen({
    moduleFolder: 'caregivers',
    file: '02-caregiver-detail.svg',
    title: 'Caregiver detail',
    desc: 'Profile tabs including credentials and availability',
    note: 'caregivers.profiles.update · credentials · availability · engagements',
    activeNav: 'Caregivers',
    headerTitle: 'Asha Patel',
    headerSub: 'Employee · Active · Preferred target 37.5h/week',
    headerActions: button(1260, 68, 140, 'Edit profile', 'neutral'),
    content: `
      ${['Profile', 'Engagement', 'Credentials', 'Availability', 'Time off'].map((t, i) => `${rect(276 + i * 140, 140, 128, 36, { fill: i === 2 ? C.primary : C.muted, rx: 8 })}${text(340 + i * 140, 163, t, { size: 13, weight: 500, fill: i === 2 ? C.primaryFg : C.text, anchor: 'middle' })}`).join('')}
      ${table(
        276,
        200,
        [
          { label: 'Credential', w: 360 },
          { label: 'Status', w: 180 },
          { label: 'Expires', w: 220 },
          { label: 'Action', w: 372 },
        ],
        [
          ['First Aid', { badge: 'Valid', tone: 'success' }, '02 Nov 2027', 'View'],
          ['Criminal record check', { badge: 'Valid', tone: 'success' }, '18 Jan 2027', 'View'],
          ['CPR', { badge: 'Expiring', tone: 'warning' }, '28 Nov 2026', 'Renew'],
        ],
      )}
      ${rect(276, 480, 1132, 160, { fill: C.muted, rx: 12 })}
      ${text(300, 520, 'Scheduling rule', { size: 14, weight: 600 })}
      ${text(300, 548, 'Missing or expired mandatory credentials hard-block assignment (acceptance scenario D).', { size: 13, fill: C.textSec })}
      ${text(300, 576, 'Preferred weekly hours are for suggestions only — not legal limits.', { size: 13, fill: C.textSec })}
    `,
  }),
);

screens.push(
  shellScreen({
    moduleFolder: 'caregivers',
    file: '03-time-off-inbox.svg',
    title: 'Time-off inbox',
    desc: 'Approve or decline caregiver time-off requests',
    note: 'caregivers.timeOff.read · approve · Flag affected visits',
    activeNav: 'Caregivers',
    headerTitle: 'Time-off requests',
    headerSub: 'Review requests and impacted visits before approval',
    headerActions: '',
    content: `
      ${rect(276, 140, 700, 620, { fill: C.surface, stroke: C.border, rx: 12 })}
      ${text(300, 180, 'Noah Kim · Fri 14 Nov (full day)', { size: 16, weight: 600 })}
      ${text(300, 208, 'Reason: Personal · Submitted yesterday', { size: 13, fill: C.textSec })}
      ${text(300, 250, 'Affected visits (2)', { size: 14, weight: 600 })}
      ${text(300, 280, '• Fri 14 Nov 10:00 Helen Brooks — becomes uncovered', { size: 13 })}
      ${text(300, 308, '• Fri 14 Nov 13:00 open shift risk if reassigned', { size: 13 })}
      ${button(300, 360, 140, 'Approve', 'primary')}${button(456, 360, 140, 'Decline', 'neutral')}
      ${rect(1000, 140, 408, 300, { fill: C.surface, stroke: C.border, rx: 12 })}
      ${text(1024, 180, 'Queue', { size: 16, weight: 600 })}
      ${text(1024, 220, '1. Noah Kim — Fri 14', { size: 13 })}
      ${text(1024, 248, '2. Priya Shah — Mon 17', { size: 13, fill: C.textSec })}
      ${text(1024, 276, '3. Asha Patel — Dec 1–3', { size: 13, fill: C.textSec })}
    `,
  }),
);

// ——— Coverage ———
screens.push(
  shellScreen({
    moduleFolder: 'coverage',
    file: '01-coverage-queue.svg',
    title: 'Coverage queue',
    desc: 'Uncovered visits and offer pipeline',
    note: 'coverage.callOffs.read · offers.read · Never treat unanswered offers as covered',
    activeNav: 'Coverage',
    headerTitle: 'Coverage',
    headerSub: 'Call-offs, suggestions, contractor offers, escalations',
    headerActions: button(1240, 68, 160, 'Record call-off', 'primary'),
    content: table(
      276,
      140,
      [
        { label: 'Visit', w: 360 },
        { label: 'Reason', w: 200 },
        { label: 'Offers', w: 160 },
        { label: 'Status', w: 200 },
        { label: 'Owner', w: 212 },
      ],
      [
        ['Wed 12 · Margaret Chen 09:00', 'Caregiver call-off', '2 pending', { badge: 'Uncovered', tone: 'warning' }, 'Jordan'],
        ['Mon 10 · Open shift 13:00', 'Unassigned', '0', { badge: 'Escalated', tone: 'error' }, 'Jordan'],
        ['Sat 15 · Elena Rossi 13:00', 'Replacement', '1 accepted', { badge: 'Confirm', tone: 'info' }, 'Jordan'],
      ],
    ),
  }),
);

screens.push(
  shellScreen({
    moduleFolder: 'coverage',
    file: '02-suggestions-and-offers.svg',
    title: 'Suggestions and offers',
    desc: 'Eligible replacements with plain-language reasons',
    note: 'coverage.suggestions.read · offers.create/confirm · No match % score',
    activeNav: 'Coverage',
    headerTitle: 'Replace visit',
    headerSub: 'Wed 12 Nov · Margaret Chen · 09:00–11:00 · call-off by Asha Patel',
    headerActions: '',
    content: `
      ${rect(276, 140, 560, 640, { fill: C.surface, stroke: C.border, rx: 12 })}
      ${text(300, 180, 'Eligible suggestions', { size: 16, weight: 600 })}
      ${[
        ['Priya Shah', 'Qualified · Available · Known to client', 'Contractor — send offer'],
        ['Noah Kim', 'Qualified · Available · +4h vs preferred', 'Employee — assign'],
        ['Jordan Temp', 'Travel unknown · Available', 'Review travel'],
      ]
        .map(
          ([n, why, action], i) => {
            const y = i * 128;
            return `
        ${rect(300, 204 + y, 512, 112, { fill: C.muted, rx: 8 })}
        ${text(320, 240 + y, n, { size: 15, weight: 600 })}
        ${text(320, 268 + y, why, { size: 13, fill: C.textSec })}
        ${text(320, 296 + y, action, { size: 12, weight: 500, fill: C.primary })}
      `;
          },
        )
        .join('')}
      ${rect(860, 140, 548, 640, { fill: C.surface, stroke: C.border, rx: 12 })}
      ${text(884, 180, 'Offer to Priya Shah', { size: 16, weight: 600 })}
      ${field(884, 220, 500, 'Deadline', 'Today 17:00')}
      ${field(884, 320, 500, 'Message', 'Can you cover Margaret Wed 09:00?')}
      ${rect(884, 430, 500, 120, { fill: C.muted, rx: 8 })}
      ${text(904, 464, 'Impact preview', { size: 13, weight: 600 })}
      ${text(904, 492, 'No conflict with Priya’s confirmed visits.', { size: 13, fill: C.textSec })}
      ${text(904, 516, 'Weekly scheduled: 16h → 18h (target 20).', { size: 13, fill: C.textSec })}
      ${button(884, 600, 200, 'Send offer', 'primary')}${button(1100, 600, 200, 'Assign employee', 'neutral')}
    `,
  }),
);

// ——— Caregiver web + verification ———
screens.push({
  path: join(ROOT, 'caregiver-web/01-my-schedule.svg'),
  svg: wrap('Caregiver my schedule', 'Mobile-web schedule for caregiver', `
  ${rect(0, 0, 1440, 920, { fill: C.bg })}
  ${rect(480, 40, 480, 840, { fill: C.surface, stroke: C.border, rx: 24 })}
  ${text(720, 100, 'My schedule', { size: 22, weight: 600, anchor: 'middle' })}
  ${text(720, 128, 'Asha Patel · Week of 10 Nov', { size: 13, fill: C.textSec, anchor: 'middle' })}
  ${[
    ['Mon 10', 'Margaret Chen', '09:00–11:00', 'Assigned'],
    ['Wed 12', 'Open offer', '09:00–11:00', 'Offer'],
    ['Fri 14', 'Helen Brooks', '10:00–12:00', 'Assigned'],
  ]
    .map(
      ([d, c, t, s], i) => {
        const y = i * 140;
        return `
    ${rect(520, 160 + y, 400, 120, { fill: C.muted, rx: 12 })}
    ${text(544, 196 + y, d, { size: 12, fill: C.textSec })}
    ${text(544, 224 + y, c, { size: 16, weight: 600 })}
    ${text(544, 252 + y, t, { size: 13, fill: C.textSec })}
    ${badge(780, 186 + y, s, s === 'Offer' ? 'warning' : 'info')}
  `;
      },
    )
    .join('')}
  ${text(720, 640, 'Need-to-know only · No unrelated clients by URL', { size: 12, fill: C.textSec, anchor: 'middle' })}
`),
});

screens.push({
  path: join(ROOT, 'caregiver-web/02-visit-clock.svg'),
  svg: wrap('Visit clock in/out', 'Caregiver visit detail with clock controls', `
  ${rect(0, 0, 1440, 920, { fill: C.bg })}
  ${rect(480, 40, 480, 840, { fill: C.surface, stroke: C.border, rx: 24 })}
  ${text(720, 100, 'Visit', { size: 22, weight: 600, anchor: 'middle' })}
  ${text(720, 132, 'Margaret Chen · Mon 10 · 09:00–11:00', { size: 13, fill: C.textSec, anchor: 'middle' })}
  ${rect(520, 180, 400, 160, { fill: C.muted, rx: 12 })}
  ${text(544, 220, 'Instructions', { size: 14, weight: 600 })}
  ${text(544, 252, 'Morning personal care. Key under mat.', { size: 13, fill: C.textSec })}
  ${text(544, 280, 'No GPS for contractors (OFF).', { size: 13, fill: C.textSec })}
  ${text(544, 308, 'Signature optional / default OFF.', { size: 13, fill: C.textSec })}
  ${button(520, 380, 400, 'Clock in', 'primary')}
  ${button(520, 436, 400, 'Clock out', 'neutral')}
  ${field(520, 500, 400, 'Visit note (optional)', 'Arrived; routine completed')}
  ${text(720, 640, 'Preserve scheduled AND actual timestamps', { size: 12, fill: C.textSec, anchor: 'middle' })}
`),
});

screens.push(
  shellScreen({
    moduleFolder: 'verification',
    file: '01-exception-queue.svg',
    title: 'Verification exceptions',
    desc: 'Office review of clock exceptions',
    note: 'verification.exceptions.read/review · Keep original evidence',
    activeNav: 'Timesheets',
    headerTitle: 'Verification exceptions',
    headerSub: 'Early leave, short visits, missing clock-outs',
    headerActions: '',
    content: table(
      276,
      140,
      [
        { label: 'Visit', w: 360 },
        { label: 'Issue', w: 280 },
        { label: 'Scheduled', w: 160 },
        { label: 'Actual', w: 160 },
        { label: 'Status', w: 172 },
      ],
      [
        ['Mon 10 · Margaret / Asha', 'Short visit', '09:00–11:00', '09:12–10:55', { badge: 'Needs review', tone: 'warning' }],
        ['Tue 11 · James / Priya', 'Missing clock-out', '13:00–15:00', '13:05–—', { badge: 'Needs review', tone: 'error' }],
      ],
    ),
  }),
);

screens.push(
  modalScreen({
    moduleFolder: 'verification',
    file: '02-clock-correction.svg',
    title: 'Clock correction',
    desc: 'Authorized correction with reason and history',
    note: 'verification.clock.correct · Original timestamps retained',
    dialogTitle: 'Correct clock event',
    dialogSub: 'Tue 11 · James Wong · missing clock-out',
    content: `
      ${field(464, 180, 244, 'Actual start', '13:05')}
      ${field(732, 180, 244, 'Actual end', '15:02')}
      ${field(464, 280, 512, 'Reason (required)', 'Caregiver reported phone battery died')}
      ${rect(464, 400, 512, 140, { fill: C.muted, rx: 8 })}
      ${text(480, 436, 'Evidence retained', { size: 13, weight: 600 })}
      ${text(480, 464, 'Scheduled 13:00–15:00 remains.', { size: 13, fill: C.textSec })}
      ${text(480, 492, 'Original missing clock-out event stays in history.', { size: 13, fill: C.textSec })}
    `,
    footer: `${button(700, 700, 100, 'Cancel', 'subtle')}${button(820, 700, 156, 'Save correction', 'primary')}`,
  }),
);

// ——— Incidents ———
screens.push(
  shellScreen({
    moduleFolder: 'incidents',
    file: '01-incident-list.svg',
    title: 'Incidents list',
    desc: 'Structured complaints and incidents',
    note: 'incidents.records.read · No SOS / lone-worker automation in Phase 1',
    activeNav: 'Incidents',
    headerTitle: 'Incidents',
    headerSub: 'Complaints and incidents linked to people and visits',
    headerActions: button(1240, 68, 160, 'New incident', 'primary'),
    content: table(
      276,
      140,
      [
        { label: 'ID', w: 120 },
        { label: 'Summary', w: 420 },
        { label: 'Severity', w: 160 },
        { label: 'Owner', w: 200 },
        { label: 'Status', w: 232 },
      ],
      [
        ['INC-104', 'Family concern — late arrival Mon 10', { badge: 'Medium', tone: 'warning' }, 'Jordan Lee', { badge: 'Open', tone: 'info' }],
        ['INC-101', 'Property damage report', { badge: 'Low', tone: 'muted' }, 'Admin', { badge: 'Resolved', tone: 'success' }],
      ],
    ),
  }),
);

screens.push(
  shellScreen({
    moduleFolder: 'incidents',
    file: '02-incident-detail.svg',
    title: 'Incident detail',
    desc: 'Incident timeline with actions and resolution',
    note: 'incidents.records.update/resolve',
    activeNav: 'Incidents',
    headerTitle: 'INC-104 · Late arrival concern',
    headerSub: 'Linked visit: Mon 10 · Margaret Chen · Asha Patel',
    headerActions: button(1260, 68, 140, 'Resolve', 'primary'),
    content: `
      ${rect(276, 140, 720, 620, { fill: C.surface, stroke: C.border, rx: 12 })}
      ${text(300, 180, 'Timeline', { size: 16, weight: 600 })}
      ${text(300, 220, '1. Created by Scheduler · severity Medium', { size: 13 })}
      ${text(300, 248, '2. Family contacted · apology issued', { size: 13 })}
      ${text(300, 276, '3. Visit note reviewed · actual 09:12 start', { size: 13 })}
      ${field(300, 320, 660, 'Follow-up action', 'Coach caregiver on arrival buffer')}
      ${rect(1020, 140, 388, 300, { fill: C.surface, stroke: C.border, rx: 12 })}
      ${text(1044, 180, 'People', { size: 16, weight: 600 })}
      ${text(1044, 220, 'Client: Margaret Chen', { size: 13, fill: C.textSec })}
      ${text(1044, 248, 'Caregiver: Asha Patel', { size: 13, fill: C.textSec })}
      ${text(1044, 276, 'Owner: Jordan Lee', { size: 13, fill: C.textSec })}
    `,
  }),
);

// ——— Timesheets & billing ———
screens.push(
  shellScreen({
    moduleFolder: 'timesheets',
    file: '01-periods.svg',
    title: 'Timesheet periods',
    desc: 'Weekly/period timesheet list',
    note: 'timesheets.periods.read/submit/approve · Keep actual / payable / billable distinct',
    activeNav: 'Timesheets',
    headerTitle: 'Timesheet periods',
    headerSub: 'Review verified minutes before payables and invoice drafts',
    headerActions: '',
    content: table(
      276,
      140,
      [
        { label: 'Period', w: 280 },
        { label: 'Caregivers', w: 160 },
        { label: 'Actual hours', w: 180 },
        { label: 'Exceptions', w: 160 },
        { label: 'Status', w: 352 },
      ],
      [
        ['03–09 Nov 2026', '18', '412.5', '0', { badge: 'Approved', tone: 'success' }],
        ['10–16 Nov 2026', '18', '398.0', '2', { badge: 'In review', tone: 'warning' }],
      ],
    ),
  }),
);

screens.push(
  shellScreen({
    moduleFolder: 'timesheets',
    file: '02-period-detail.svg',
    title: 'Timesheet period detail',
    desc: 'Period lines with submit/approve actions',
    note: 'Employee payable computed separately from client billable',
    activeNav: 'Timesheets',
    headerTitle: 'Period 10–16 Nov 2026',
    headerSub: '2 exceptions remaining · then submit for approval',
    headerActions: `${button(1100, 68, 120, 'Submit', 'neutral')}${button(1240, 68, 160, 'Approve period', 'primary')}`,
    content: table(
      276,
      140,
      [
        { label: 'Caregiver', w: 260 },
        { label: 'Actual min', w: 160 },
        { label: 'Payable hrs', w: 160 },
        { label: 'Engagement', w: 180 },
        { label: 'Flags', w: 372 },
      ],
      [
        ['Asha Patel', '1035', '17.25', 'Employee', { badge: 'OK', tone: 'success' }],
        ['Priya Shah', '720', '12.00', 'Contractor', { badge: 'OK', tone: 'success' }],
        ['Noah Kim', '480', '—', 'Employee', { badge: 'Exception', tone: 'warning' }],
      ],
    ),
  }),
);

screens.push(
  shellScreen({
    moduleFolder: 'billing',
    file: '01-agreements.svg',
    title: 'Billing agreements',
    desc: 'Client service agreement rules',
    note: 'billing.agreements.read/update · No invented default rates',
    activeNav: 'Billing',
    headerTitle: 'Service agreements',
    headerSub: 'Rules for draft invoices from approved actual minutes',
    headerActions: '',
    content: table(
      276,
      140,
      [
        { label: 'Client', w: 280 },
        { label: 'Bill basis', w: 280 },
        { label: 'Minimum / rounding', w: 280 },
        { label: 'Status', w: 292 },
      ],
      [
        ['Margaret Chen', 'Approved actual minutes', 'None', { badge: 'Active', tone: 'success' }],
        ['James Wong', 'Approved actual minutes', 'Round to 15 min', { badge: 'Active', tone: 'success' }],
      ],
    ),
  }),
);

screens.push(
  shellScreen({
    moduleFolder: 'billing',
    file: '02-invoice-drafts.svg',
    title: 'Invoice drafts',
    desc: 'Client invoice drafts from approved visits',
    note: 'billing.drafts.* · Payment collection NOT Phase 1',
    activeNav: 'Billing',
    headerTitle: 'Invoice drafts',
    headerSub: 'Generated from reviewed visits + agreement rules (no Excel re-total)',
    headerActions: button(1240, 68, 160, 'Create draft', 'primary'),
    content: table(
      276,
      140,
      [
        { label: 'Draft', w: 200 },
        { label: 'Client', w: 260 },
        { label: 'Period', w: 220 },
        { label: 'Billable hrs', w: 160 },
        { label: 'Status', w: 292 },
      ],
      [
        ['DRAFT-220', 'Margaret Chen', '10–16 Nov', '6.0', { badge: 'Ready', tone: 'info' }],
        ['DRAFT-221', 'James Wong', '10–16 Nov', '4.5', { badge: 'Draft', tone: 'muted' }],
      ],
    ),
  }),
);

// ——— Reporting ———
screens.push(
  shellScreen({
    moduleFolder: 'reporting',
    file: '01-basic-reports.svg',
    title: 'Basic reports',
    desc: 'Fixed Phase 1 reports and export',
    note: 'reporting.dashboard.read · exports.create · No custom report builder',
    activeNav: 'Dashboard',
    headerTitle: 'Reports',
    headerSub: 'Fixed reports for visits, hours, continuity, credentials, financials',
    headerActions: button(1260, 68, 140, 'Export CSV', 'primary'),
    content: `
      ${[
        ['Visit counts', 'By client / caregiver / week'],
        ['Approved work hours', 'Actual vs payable vs billable'],
        ['Continuity', 'Same caregiver ratio'],
        ['Replacement activity', 'Call-offs and offers'],
        ['Credential status', 'Expired / expiring'],
        ['Timesheets & drafts', 'Period and invoice outputs'],
      ]
        .map(
          ([t, d], i) => {
            const x = (i % 3) * 380;
            const y = Math.floor(i / 3) * 200;
            return `
        ${rect(276 + x, 140 + y, 360, 170, { fill: C.surface, stroke: C.border, rx: 12 })}
        ${text(300 + x, 190 + y, t, { size: 16, weight: 600 })}
        ${text(300 + x, 224 + y, d, { size: 13, fill: C.textSec })}
        ${button(300 + x, 250 + y, 120, 'Open', 'subtle')}
      `;
          },
        )
        .join('')}
    `,
  }),
);

// ——— Identity & agency ———
screens.push(
  shellScreen({
    moduleFolder: 'identity',
    file: '01-staff-list.svg',
    title: 'Staff list',
    desc: 'Agency staff accounts',
    note: 'identity.accounts.read/invite/update/deactivate',
    activeNav: 'Staff',
    headerTitle: 'Staff',
    headerSub: 'Invite office staff and manage account lifecycle',
    headerActions: button(1268, 68, 132, 'Invite staff', 'primary'),
    content: table(
      276,
      140,
      [
        { label: 'Name', w: 280 },
        { label: 'Email', w: 320 },
        { label: 'Role', w: 200 },
        { label: 'Status', w: 332 },
      ],
      [
        ['Alex Owner', 'owner@pacifichomecare.ca', 'Owner', { badge: 'Active', tone: 'success' }],
        ['Jordan Lee', 'jordan@pacifichomecare.ca', 'Scheduler', { badge: 'Active', tone: 'success' }],
        ['Sam Admin', 'sam@pacifichomecare.ca', 'Admin', { badge: 'Invited', tone: 'info' }],
      ],
    ),
  }),
);

screens.push(
  modalScreen({
    moduleFolder: 'identity',
    file: '02-invite-staff.svg',
    title: 'Invite staff',
    desc: 'Invite dialog with role selection',
    note: 'identity.accounts.invite',
    dialogTitle: 'Invite staff member',
    dialogSub: 'Sends a secure activation email',
    content: `
      ${field(464, 180, 512, 'Email', 'new.scheduler@pacifichomecare.ca')}
      ${field(464, 280, 512, 'Role', 'Scheduler / care coordinator')}
      ${field(464, 380, 512, 'Message', 'Welcome to Parocare — activate your account')}
    `,
    footer: `${button(700, 700, 100, 'Cancel', 'subtle')}${button(820, 700, 156, 'Send invite', 'primary')}`,
  }),
);

screens.push(
  shellScreen({
    moduleFolder: 'identity',
    file: '03-grants.svg',
    title: 'Permission grants',
    desc: 'Role and permission editing for a staff member',
    note: 'identity.grants.read/update · Cannot strip last owner',
    activeNav: 'Staff',
    headerTitle: 'Jordan Lee · Grants',
    headerSub: 'Permission strings are module.submodule.action',
    headerActions: button(1260, 68, 140, 'Save grants', 'primary'),
    content: `
      ${rect(276, 140, 1132, 640, { fill: C.surface, stroke: C.border, rx: 12 })}
      ${[
        ['scheduling.*', true],
        ['coverage.*', true],
        ['clients.records.read/update', true],
        ['caregivers.timeOff.approve', true],
        ['billing.drafts.*', false],
        ['identity.grants.update', false],
      ]
        .map(
          ([p, on], i) => `
        ${text(320, 200 + i * 70, p, { size: 14, weight: 500 })}
        ${rect(1280, 180 + i * 70, 52, 28, { fill: on ? C.primary : C.muted, rx: 14 })}
        ${rect(on ? 1312 : 1288, 184 + i * 70, 20, 20, { fill: C.primaryFg, rx: 10 })}
      `,
        )
        .join('')}
    `,
  }),
);

screens.push(
  shellScreen({
    moduleFolder: 'agency',
    file: '01-settings.svg',
    title: 'Agency settings',
    desc: 'Timezone, offer defaults, notification contacts',
    note: 'agency.settings.read/update · Pilot-specific configs are not invented defaults',
    activeNav: 'Settings',
    headerTitle: 'Agency settings',
    headerSub: 'Pacific Home Care · British Columbia',
    headerActions: button(1260, 68, 140, 'Save changes', 'primary'),
    content: `
      ${rect(276, 140, 720, 620, { fill: C.surface, stroke: C.border, rx: 12 })}
      ${field(300, 180, 660, 'Agency display name', 'Pacific Home Care')}
      ${field(300, 280, 660, 'Timezone', 'America/Vancouver')}
      ${field(300, 380, 660, 'Default offer deadline', '4 hours')}
      ${field(300, 480, 660, 'Ops notification email', 'ops@pacifichomecare.ca')}
      ${rect(1020, 140, 388, 300, { fill: C.muted, rx: 12 })}
      ${text(1044, 180, 'Open configs', { size: 14, weight: 600 })}
      ${text(1044, 216, 'Rates, geofence, and legal', { size: 13, fill: C.textSec })}
      ${text(1044, 240, 'limits are pilot-specific and', { size: 13, fill: C.textSec })}
      ${text(1044, 264, 'must not be silently invented.', { size: 13, fill: C.textSec })}
    `,
  }),
);

// ——— Admin (platform) ———
function adminShell({ file, title, desc, note, headerTitle, headerSub, headerActions, content }) {
  const nav = ['Agencies', 'Support sessions', 'Settings'];
  let y = 140;
  let side = `${rect(0, 40, 248, 880, { fill: C.surface, stroke: C.border })}${text(24, 76, 'Parocare Admin', { size: 18, weight: 600 })}${text(24, 96, 'Platform console', { size: 12, fill: C.textSec })}`;
  for (const name of nav) {
    const on = headerTitle.toLowerCase().includes(name.toLowerCase().split(' ')[0]) || (name === 'Agencies' && headerTitle.includes('Agenc'));
    if (on) side += rect(16, y - 24, 216, 40, { fill: C.muted, rx: 8 });
    side += text(36, y, name, { size: 14, weight: on ? 500 : 400, fill: on ? C.primary : C.text });
    y += 40;
  }
  const body = `${annotation(note)}${side}${pageHeader(headerTitle, headerSub, headerActions)}${content}`;
  return { path: join(ROOT, 'admin', file), svg: wrap(title, desc, body) };
}

screens.push(
  adminShell({
    file: '01-agency-directory.svg',
    title: 'Admin agency directory',
    desc: 'Create / activate / suspend tenants',
    note: 'platform.agencies.* · apps/admin only',
    headerTitle: 'Agencies',
    headerSub: 'Provision and lifecycle-manage agency tenants',
    headerActions: button(1240, 68, 160, 'Create agency', 'primary'),
    content: table(
      276,
      140,
      [
        { label: 'Agency', w: 320 },
        { label: 'Owner', w: 280 },
        { label: 'Region', w: 160 },
        { label: 'Status', w: 372 },
      ],
      [
        ['Pacific Home Care', 'Alex Owner', 'BC', { badge: 'Active', tone: 'success' }],
        ['North Shore Care Co', 'Pat Lee', 'BC', { badge: 'Suspended', tone: 'error' }],
        ['Island Assist', '— invite pending', 'BC', { badge: 'Provisioning', tone: 'info' }],
      ],
    ),
  }),
);

screens.push(
  adminShell({
    file: '02-agency-detail.svg',
    title: 'Admin agency detail',
    desc: 'Tenant detail with activate/suspend',
    note: 'platform.agencies.activate/suspend',
    headerTitle: 'Pacific Home Care',
    headerSub: 'Tenant ID · Active · Created 2026-10-02',
    headerActions: `${button(1100, 68, 140, 'Suspend', 'danger')}${button(1260, 68, 140, 'Support…', 'neutral')}`,
    content: `
      ${rect(276, 140, 720, 400, { fill: C.surface, stroke: C.border, rx: 12 })}
      ${field(300, 180, 660, 'Legal name', 'Pacific Home Care Ltd.')}
      ${field(300, 280, 660, 'Primary owner email', 'owner@pacifichomecare.ca')}
      ${field(300, 380, 660, 'Billing contact', 'finance@pacifichomecare.ca')}
      ${rect(1020, 140, 388, 400, { fill: C.muted, rx: 12 })}
      ${text(1044, 180, 'Lifecycle', { size: 16, weight: 600 })}
      ${text(1044, 220, 'Active since 02 Oct 2026', { size: 13, fill: C.textSec })}
      ${text(1044, 248, 'No SaaS self-checkout in Phase 1', { size: 13, fill: C.textSec })}
      ${text(1044, 276, 'Subscription billing deferred', { size: 13, fill: C.textSec })}
    `,
  }),
);

screens.push(
  adminShell({
    file: '03-support-session.svg',
    title: 'Support session',
    desc: 'Time-limited audited support access',
    note: 'platform.supportSessions.start/read · Never permanent unrestricted access',
    headerTitle: 'Support sessions',
    headerSub: 'Justified, time-limited, audited access to a tenant',
    headerActions: button(1220, 68, 180, 'Start session', 'primary'),
    content: `
      ${rect(276, 140, 1132, 420, { fill: C.surface, stroke: C.border, rx: 12 })}
      ${field(300, 180, 500, 'Agency', 'Pacific Home Care')}
      ${field(840, 180, 520, 'Duration', '60 minutes')}
      ${field(300, 280, 1060, 'Justification (required)', 'Investigate failed publish notifications for week of 10 Nov')}
      ${button(300, 400, 220, 'Start audited session', 'primary')}
      ${text(300, 480, 'All actions during the session are audited. Access ends automatically.', { size: 13, fill: C.textSec })}
    `,
  }),
);

// Write all
const written = [];
for (const s of screens) {
  mkdirSync(dirname(s.path), { recursive: true });
  writeFileSync(s.path, s.svg);
  written.push(s.path.replace(ROOT + '/', ''));
}

writeFileSync(
  join(ROOT, 'SCREEN_INVENTORY.md'),
  `# Phase 1 screen inventory

Generated from founder PRD journeys + permission catalog.

| Module | Screens |
| --- | --- |
| Auth / shell | login, accept invite, notifications inbox |
| Dashboard | ops home |
| Clients | list, detail, status change |
| Caregivers | list, detail, time-off inbox |
| Scheduling | weekly grid, drawer, edit, conflict, publish (existing) |
| Coverage | queue, suggestions & offers |
| Caregiver web | my schedule, visit clock |
| Verification | exception queue, clock correction |
| Incidents | list, detail |
| Timesheets | periods, period detail |
| Billing | agreements, invoice drafts |
| Reporting | basic reports |
| Identity | staff list, invite, grants |
| Agency | settings |
| Admin | agency directory, agency detail, support session |

Total generated this run: **${written.length}** (+ 5 existing scheduling screens).

Interaction rule for scheduling: **click-to-edit + quick actions; no drag-and-drop**.
`,
);

console.log(JSON.stringify({ root: ROOT, count: written.length, files: written }, null, 2));
