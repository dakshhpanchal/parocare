import { OUTBOX_POLL_INTERVAL_MS } from './config/constants.js';
import { createAppDatabase, buildProductionApp, loadEnv } from './composition-root.js';

const env = loadEnv();
const database = createAppDatabase(env);
const { app, outboxWorker } = await buildProductionApp(env, database);

let closing = false;

async function shutdown(signal: string): Promise<void> {
  if (closing) {
    return;
  }
  closing = true;
  app.log.info({ signal }, 'shutting down');
  await app.close();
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

process.once('SIGINT', () => handleSignal('SIGINT'));
process.once('SIGTERM', () => handleSignal('SIGTERM'));

await app.listen({ host: env.HOST, port: env.PORT });
outboxWorker.start(OUTBOX_POLL_INTERVAL_MS);
