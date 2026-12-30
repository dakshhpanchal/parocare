import { errorCode } from './shared/logging/error-code.js';
import type { Logger } from './shared/logging/logger.js';

/**
 * Starts background work only once no stale authentication mail is queued, however the server
 * was started. Until then the API answers normally, and this looks again after each wait.
 */
export function startWhenClear(options: {
  countStale: () => Promise<number>;
  start: () => void;
  logger: Logger;
  retryMs: number;
}): { stop: () => Promise<void> } {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let checking = Promise.resolve();

  const check = async (): Promise<void> => {
    try {
      const staleDeliveries = await options.countStale();
      if (stopped) return;
      if (staleDeliveries === 0) {
        options.start();
        return;
      }
      options.logger.error('background work is waiting for a mail review', { staleDeliveries });
    } catch (error) {
      if (stopped) return;
      options.logger.error('the queued mail could not be checked', { error: errorCode(error) });
    }
    timer = setTimeout(() => (checking = check()), options.retryMs);
  };
  checking = check();
  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await checking;
    },
  };
}
