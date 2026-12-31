/** One stored audit entry, with the name of whoever made it where it is known. */
export type AuditRow = {
  id: string;
  occurredAt: Date;
  actorId: string;
  actorName: string | null;
  action: string;
  entityType: string;
  entityId: string;
  details: Record<string, unknown>;
};

export type AuditFilter = {
  page: number;
  pageSize: number;
  actorId?: string;
  entityType?: string;
  /** Instants: from is included, before is not. */
  from?: Date;
  before?: Date;
};

export interface AuditTrailRepository {
  page(tenantId: string, filter: AuditFilter): Promise<{ items: AuditRow[]; totalItems: number }>;
  entityTypes(tenantId: string): Promise<string[]>;
}
