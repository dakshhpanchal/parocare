import { OUTBOX_POLL_INTERVAL_MS } from './config/constants.js';
import { createAppDatabase, buildProductionApp, loadEnv } from './composition-root.js';
import { countStaleDeliveries } from './database/upgrade-check.js';
import { startWhenClear } from './outbox-gate.js';
import { PinoLogger } from './shared/logging/pino-logger.js';

const MAIL_REVIEW_RETRY_MS = 60_000;

const env = loadEnv();
const database = createAppDatabase(env);
const { app, outboxWorker } = await buildProductionApp(env, database);

let closing = false;
let backgroundWork: ReturnType<typeof startWhenClear> | undefined;

async function shutdown(signal: string): Promise<void> {
  if (closing) {
    return;
  }
  closing = true;
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await backgroundWork?.stop();
  await outboxWorker.stop();
  await database.close();
}

function handleSignal(signal: string): void {
  void shutdown(signal)
    .then(() => process.exit(0))
    .catch((error: unknown) => {
      app.log.error({ err: error, signal }, 'shutdown failed');
      process.exit(1);
    });
}

// Left to itself, Node prints the whole error, query parameters included.
process.on('uncaughtException', (error: unknown) => {
  app.log.fatal({ err: error }, 'uncaught error');
  process.exit(1);
});
process.once('SIGINT', () => handleSignal('SIGINT'));
process.once('SIGTERM', () => handleSignal('SIGTERM'));

await app.listen({ host: env.HOST, port: env.PORT });
if (!closing) {
  backgroundWork = startWhenClear({
    countStale: () => countStaleDeliveries(database.db),
    start: () => outboxWorker.start(OUTBOX_POLL_INTERVAL_MS),
    logger: new PinoLogger(app.log),
    retryMs: MAIL_REVIEW_RETRY_MS,
  });
}
