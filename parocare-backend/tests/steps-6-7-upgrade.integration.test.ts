import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  applyMigrations,
  listMigrationFiles,
  migrationsDirectory,
} from '../src/database/migrate.js';
import { toInstant } from '../src/shared/time/zoned.js';
import { upgradeEngines, type UpgradeDatabase } from './upgrade-database.js';

const NAME = '0022_scheduling_coverage.sql';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B] = [id(1), id(2)];
const [STAFF, COLLEAGUE] = [id(8), id(9)];
const [ASHA, PRIYA] = [id(31), id(32)];
const STAMPS = 'created_at, updated_at, created_by, updated_by';
const stamp = (at = '2026-01-01T10:00:00Z') => `'${at}', '${at}', '${STAFF}', '${STAFF}'`;

/** One client with a home and two caregivers in each agency. */
const base = () =>
  [A, B].flatMap((agency, index) => {
    const n = index * 100;
    return [
      `INSERT INTO agencies (id, name, status, created_at, updated_at)
        VALUES ('${agency}', 'Agency', 'active', now(), now())`,
      `INSERT INTO clients (id, tenant_id, name, status, ${STAMPS})
        VALUES ('${id(n + 21)}', '${agency}', 'Client', 'active', ${stamp()}),
          ('${id(n + 22)}', '${agency}', 'Other client', 'active', ${stamp()})`,
      ...[21, 22].map(
        (client) => `INSERT INTO client_locations (id, tenant_id, client_id, label, address_line1,
            city, province, postal_code, is_primary, ${STAMPS})
          VALUES ('${id(n + client + 20)}', '${agency}', '${id(n + client)}', 'Home', '1 Oak Street',
            'Vancouver', 'BC', 'V6H 1C1', true, ${stamp()})`,
      ),
      `INSERT INTO caregivers (id, tenant_id, name, status, skills, ${STAMPS})
        VALUES ('${id(n + 31)}', '${agency}', 'Asha', 'active', '{}', ${stamp()}),
          ('${id(n + 32)}', '${agency}', 'Priya', 'active', '{}', ${stamp()})`,
    ];
  });
const series = (
  n: number,
  startsOn: string,
  endsOn: string | null,
  over: Partial<SeriesRow> = {},
) => {
  const { agency, client, weekdays } = { agency: A, client: 21, weekdays: '{1,3,5}', ...over };
  return `INSERT INTO visit_series (id, tenant_id, client_id, location_id, weekdays, start_minute,
      end_minute, starts_on, ends_on, ${STAMPS})
    VALUES ('${id(n)}', '${agency}', '${id(client)}', '${id(client + 20)}', '${weekdays}', 540, 660,
      '${startsOn}', ${endsOn ? `'${endsOn}'` : 'NULL'}, ${stamp()})`;
};
type SeriesRow = { agency: string; client: number; weekdays: string };
const visit = (n: number, date: string, caregiver: string | null, over: string | null = null) =>
  `INSERT INTO visits (id, tenant_id, client_id, location_id, caregiver_id, assigned_as, date,
      start_minute, end_minute, status, is_exception, override_codes, move_note, ${STAMPS})
    VALUES ('${id(n)}', '${A}', '${id(21)}', '${id(41)}', ${caregiver ? `'${caregiver}'` : 'NULL'},
      ${caregiver ? "'contractor'" : 'NULL'}, '${date}', 540, 660, 'scheduled', false, '{}',
      ${over ? `'${over}'` : 'NULL'}, ${stamp()})`;
let entries = 0;
const audit = (
  request: string,
  action: string,
  entity: number,
  { at = '2026-01-05T10:00:00Z', actor = STAFF, agency = A, changed = '["endsOn"]' } = {},
) => {
  entries += 1;
  return `INSERT INTO audit_log (id, tenant_id, actor_id, action, entity_type, entity_id, details,
      request_id, occurred_at)
    VALUES ('${id(900_000 + entries)}', '${agency}', '${actor}', '${action}',
      '${action.includes('series') ? 'VisitSeries' : 'Visit'}', '${id(entity)}',
      '{"changed": ${changed}}', '${request}', '${at}')`;
};
const split = (request: string, earlier: number, later: number, over = {}) => [
  audit(request, 'scheduling.series.ended', earlier, over),
  audit(request, 'scheduling.series.created', later, over),
];
const offer = (n: number, on: number, caregiver: string, status: string) =>
  `INSERT INTO visit_offers (id, tenant_id, visit_id, caregiver_id, deadline_at, status, ${STAMPS})
    VALUES ('${id(n)}', '${A}', '${id(on)}', '${caregiver}', '2026-01-02', '${status}', ${stamp()})`;
const callOff = (n: number, on: number, at: string) =>
  `INSERT INTO call_offs (id, tenant_id, visit_id, caregiver_id, reason, ${STAMPS})
    VALUES ('${id(n)}', '${A}', '${id(on)}', '${ASHA}', 'Sick', ${stamp(at)})`;

describe.each(upgradeEngines)('upgrading from step 5 on $engine', ({ open }) => {
  let database: UpgradeDatabase;
  let before: string;
  const run = (statements: string[]) => database.client.unsafe(statements.join(';\n'));
  const upgrade = () => applyMigrations(database.client, migrationsDirectory(), new Date());

  beforeEach(async () => {
    database = await open();
    before = await mkdtemp(path.join(tmpdir(), 'paro-care-before-'));
    for (const file of await listMigrationFiles(migrationsDirectory())) {
      if (file.name < NAME) {
        await copyFile(file.path, path.join(before, file.name));
      }
    }
    await applyMigrations(database.client, before, new Date());
    await run(base());
  });
  afterEach(async () => {
    await database.close();
    await rm(before, { recursive: true, force: true });
  });

  it('links the parts of a series that was split, and nothing it is not sure of', async () => {
    const OTHER = { client: 22 };
    await run([
      // Split, the later part split again, and then the first part once more.
      series(101, '2026-01-05', '2026-01-08'),
      series(102, '2026-02-02', '2026-02-28'),
      series(103, '2026-03-01', null),
      series(104, '2026-01-09', '2026-02-01'),
      ...split('r1', 101, 102),
      ...split('r2', 102, 103, { at: '2026-01-06T10:00:00Z' }),
      ...split('r3', 101, 104, { at: '2026-01-07T10:00:00Z' }),
      // Never split.
      series(105, '2026-01-05', null),
      audit('r4', 'scheduling.series.created', 105),
      // Two in one request: which belongs to which cannot be told.
      series(111, '2026-01-05', '2026-01-31'),
      series(112, '2026-02-01', null),
      series(113, '2026-02-01', null),
      ...split('r5', 111, 112),
      audit('r5', 'scheduling.series.created', 113),
      // Someone else, another client, other days, long after, or no gap: not one split.
      series(121, '2026-01-05', '2026-01-31'),
      series(122, '2026-02-01', null),
      audit('r6', 'scheduling.series.ended', 121),
      audit('r6', 'scheduling.series.created', 122, { actor: COLLEAGUE }),
      series(123, '2026-02-01', null, OTHER),
      ...split('r7', 121, 123),
      series(124, '2026-02-01', null, { weekdays: '{2}' }),
      ...split('r8', 121, 124),
      series(125, '2026-02-01', null),
      audit('r9', 'scheduling.series.ended', 121),
      audit('r9', 'scheduling.series.created', 125, { at: '2026-01-05T11:00:00Z' }),
      series(126, '2026-01-20', null),
      ...split('r10', 121, 126),
      // The same request id in another agency is another request.
      series(131, '2026-01-05', '2026-01-31', { agency: B, client: 121 }),
      series(132, '2026-02-01', null, { agency: B, client: 121 }),
      ...split('r1', 131, 132, { agency: B }),
    ]);
    const all =
      'SELECT id, starts_on::text, ends_on::text, version, updated_at FROM visit_series ORDER BY id';
    const rows = await database.rows(all);

    expect(await upgrade()).toEqual([
      NAME,
      '0023_visit_booking_intervals.sql',
      '0024_timezone_refresh.sql',
      '0025_schedule_notification_body.sql',
      '0026_timezone_booking_validation.sql',
      '0027_schedule_delivery_recipient.sql',
      '0028_missed_visit_intervals.sql',
      '0029_notification_email_body.sql',
      '0030_agreement_rounding_method.sql',
      '0031_incident_kind_and_times.sql',
      '0032_agency_province.sql',
      '0033_location_check.sql',
    ]);

    expect(await database.rows(all)).toEqual(rows);
    expect(
      await database.rows(
        'SELECT id, root_id FROM visit_series WHERE root_id IS NOT NULL ORDER BY id',
      ),
    ).toEqual([
      { id: id(102), root_id: id(101) },
      { id: id(103), root_id: id(101) },
      { id: id(104), root_id: id(101) },
      { id: id(132), root_id: id(131) },
    ]);
  });

  it('lists the pairs it left, however early the first part ended', async () => {
    const list = await readFile(
      new URL('../../deploy/scripts/unlinked-series.sql', import.meta.url),
      'utf8',
    );
    await run([
      // Linked, so not listed.
      series(101, '2026-01-05', '2026-01-31'),
      series(102, '2026-02-01', null),
      ...split('r1', 101, 102),
      // Two created in one request, and the first part's last visits were cancelled since.
      series(111, '2026-01-05', '2026-01-10', { client: 22 }),
      series(112, '2026-02-01', '2026-02-20', { client: 22 }),
      series(113, '2026-02-01', null, { client: 22, weekdays: '{2}' }),
      ...split('r2', 111, 112),
      audit('r2', 'scheduling.series.created', 113),
      // The day after, with nothing in the log; and another client's, days or agency.
      series(121, '2026-03-02', '2026-03-31', { client: 22, weekdays: '{4}' }),
      series(122, '2026-04-01', null, { client: 22, weekdays: '{4}' }),
      series(131, '2026-04-01', null, { agency: B, client: 121, weekdays: '{4}' }),
      // Still running when the other starts: two arrangements side by side.
      series(141, '2026-01-05', '2026-02-10', { client: 22, weekdays: '{6}' }),
      series(142, '2026-02-01', null, { client: 22, weekdays: '{6}' }),
    ]);
    await upgrade();
    // Made by the new version, which links its own splits.
    await run([
      series(150, '2026-03-01', '2026-03-15', { client: 22, weekdays: '{4}' }).replaceAll(
        '2026-01-01T10:00:00Z',
        '2099-01-01T10:00:00Z',
      ),
      series(151, '2026-05-01', null, { client: 22, weekdays: '{4}' }).replaceAll(
        '2026-01-01T10:00:00Z',
        '2099-01-01T10:00:00Z',
      ),
    ]);
    const found = await database.rows(list);
    expect(
      found.map((row) => [row.earlier_part, row.later_part, row.gap_days, row.same_request]),
    ).toEqual([
      [id(111), id(112), 21, true],
      [id(121), id(122), 0, false],
    ]);
  });

  it('frees a visit whose contractor is gone, and keeps the offer', async () => {
    await run([
      visit(201, '2026-02-02', null),
      visit(202, '2026-02-03', PRIYA),
      visit(203, '2026-02-04', ASHA),
      offer(301, 201, PRIYA, 'confirmed'),
      offer(302, 202, PRIYA, 'confirmed'),
      offer(303, 203, PRIYA, 'confirmed'),
      offer(304, 201, ASHA, 'declined'),
    ]);
    // The defect: nobody else could be confirmed.
    await expect(run([offer(305, 201, ASHA, 'confirmed')])).rejects.toMatchObject({
      code: '23505',
    });

    await upgrade();

    expect(
      await database.rows(`SELECT id, status, closed_reason, ended_at IS NOT NULL AS ended
        FROM visit_offers ORDER BY id`),
    ).toEqual([
      {
        id: id(301),
        status: 'confirmed',
        closed_reason: 'Ended before this was recorded',
        ended: true,
      },
      { id: id(302), status: 'confirmed', closed_reason: null, ended: false },
      {
        id: id(303),
        status: 'confirmed',
        closed_reason: 'Ended before this was recorded',
        ended: true,
      },
      { id: id(304), status: 'declined', closed_reason: null, ended: false },
    ]);
    await run([offer(306, 201, ASHA, 'confirmed')]);
    await expect(run([offer(307, 202, ASHA, 'confirmed')])).rejects.toMatchObject({
      code: '23505',
    });
  });

  it('keeps a caregiver off the date they called off', async () => {
    const moved = 'Moved from 2026-02-02 09:00–11:00. Amy agreed';
    const move = { at: '2026-01-10T10:00:00Z', changed: '["date", "moveNote"]' };
    await run([
      visit(201, '2026-02-02', null),
      visit(202, '2026-02-05', null, moved),
      audit('m1', 'scheduling.visit.updated', 202, move),
      callOff(401, 201, '2026-01-09T10:00:00Z'),
      callOff(402, 202, '2026-01-09T10:00:00Z'),
      callOff(403, 202, '2026-01-11T10:00:00Z'),
    ]);
    await upgrade();
    expect(
      await database.rows(`SELECT id, visit_date::text, received_at, corrected_at, reason
        FROM call_offs ORDER BY id`),
    ).toEqual(
      [
        [401, '2026-02-02'],
        // Called off before it moved, and after.
        [402, '2026-02-02'],
        [403, '2026-02-05'],
      ].map(([n, date]) => ({
        id: id(n as number),
        visit_date: date,
        received_at: null,
        corrected_at: null,
        reason: 'Sick',
      })),
    );
  });

  it('has only the intermediate date left after multiple historical moves (L6)', async () => {
    await run([
      visit(203, '2026-02-09', null, 'Moved from 2026-02-05 09:00–11:00. Family agreed'),
      callOff(404, 203, '2026-01-08T10:00:00Z'),
      ...['09', '10'].map((day) =>
        audit('m' + day, 'scheduling.visit.updated', 203, {
          at: `2026-01-${day}T10:00:00Z`,
          changed: '["date", "moveNote"]',
        }),
      ),
    ]);
    await upgrade();
    expect(await database.rows('SELECT visit_date::text, received_at FROM call_offs')).toEqual([
      { visit_date: '2026-02-05', received_at: null },
    ]);
  });

  it('RR1 stops before 0023 for incompatible names with or without bookings', async () => {
    await run([
      visit(209, '2026-02-01', ASHA),
      `UPDATE agencies SET timezone=CASE WHEN id='${A}' THEN 'America_Vancouver' ELSE 'US_Pacific' END`,
    ]);
    await expect(upgrade()).rejects.toThrow(/America_Vancouver.*US_Pacific/);
    expect(await database.rows('SELECT timezone FROM agencies ORDER BY id')).toEqual([
      { timezone: 'America_Vancouver' },
      { timezone: 'US_Pacific' },
    ]);
    expect(await database.rows('SELECT id FROM visits')).toEqual([{ id: id(209) }]);
    await run(["UPDATE agencies SET timezone='America/Vancouver'"]);
    await upgrade();
  });

  it('0028 preserves existing decisions and bookings when upgrading from 0027', async () => {
    const migration = '0028_missed_visit_intervals.sql';
    for (const file of await listMigrationFiles(migrationsDirectory())) {
      if (file.name >= NAME && file.name < migration) {
        await copyFile(file.path, path.join(before, file.name));
      }
    }
    await applyMigrations(database.client, before, new Date());
    await run([
      "UPDATE agencies SET timezone='UTC'",
      visit(201, '2026-03-08', null),
      visit(202, '2026-03-08', ASHA),
      'UPDATE visits SET start_minute=150, end_minute=195',
      `UPDATE visits SET published_at='2026-03-01' WHERE id='${id(201)}'`,
      ...[201, 202].map(
        (n) => `INSERT INTO visit_reviews
        (id, tenant_id, visit_id, caregiver_id, action, reason, ${STAMPS})
        SELECT '${id(n + 100)}', tenant_id, id, caregiver_id, 'notWorked', 'Confirmed missed',
          ${stamp('2026-03-09T10:00:00Z')} FROM visits WHERE id='${id(n)}'`,
      ),
    ]);
    const history = () =>
      database.rows(`SELECT to_jsonb(v) AS visit, to_jsonb(r) AS review,
      to_jsonb(b) AS booking FROM visits v JOIN visit_reviews r ON r.visit_id=v.id
      LEFT JOIN visit_booking_intervals b ON b.visit_id=v.id ORDER BY v.id`);
    const original = await history();
    expect(original).toHaveLength(2);
    const change = [
      `UPDATE agencies SET timezone='America/Vancouver', updated_at='2026-03-10'
      WHERE id='${A}'`,
    ];
    await expect(run(change)).rejects.toMatchObject({ code: 'PC002' });
    expect(await upgrade()).toEqual([
      migration,
      '0029_notification_email_body.sql',
      '0030_agreement_rounding_method.sql',
      '0031_incident_kind_and_times.sql',
      '0032_agency_province.sql',
      '0033_location_check.sql',
    ]);
    expect(await history()).toEqual(original);
    expect(await database.rows('SELECT * FROM missed_open_visit_intervals')).toEqual([]);
    await run(change);
    expect(await history()).toEqual(original);
    expect(
      await database.rows('SELECT tenant_id, visit_id FROM missed_open_visit_intervals'),
    ).toEqual([{ tenant_id: A, visit_id: id(201) }]);
  });

  it('RR1 checks open visits and preserves completed booking instants during refresh', async () => {
    await run([
      "UPDATE agencies SET timezone='UTC'",
      visit(201, '2026-02-01', ASHA),
      `UPDATE visits SET status='completed' WHERE id='${id(201)}'`,
      visit(202, '2026-03-08', null),
      `UPDATE visits SET start_minute=150, end_minute=195 WHERE id='${id(202)}'`,
    ]);
    await upgrade();
    const snapshot = () =>
      database.rows(`SELECT to_jsonb(v) AS visit, b.slot::text AS booked
      FROM visits v LEFT JOIN visit_booking_intervals b ON b.visit_id = v.id ORDER BY v.id`);
    const original = await snapshot();
    expect(original[0]?.booked).toBeTruthy();
    // Settings supplies the change instant. The same open visit needs scheduling
    // attention before its date and a Verification decision once it is past.
    const changeOn = (day: string) =>
      run([
        `UPDATE agencies SET timezone='America/Vancouver', updated_at='${day}' WHERE id='${A}'`,
      ]);
    await expect(changeOn('2026-03-01')).rejects.toMatchObject({ code: 'PC002' });
    expect(await snapshot()).toEqual(original);
    await expect(changeOn('2026-03-10')).rejects.toMatchObject({ code: 'PC003' });
    expect(await snapshot()).toEqual(original);
    await run([`UPDATE agencies SET timezone='Asia/Kolkata' WHERE id='${A}'`]);
    expect(await snapshot()).toEqual(original);
  });

  it('R2 preserves historical clashes and invalid slots but blocks new overlapping bookings', async () => {
    await run([
      visit(201, '2026-03-07', ASHA),
      visit(202, '2026-03-08', ASHA),
      visit(203, '2026-03-08', null),
      visit(204, '2026-03-08', PRIYA),
      `UPDATE visits SET start_minute=1320, end_minute=1590 WHERE id='${id(201)}'`,
      `UPDATE visits SET start_minute=195, end_minute=260 WHERE id='${id(202)}'`,
      `UPDATE visits SET start_minute=150, end_minute=195 WHERE id='${id(204)}'`,
    ]);
    await copyFile(path.join(migrationsDirectory(), NAME), path.join(before, NAME));
    await applyMigrations(database.client, before, new Date());
    const visits = () => database.rows('SELECT to_jsonb(v) AS state FROM visits v ORDER BY id');
    const original = await visits();
    await upgrade();
    expect(await visits()).toEqual(original);
    await run(["UPDATE agencies SET timezone='America/Los_Angeles'"]);
    expect(await visits()).toEqual(original);
    const assign = `UPDATE visits SET caregiver_id='${ASHA}',assigned_as='employee',
      start_minute=190,end_minute=195 WHERE id='${id(203)}'`;
    await expect(run([assign])).rejects.toMatchObject({ code: '23P01' });
    expect(await visits()).toEqual(original);
    await run([
      `UPDATE visits SET status='cancelled',cancel_reason='Cancelled' WHERE id='${id(201)}'`,
      assign,
    ]);
    expect(
      await database.rows('SELECT visit_id FROM visit_booking_intervals ORDER BY visit_id'),
    ).toEqual([202, 203, 204].map((n) => ({ visit_id: id(n) })));
  });

  it('R2 resolves the same instants as Scheduling for skips, repeats and ordinary times', async () => {
    await upgrade();
    for (const [zone, date, minute] of [
      ['America/Vancouver', '2026-03-07', 1590],
      ['America/Vancouver', '2026-12-01', 540],
      ['America/Toronto', '2026-11-01', 75],
      ['Australia/Lord_Howe', '2026-10-04', 135],
      ['UTC', '2026-06-01', 540],
    ] as const) {
      const actual = await database.rows(`SELECT extract(epoch from visit_instant('${zone}',
        date '${date}' + make_interval(mins => ${minute})))::bigint::text AS seconds`);
      expect(actual, zone + ' ' + date).toEqual([
        { seconds: String(toInstant(zone, { date, minute }).getTime() / 1000) },
      ]);
    }
  });

  it('stays usable by the version before it', async () => {
    await upgrade();
    // The columns that version writes.
    await run([
      series(101, '2026-01-05', null),
      visit(201, '2026-02-02', PRIYA),
      offer(301, 201, PRIYA, 'confirmed'),
      callOff(401, 201, '2026-01-09T10:00:00Z'),
      `UPDATE visits SET caregiver_id = NULL, assigned_as = NULL WHERE id = '${id(201)}'`,
    ]);
    expect(await upgrade()).toEqual([]);
  });

  it('keeps corrections whole, parts within one agency, and reasons for good', async () => {
    await run([visit(201, '2026-02-02', null), callOff(401, 201, '2026-01-09T10:00:00Z')]);
    await run([series(101, '2026-01-05', null), series(102, '2026-02-05', null)]);
    await upgrade();
    const refused = async (statement: string, code: string) =>
      expect(run([statement]), statement).rejects.toMatchObject({ code });
    await refused(`UPDATE call_offs SET corrected_at = now()`, '23514');
    await refused(`UPDATE visit_series SET root_id = id`, '23514');
    await refused(
      `UPDATE visit_series SET root_id = '${id(131)}' WHERE id = '${id(102)}'`,
      '23503',
    );
    const change = (agency: string, reason: string) =>
      `INSERT INTO visit_change_history (id, tenant_id, visit_id, reason, before, after, ${STAMPS})
        VALUES (gen_random_uuid(), '${agency}', '${id(201)}', '${reason}', '{}', '{}', ${stamp()})`;
    await refused(change(B, 'x'), '23503');
    await refused(change(A, ' '), '23514');
    await run([change(A, 'Asked for')]);
    for (const statement of [
      `UPDATE visit_change_history SET reason = 'y'`,
      'DELETE FROM visit_change_history',
      'TRUNCATE visit_change_history',
    ]) {
      await expect(run([statement]), statement).rejects.toThrow(/append-only/);
    }
  });
});
