import { BusyError } from '../errors/domain-error.js';

const ATTEMPTS = 3;

/**
 * Tries a whole unit of work again when the database ended it to let another one through.
 * Everything it did was undone first, so the work must keep no state of its own outside it.
 */
export async function retryWhenBusy<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof BusyError) || attempt === ATTEMPTS) {
        throw error;
      }
    }
  }
}
