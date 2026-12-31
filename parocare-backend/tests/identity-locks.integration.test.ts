import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { DrizzleAccountRepository } from '../src/modules/identity/infrastructure/drizzle-account-repository.js';
import {
  DrizzleAgencyRepository,
  DrizzleOneTimeTokenRepository,
} from '../src/modules/identity/infrastructure/drizzle-repositories.js';
import { DrizzleDeliveryRepository } from '../src/modules/notifications/infrastructure/drizzle-repositories.js';
import { createHarness, engines, PASSWORD, type Harness } from './harness.js';

// Both row locks must be held before either transaction requests the other row.
// There are no timing assumptions about the order PostgreSQL schedules each query.
function barrier() {
  let arrive!: () => void;
  const ready = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  return { arrive, ready };
}

async function waitUntilBlocked(h: Harness) {
  await expect
    .poll(
      () => h.count('pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))'),
      { timeout: 3000 },
    )
    .toBeGreaterThan(0);
}

describe.each(engines)('identity lock ordering on $engine', ({ concurrent, open }) => {
  it.runIf(concurrent)(
    'can enqueue a sign-in code while staff wait to update its account',
    async () => {
      const h = await createHarness(open, {}, undefined, { emailLoginCodes: true });
      try {
        const email = 'owner@locking.test';
        const { agencyId, ownerId } = await h.identity.provisioning.createAgency({
          agencyName: 'Lock ordering',
          ownerName: 'Owner',
          ownerEmail: email,
          password: PASSWORD,
        });
        const agency = barrier();
        const user = barrier();
        const login = h.context.run(async () => {
          await new DrizzleAccountRepository(h.context).holdPassword(ownerId);
          user.arrive();
          await agency.ready;
          await h.identity.auth.login({ email, password: PASSWORD }, 'login');
        });
        const staff = h.context.run(async () => {
          await new DrizzleAgencyRepository(h.context).lock(agencyId);
          agency.arrive();
          await user.ready;
          await h.context
            .current()
            .execute(sql`update users set updated_at = updated_at where id = ${ownerId}`);
        });
        const results = await Promise.allSettled([login, staff]);
        expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
      } finally {
        await h.close();
      }
    },
  );

  it.runIf(concurrent)(
    'can announce activation while staff wait to invalidate its token',
    async () => {
      const h = await createHarness(open);
      try {
        const owner = await h.agency('locking');
        const email = 'invite@locking.test';
        const id = (await h.invite(owner, email, ['scheduler'])).json().data.id;
        await h.worker.drain();
        const agency = barrier();
        const link = barrier();
        const activation = h.context.run(async () => {
          await h.context
            .current()
            .execute(sql`select id from one_time_tokens where user_id = ${id} for update`);
          link.arrive();
          await agency.ready;
          await h.identity.auth.activate(
            { token: h.mailer.tokenFor(email), name: 'Invitee', password: PASSWORD },
            'activate',
          );
        });
        const staff = h.context.run(async () => {
          await new DrizzleAgencyRepository(h.context).lock(owner.tenantId);
          agency.arrive();
          await link.ready;
          await new DrizzleOneTimeTokenRepository(h.context).cancelAll(id, h.clock.now());
        });
        const results = await Promise.allSettled([activation, staff]);
        expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
      } finally {
        await h.close();
      }
    },
  );

  it.runIf(concurrent)(
    'invalidates a reset link being stored while deactivation waits for its delivery',
    async () => {
      const h = await createHarness(open);
      try {
        const owner = await h.agency('inflight');
        const actor = {
          ...(await h.identity.auth.authenticate(owner.token)),
          requestId: 'lifecycle',
        };
        const email = 'staff@inflight.test';
        const staff = await h.join(owner, email, ['scheduler']);
        await h.worker.drain();
        await h.identity.auth.requestPasswordReset(email);
        const pending = await h.context.current().query.emailDeliveries.findFirst({
          where: (row, { eq }) => eq(row.status, 'pending'),
        });
        if (!pending) throw new Error('Expected a queued reset');
        const stored = barrier();
        const deactivate = stored.ready.then(() =>
          h.identity.accounts.deactivate(actor, staff.id, { version: 2 }),
        );
        const written = h.context.run(async () => {
          // Keep the new token uncommitted until the account transaction is
          // waiting on our delivery row. The next statement must then see it.
          const deliver = await h.notifications.sender.prepare(pending.id);
          stored.arrive();
          await waitUntilBlocked(h);
          return deliver;
        });
        const [deliver] = await Promise.all([written, deactivate]);
        const record = await deliver?.();
        await h.context.run(async () => record?.());
        const token = h.mailer.tokenFor(email);
        await h.identity.accounts.reactivate(actor, staff.id, { version: 3 });
        const reset = await h.post('/api/v1/auth/password/reset', { token, password: PASSWORD });
        expect(reset.statusCode).toBe(422);
      } finally {
        await h.close();
      }
    },
  );

  it.runIf(concurrent)(
    'serializes code delivery with a resend and a new login before locking the challenge',
    async () => {
      const h = await createHarness(open, {}, undefined, { emailLoginCodes: true });
      try {
        const email = 'owner@challenge.test';
        await h.identity.provisioning.createAgency({
          agencyName: 'Challenge',
          ownerName: 'Owner',
          ownerEmail: email,
          password: PASSWORD,
        });
        const login = () => h.identity.auth.login({ email, password: PASSWORD }, 'login');
        const first = await login();
        if (!('challenge' in first)) throw new Error('Expected a sign-in challenge');
        for (const action of ['resend', 'login']) {
          const pending = await h.context.current().query.emailDeliveries.findFirst({
            where: (row, { eq }) => eq(row.status, 'pending'),
          });
          if (!pending) throw new Error('Expected a queued code');
          const held = barrier();
          const request = held.ready.then(async () => {
            if (action === 'resend') await h.identity.auth.resendCode(first.challenge);
            else await login();
          });
          const worker = h.context.run(async () => {
            await new DrizzleDeliveryRepository(h.context).findForUpdate(pending.id);
            held.arrive();
            await waitUntilBlocked(h);
            return h.notifications.sender.prepare(pending.id);
          });
          const [asked, deliver] = await Promise.allSettled([request, worker]);
          expect([asked.status, deliver.status]).toEqual(['fulfilled', 'fulfilled']);
          // The code goes out after the request replaced it, so its delivery stays cancelled.
          const record = deliver.status === 'fulfilled' ? await deliver.value?.() : undefined;
          await h.context.run(async () => record?.());
          expect(await h.count("email_deliveries where status = 'pending'")).toBe(1);
        }
        // A replaced challenge must not cancel or replace the new login's mail: only the two
        // deliveries replaced above are cancelled.
        await expect(h.identity.auth.resendCode(first.challenge)).rejects.toThrow();
        expect(await h.count("email_deliveries where status = 'cancelled'")).toBe(2);
        expect(await h.count("email_deliveries where status = 'pending'")).toBe(1);
        await h.worker.drain();
        expect(h.mailer.sent).toHaveLength(3);
      } finally {
        await h.close();
      }
    },
  );
});
