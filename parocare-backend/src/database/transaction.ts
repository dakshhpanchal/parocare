import { AsyncLocalStorage } from 'node:async_hooks';

import { BusyError } from '../shared/errors/domain-error.js';
import type { UnitOfWork } from '../shared/persistence/unit-of-work.js';
import { isLockConflict } from './postgres-errors.js';
import type { AppDatabase } from './schema.js';

/** Hands DAOs the open transaction, if any, without passing it through use cases. */
export class DatabaseContext implements UnitOfWork {
  private readonly transaction = new AsyncLocalStorage<AppDatabase>();

  constructor(private readonly root: AppDatabase) {}

  current(): AppDatabase {
    return this.transaction.getStore() ?? this.root;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    const outermost = this.transaction.getStore() === undefined;
    try {
      // On a transaction, Drizzle's transaction() creates a savepoint.
      return await this.current().transaction((tx) =>
        this.transaction.run(tx as unknown as AppDatabase, work),
      );
    } catch (error) {
      // Everything was rolled back, so the whole of it can safely be tried again.
      if (outermost && isLockConflict(error)) {
        throw new BusyError({ cause: error });
      }
      throw error;
    }
  }
}
