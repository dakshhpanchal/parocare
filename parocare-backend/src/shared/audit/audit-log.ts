/**
 * Stands in for a tenant on records about Parocare operators, who belong to no agency. No
 * agency has this id, so nothing read for an agency ever includes them.
 */
export const PLATFORM_TENANT_ID = '00000000-0000-0000-0000-000000000000';

export type AuditEntry = {
  tenantId: string;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  requestId: string;
  occurredAt: Date;
  /** Identifiers and changed field names only. Never secrets or personal data. */
  details?: Record<string, unknown>;
};

export interface AuditLog {
  record(entry: AuditEntry): Promise<void>;
}
