import { eq } from 'drizzle-orm';

import { agenciesTable } from './agencies.table.js';
import type { DatabaseContext } from './transaction.js';

/**
 * Holds an agency's row until the unit of work ends, to number things in order. Call it before
 * locking any other record. The weaker lock still takes turns with other holders, but lets
 * unrelated writes check their reference to the agency.
 */
export function lockAgency(database: DatabaseContext) {
  return async (tenantId: string): Promise<void> => {
    await database
      .current()
      .select({ id: agenciesTable.id })
      .from(agenciesTable)
      .where(eq(agenciesTable.id, tenantId))
      .for('no key update');
  };
}
