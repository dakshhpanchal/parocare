import { authorize } from '../../../shared/application/records.js';
import { Permission as P } from '../../../shared/auth/permissions.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import type { AgencyClock } from '../../../shared/time/agency-clock.js';
import type { AuditTrailRepository } from '../domain/audit-trail.js';

export type AuditQuery = {
  page: number;
  pageSize: number;
  actorId?: string;
  entityType?: string;
  /** Agency dates, both included. */
  from?: string;
  to?: string;
};

const VERBS: Record<string, string> = {
  created: 'Added',
  updated: 'Changed',
  deleted: 'Removed',
  started: 'Started',
  ended: 'Ended',
  viewed: 'Opened',
  provisioned: 'Agency set up',
  accepted: 'Accepted',
  corrected: 'Corrected',
};

/** "caregivers.credential.updated" as "Changed"; "skillReplaced" as "Skill replaced". */
function verb(action: string): string {
  const last = action.slice(action.lastIndexOf('.') + 1);
  const words = last
    .replace(/([A-Z])/g, ' $1')
    .toLowerCase()
    .trim();
  return VERBS[last] ?? `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

function thing(entityType: string): string {
  const words = entityType.replace(/([A-Z])/g, ' $1').trim();
  return `${words.charAt(0).toUpperCase()}${words.slice(1).toLowerCase()}`;
}

function nextDay(date: string): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

/** What the owner sees of the agency's audit trail: who did what, and when. */
export class AuditReader {
  constructor(
    private readonly trail: AuditTrailRepository,
    private readonly clock: AgencyClock,
  ) {}

  async list(actor: ActorContext, query: AuditQuery) {
    authorize(actor, P.agency.audit.read);
    const { tenantId } = actor;
    const result = await this.trail.page(tenantId, {
      page: query.page,
      pageSize: query.pageSize,
      ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(query.entityType ? { entityType: query.entityType } : {}),
      ...(query.from
        ? { from: await this.clock.toInstant(tenantId, { date: query.from, minute: 0 }) }
        : {}),
      ...(query.to
        ? { before: await this.clock.toInstant(tenantId, { date: nextDay(query.to), minute: 0 }) }
        : {}),
    });
    const items = await Promise.all(
      result.items.map(async (row) => ({
        id: row.id,
        at: await this.clock.text(tenantId, row.occurredAt),
        actorId: row.actorId,
        actorName: row.actorName ?? 'Someone no longer here',
        action: verb(row.action),
        entityType: row.entityType,
        what: thing(row.entityType),
        entityId: row.entityId,
        /** Which fields changed, when the entry says so. Never their values. */
        fields: Array.isArray(row.details.changed)
          ? (row.details.changed as unknown[]).map(String)
          : [],
      })),
    );
    return { items, totalItems: result.totalItems };
  }

  /** The kinds of record the trail mentions, for a filter. */
  async kinds(actor: ActorContext): Promise<Array<{ value: string; label: string }>> {
    authorize(actor, P.agency.audit.read);
    return (await this.trail.entityTypes(actor.tenantId))
      .map((value) => ({ value, label: thing(value) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }
}
