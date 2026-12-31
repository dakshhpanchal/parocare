import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import postgres from 'postgres';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  applyMigrations,
  listMigrationFiles,
  migrationsDirectory,
  upgradeDatabase,
  type MigrationClient,
} from '../src/database/migrate.js';

type Row = Record<string, unknown>;
type Database = {
  client: MigrationClient;
  rows(query: string): Promise<Row[]>;
  close(): Promise<void>;
};

async function pglite(): Promise<Database> {
  const database = new PGlite({ extensions: { btree_gist } });
  const clientFor = (connection: Pick<PGlite, 'query' | 'exec'>): MigrationClient => ({
    unsafe: async (query, parameters) =>
      parameters
        ? (await connection.query<{ id: string }>(query, [...parameters])).rows
        : (((await connection.exec(query)).at(-1)?.rows ?? []) as Array<{ id: string }>),
    begin: (callback) => database.transaction((tx) => callback(clientFor(tx))),
  });
  return {
    client: clientFor(database),
    rows: async (query) => (await database.query<Row>(query)).rows,
    close: () => database.close(),
  };
}

/** The client `migrate-cli.ts` uses, in a throwaway schema. */
async function server(url: string): Promise<Database> {
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  const sql = postgres(url, {
    max: 1,
    onnotice: () => undefined,
    connection: { search_path: `${name}, public` },
  });
  await sql.unsafe(
    `CREATE EXTENSION IF NOT EXISTS btree_gist SCHEMA public; CREATE SCHEMA ${name}`,
  );
  const clientFor = (connection: postgres.Sql): MigrationClient => ({
    unsafe: (query, parameters) =>
      connection.unsafe(query, parameters as postgres.ParameterOrJSON<never>[] | undefined),
    begin: (callback) =>
      sql.begin((tx) => callback(clientFor(tx as unknown as postgres.Sql))) as never,
  });
  return {
    client: clientFor(sql),
    rows: async (query) => [...(await sql.unsafe(query))] as Row[],
    close: async () => {
      await sql.unsafe(`DROP SCHEMA ${name} CASCADE`);
      await sql.end({ timeout: 5 });
    },
  };
}

const url = process.env.TEST_DATABASE_URL;
const engines = [
  { engine: 'PGlite', open: pglite },
  ...(url ? [{ engine: 'PostgreSQL', open: () => server(url) }] : []),
];

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AGENCY = id(1);
const [WEST, EAST] = [id(11), id(12)];
const [CLIENT, IN_WEST, IN_EAST] = [id(21), id(22), id(23)];
const [ASHA, BEN] = [id(31), id(32)];
const STAMP = `'2026-01-01', '2026-01-01', '${AGENCY}', '${AGENCY}'`;
const STAMPS = 'created_at, updated_at, created_by, updated_by';

type Paid = readonly [caregiver: string, engagement: 'employee' | 'contractor', minutes: number];

/** Every period has a clocked morning in West, then one in East, for each person paid. */
const PERIODS: Array<{
  key: string;
  startsOn: string;
  status: 'submitted' | 'approved';
  paid: Paid[];
}> = [
  { key: 'submitted', startsOn: '2026-01-05', status: 'submitted', paid: [[ASHA, 'employee', 0]] },
  {
    key: 'same',
    startsOn: '2026-01-12',
    status: 'approved',
    paid: [
      [ASHA, 'employee', 30],
      [BEN, 'contractor', 30],
    ],
  },
  // The same total as the drives, but not for the same people.
  {
    key: 'offsetPeople',
    startsOn: '2026-01-19',
    status: 'approved',
    paid: [
      [ASHA, 'employee', 40],
      [BEN, 'contractor', 20],
    ],
  },
  // One person with both kinds of work: the total is right, the split is not.
  {
    key: 'offsetEngagements',
    startsOn: '2026-01-26',
    status: 'approved',
    paid: [
      [ASHA, 'employee', 45],
      [ASHA, 'contractor', 15],
    ],
  },
  // From before travel was paid at all.
  { key: 'neverPaid', startsOn: '2026-02-02', status: 'approved', paid: [[ASHA, 'employee', 0]] },
];

/** Rows as an older version of the API left them. */
function populate(): string {
  let next = 1000;
  const statements = [
    `INSERT INTO agencies (id, name, status, created_at, updated_at, normal_travel_minutes)
      VALUES ('${AGENCY}', 'A', 'active', now(), now(), 15)`,
    `INSERT INTO service_areas (id, tenant_id, name, ${STAMPS})
      VALUES ('${WEST}', '${AGENCY}', 'West', ${STAMP}), ('${EAST}', '${AGENCY}', 'East', ${STAMP})`,
    `INSERT INTO area_travel (id, tenant_id, first_area_id, second_area_id, minutes, ${STAMPS})
      VALUES ('${id(13)}', '${AGENCY}', '${WEST}', '${EAST}', 30, ${STAMP})`,
    `INSERT INTO clients (id, tenant_id, name, status, ${STAMPS})
      VALUES ('${CLIENT}', '${AGENCY}', 'C', 'active', ${STAMP})`,
    ...[
      [IN_WEST, WEST],
      [IN_EAST, EAST],
    ].map(
      ([location, area], index) => `INSERT INTO client_locations (id, tenant_id, client_id, label,
        address_line1, city, province, postal_code, is_primary, area_id, ${STAMPS})
      VALUES ('${location}', '${AGENCY}', '${CLIENT}', 'L${index}', '1 Oak', 'Vancouver', 'BC',
        'V6H 1C1', ${index === 0}, '${area}', ${STAMP})`,
    ),
    ...[ASHA, BEN].map(
      (person) => `INSERT INTO caregivers (id, tenant_id, name, status, skills, ${STAMPS})
      VALUES ('${person}', '${AGENCY}', 'P', 'active', '{}', ${STAMP})`,
    ),
  ];
  PERIODS.forEach(({ startsOn, status, paid }, index) => {
    const period = id(100 + index);
    const endsOn = new Date(Date.parse(startsOn) + 6 * 86_400_000).toISOString().slice(0, 10);
    statements.push(`INSERT INTO timesheet_periods (id, tenant_id, starts_on, ends_on, status,
        submitted_at, approved_at, ${STAMPS})
      VALUES ('${period}', '${AGENCY}', '${startsOn}', '${endsOn}', '${status}', '2026-03-01',
        ${status === 'approved' ? `'2026-03-02'` : 'NULL'}, ${STAMP})`);
    paid.forEach(([person, engagement, minutes], offset) => {
      const date = new Date(Date.parse(startsOn) + offset * 86_400_000).toISOString().slice(0, 10);
      for (const [location, hour] of [
        [IN_WEST, 9],
        [IN_EAST, 11],
      ] as const) {
        const visit = id((next += 1));
        statements.push(`INSERT INTO visits (id, tenant_id, client_id, location_id, is_exception,
            date, start_minute, end_minute, status, override_codes, caregiver_id, assigned_as, ${STAMPS})
          VALUES ('${visit}', '${AGENCY}', '${CLIENT}', '${location}', false, '${date}',
            ${hour * 60}, ${hour * 60 + 60}, 'completed', '{}', '${person}', '${engagement}', ${STAMP})`);
        for (const [type, at] of [
          ['in', hour],
          ['out', hour + 1],
        ] as const) {
          statements.push(`INSERT INTO clock_events (id, tenant_id, visit_id, caregiver_id, type,
              occurred_at, scheduled_date, scheduled_start_minute, scheduled_end_minute, ${STAMPS})
            VALUES ('${id((next += 1))}', '${AGENCY}', '${visit}', '${person}', '${type}',
              '${date} ${at}:00Z', '${date}', ${hour * 60}, ${hour * 60 + 60}, ${STAMP})`);
        }
      }
      if (status === 'approved') {
        statements.push(`INSERT INTO timesheet_lines (id, tenant_id, period_id, caregiver_id,
            engagement, visits, scheduled_minutes, actual_minutes, payable_minutes, travel_minutes,
            pay_rate_cents, pay_cents, ${STAMPS})
          VALUES ('${id((next += 1))}', '${AGENCY}', '${period}', '${person}', '${engagement}', 2,
            120, 120, 120, ${minutes}, 3000, ${6000 + minutes * 50}, ${STAMP})`);
      }
    });
  });
  return statements.join(';\n');
}

describe.each(engines)('upgrading a database with old pay periods on $engine', ({ open }) => {
  let db: Database;
  let old: string;
  const now = new Date('2026-03-10T00:00:00Z');
  const upgrade = () => upgradeDatabase(db.client, migrationsDirectory(), now);
  const checks = async () =>
    Object.fromEntries(
      (await db.rows('SELECT id, travel_check, normal_travel_minutes FROM timesheet_periods')).map(
        (row) => [
          PERIODS[Number(String(row.id).slice(-3)) - 100]!.key,
          [row.travel_check, row.normal_travel_minutes],
        ],
      ),
    );
  const untouched = async () => [
    await db.rows('SELECT * FROM timesheet_lines ORDER BY id'),
    // Without the column a later migration adds.
    await db.rows("SELECT to_jsonb(visits) - 'cover_owner_id' AS visit FROM visits ORDER BY id"),
    await db.rows(`SELECT id, status, submitted_at, approved_at, version, updated_at
      FROM timesheet_periods ORDER BY id`),
  ];

  /** The schema of the last version without stored travel, put there by the runner itself. */
  beforeEach(async () => {
    db = await open();
    old = await mkdtemp(path.join(tmpdir(), 'paro-care-upgrade-'));
    for (const file of (await listMigrationFiles(migrationsDirectory())).slice(0, 18)) {
      await copyFile(file.path, path.join(old, file.name));
    }
    await applyMigrations(db.client, old, now);
    await db.client.unsafe(populate());
  }, 60_000);
  afterEach(async () => {
    await db.close();
    await rm(old, { recursive: true });
  });

  it('matches or flags every approved period and changes nothing that was paid', async () => {
    const before = await untouched();
    const { applied, travel } = await upgrade();
    expect(applied).toEqual([
      '0019_submitted_travel.sql',
      '0020_check_submitted_travel.sql',
      '0021_client_history_credentials_skills.sql',
      '0022_scheduling_coverage.sql',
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
    expect(travel).toEqual({ kept: 1, matched: 1, flagged: 3, waiting: 3 });
    expect(await checks()).toEqual({
      submitted: [null, 15],
      same: ['matched', 15],
      offsetPeople: ['review', null],
      offsetEngagements: ['review', null],
      neverPaid: ['review', null],
    });
    // No estimate is kept for a period that did not match.
    expect(
      await db.rows(`SELECT id FROM timesheet_periods
        WHERE (travel_check = 'review') = (travel_by_visit IS NOT NULL)`),
    ).toEqual([]);
    expect(await untouched()).toEqual(before);
    // The next start finds nothing new to do.
    expect(await upgrade()).toEqual({
      applied: [],
      travel: { kept: 0, matched: 0, flagged: 0, waiting: 3 },
    });
  });

  it('names each caregiver and engagement that differs, also when totals agree', async () => {
    await upgrade();
    const found = await db.rows(`
      SELECT period.starts_on::text AS starts_on, compared.*
      FROM timesheet_periods period
      CROSS JOIN LATERAL timesheet_travel_comparison(period.id) compared
      WHERE period.travel_check = 'review' AND period.deleted_at IS NULL
        AND compared.paid_minutes <> compared.calculated_minutes
      ORDER BY 1, 2, 3`);
    expect(found.map((row) => Object.values(row))).toEqual([
      ['2026-01-19', ASHA, 'employee', 40, 30],
      ['2026-01-19', BEN, 'contractor', 20, 30],
      ['2026-01-26', ASHA, 'contractor', 15, 30],
      ['2026-01-26', ASHA, 'employee', 45, 30],
      ['2026-02-02', ASHA, 'employee', 0, 30],
    ]);
  });

  it('flags a matching period when normal travel was changed after its approval', async () => {
    await db.client.unsafe(`INSERT INTO audit_log
      (id, tenant_id, actor_id, action, entity_type, entity_id, request_id, details, occurred_at)
      VALUES ('${id(900)}', '${AGENCY}', '${AGENCY}', 'agency.settings.updated', 'agency',
        '${AGENCY}', 'r', '{"changed": ["normalTravelMinutes"]}', '2026-03-05')`);
    await upgrade();
    expect((await checks()).same).toEqual(['review', null]);
  });

  it('compares again after an older version was used, without replacing what is stored', async () => {
    await upgrade();
    const stored = () =>
      db.rows(`SELECT travel_by_visit, normal_travel_minutes FROM timesheet_periods
        WHERE id = '${id(100)}'`);
    const kept = await stored();
    // The older version runs its own migrator, then approves at a drive time of 50.
    expect(await applyMigrations(db.client, old, now)).toEqual([]);
    await db.client.unsafe(`
      UPDATE area_travel SET minutes = 50;
      UPDATE timesheet_periods SET status = 'approved', approved_at = '2026-03-08'
        WHERE id = '${id(100)}';
      INSERT INTO timesheet_lines (id, tenant_id, period_id, caregiver_id, engagement, visits,
          scheduled_minutes, actual_minutes, payable_minutes, travel_minutes, ${STAMPS})
        VALUES ('${id(901)}', '${AGENCY}', '${id(100)}', '${ASHA}', 'employee', 2, 120, 120, 120, 50,
          ${STAMP})`);
    const { travel } = await upgrade();
    expect(travel).toEqual({ kept: 0, matched: 0, flagged: 1, waiting: 4 });
    expect((await checks()).submitted).toEqual(['review', 15]);
    expect((await checks()).same).toEqual(['matched', 15]);
    expect(await stored()).toEqual(kept);
  });

  it('settles nothing when the comparison fails halfway', async () => {
    await applyMigrations(db.client, migrationsDirectory(), now);
    // Refuses the last step, after submitted periods were kept and others flagged.
    await db.client.unsafe(`ALTER TABLE timesheet_periods ADD CONSTRAINT refuse_match
      CHECK (travel_check <> 'matched')`);
    await expect(upgrade()).rejects.toMatchObject({ code: '23514' });
    expect(new Set(Object.values(await checks()).map((row) => row.join()))).toEqual(new Set([',']));
    await db.client.unsafe('ALTER TABLE timesheet_periods DROP CONSTRAINT refuse_match');
    expect((await upgrade()).travel).toEqual({ kept: 1, matched: 1, flagged: 3, waiting: 3 });
  });
});
