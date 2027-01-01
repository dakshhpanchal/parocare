import { sql } from 'drizzle-orm';

import { DrizzleRecordStore } from '../../database/drizzle-record-store.js';
import type { DatabaseContext } from '../../database/transaction.js';
import type {
  AuthorizeSensitive,
  CallOffLookup,
  CaregiverLookup,
  ClientLookup,
  Reachable,
  StaffNames,
  TravelLookup,
} from '../../shared/application/ports.js';
import type { Records } from '../../shared/application/records.js';
import type { Notifier } from '../../shared/notifications/ports.js';
import type { Outbox } from '../../shared/outbox/outbox.js';
import type { OutboxHandler, OutboxHandlers } from '../../shared/outbox/outbox-worker.js';
import type { AgencyClock } from '../../shared/time/agency-clock.js';
import type { CoverOwnerFor, VisitListener } from './application/ports.js';
import { SchedulingService } from './application/scheduling-service.js';
import { EXTEND_SERIES, SeriesGenerator } from './application/series-generator.js';
import { VisitEditor } from './application/visit-editor.js';
import { VisitNotices } from './application/visit-notices.js';
import type { Visit, VisitChangeEntry, VisitSeries } from './domain/visit.js';
import { visitChangesTable, visitSeriesTable, visitsTable } from './infrastructure/tables.js';

export function createSchedulingModule(deps: {
  database: DatabaseContext;
  records: Records;
  authorizeSensitive: AuthorizeSensitive;
  clients: ClientLookup;
  caregivers: CaregiverLookup;
  travel: TravelLookup;
  clock: AgencyClock;
  notifier: Notifier;
  outbox: Outbox;
  /** Looked up when used, because coverage is built after this module. */
  listener: () => VisitListener;
  coverOwnerFor: CoverOwnerFor;
  callOffs: () => CallOffLookup;
  staffNames: StaffNames;
  reachable: Reachable;
}) {
  const { database, records, clients, caregivers, clock } = deps;
  const visits = {
    store: new DrizzleRecordStore<Visit>(database, visitsTable, 'Visit'),
    label: 'Visit',
    audit: 'scheduling.visit',
  };
  const series = {
    store: new DrizzleRecordStore<VisitSeries>(database, visitSeriesTable, 'Series'),
    label: 'Series',
    audit: 'scheduling.series',
  };
  const changes = {
    store: new DrizzleRecordStore<VisitChangeEntry>(database, visitChangesTable, 'Visit change'),
    label: 'Visit change',
    audit: 'scheduling.visitChange',
  };
  const notices = new VisitNotices(deps.notifier, caregivers, deps.reachable, clients);
  const editor = new VisitEditor(
    visits,
    records,
    clients,
    caregivers,
    deps.travel,
    clock,
    notices,
    deps.listener,
    deps.coverOwnerFor,
    deps.callOffs,
    changes,
  );
  const generator = new SeriesGenerator(series, editor, records, clock, deps.outbox);
  const scheduling = new SchedulingService(
    editor,
    series,
    generator,
    notices,
    records,
    clients,
    caregivers,
    clock,
    deps.authorizeSensitive,
    deps.staffNames,
    async (tenantId, ids) => {
      if (!ids.length) return new Map();
      const rows = await database
        .current()
        .select({
          id: sql<string>`visit_id`,
          minutes: sql<number>`round(extract(epoch from upper(slot)-lower(slot))/60)::integer`,
        })
        .from(
          sql`(
          SELECT tenant_id, visit_id, slot FROM visit_booking_intervals
          UNION ALL
          SELECT tenant_id, visit_id, slot FROM missed_open_visit_intervals
        ) AS historical`,
        )
        .where(sql`tenant_id=${tenantId} and visit_id in ${ids} and not isempty(slot)`);
      return new Map(rows.map((row) => [row.id, row.minutes]));
    },
  );
  const outboxHandlers: OutboxHandlers = new Map<string, readonly OutboxHandler[]>([
    [
      EXTEND_SERIES,
      [(event) => scheduling.extendSeries(event.tenantId, String(event.payload.seriesId))],
    ],
  ]);
  return { scheduling, outboxHandlers };
}

export type SchedulingModule = ReturnType<typeof createSchedulingModule>;
