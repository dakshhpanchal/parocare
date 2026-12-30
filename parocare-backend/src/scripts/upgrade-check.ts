/**
 * Run between stopping the old API and starting the new one; deploy/scripts/deploy.sh does.
 * Prints counts only, never names, addresses or links.
 *
 *   node dist/scripts/upgrade-check.js                     reads only; exit code 3 means review first
 *   node dist/scripts/upgrade-check.js --expire-stale      cancels stale mail and ends stale links
 *   node dist/scripts/upgrade-check.js --expire-all-links  the same, and ends every unused link
 *   node dist/scripts/upgrade-check.js --remove-old-errors clears error text stored by old versions
 */
import { parseArgs } from 'node:util';

import { sql } from 'drizzle-orm';

import { loadDatabaseEnv } from '../config/env.js';
import { createDatabase } from '../database/client.js';
import {
  expireStaleMail,
  inspectUpgrade,
  needsReview,
  removeOldErrors,
} from '../database/upgrade-check.js';

const { values } = parseArgs({
  options: {
    'expire-stale': { type: 'boolean', default: false },
    'expire-all-links': { type: 'boolean', default: false },
    'remove-old-errors': { type: 'boolean', default: false },
  },
});

const database = createDatabase(loadDatabaseEnv());
try {
  const { db } = database;
  const [found] = await db.execute<{ ready: boolean }>(
    sql`select to_regclass('email_deliveries') is not null as ready`,
  );
  if (!found?.ready) {
    console.log('This database has no email queue yet: nothing to check.');
  } else {
    const now = new Date();
    if (values['expire-stale'] || values['expire-all-links']) {
      const done = await expireStaleMail(db, now, values['expire-all-links']);
      console.log(`Cancelled ${done.deliveries} queued emails and ended ${done.links} links.`);
    }
    if (values['remove-old-errors']) {
      console.log(`Cleared ${await removeOldErrors(db)} stored errors.`);
    }
    const findings = await inspectUpgrade(db, now);
    console.log(JSON.stringify(findings, null, 2));
    if (needsReview(findings)) {
      console.log('Review needed before the new version may start. See deploy/UPGRADE_STEP_2.md.');
      process.exitCode = 3;
    }
  }
} finally {
  await database.close();
}
