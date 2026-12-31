import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { DrizzleAgencyRepository } from '../src/modules/identity/infrastructure/drizzle-repositories.js';
import { createHarness, engines, type Harness, type SignedIn } from './harness.js';
import { CONTACT } from './samples.js';

function barrier() {
  let arrive!: () => void;
  const ready = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  return { arrive, ready };
}

describe.each(engines)('operational authorization on $engine', ({ open, concurrent }) => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness(open);
  });
  afterAll(() => h.close());

  type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  const send = (user: SignedIn, method: Method, path: string, payload?: object) =>
    h.app.inject({
      method,
      url: '/api/v1' + path,
      headers: user.headers,
      ...(payload ? { payload } : {}),
    });
  const post = (user: SignedIn, path: string, payload: object) => send(user, 'POST', path, payload);

  // Commit the demotion between the HTTP identity lookup and the command. This
  // exercises a specific interleaving on both engines, without timing sleeps.
  async function asDemotedAdmin(
    owner: SignedIn,
    path: string,
    payload?: object,
    method: Method = 'POST',
    role: 'scheduler' | 'caregiver' = 'scheduler',
  ) {
    const admin = await h.join(owner, `${crypto.randomUUID()}@office.test`, ['admin']);
    const actor = { ...(await h.identity.auth.authenticate(owner.token)), requestId: 'demotion' };
    const { version } = await h.identity.accounts.get(actor, admin.id);
    const authenticate = h.identity.auth.authenticate.bind(h.identity.auth);
    const spy = vi.spyOn(h.identity.auth, 'authenticate').mockImplementationOnce(async (token) => {
      const snapshot = await authenticate(token);
      await h.identity.accounts.setGrants(actor, admin.id, {
        version,
        roles: [role],
        extraPermissions: [],
      });
      return snapshot;
    });
    try {
      const response = await send(admin, method, path, payload);
      expect(spy).toHaveBeenCalledOnce();
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe('FORBIDDEN');
    } finally {
      spy.mockRestore();
    }
  }

  it.each(['approve', 'reopen'])('rechecks authority to %s a submitted period', async (action) => {
    const owner = await h.agency('period-' + action);
    const period = { startsOn: '2026-01-05', endsOn: '2026-01-18' };
    expect((await post(owner, '/timesheets/submit', period)).statusCode).toBe(200);
    const body = { ...period, version: 1 };
    const path = '/timesheets/' + action;
    await asDemotedAdmin(owner, path, body);
    expect((await post(owner, path, body)).statusCode).toBe(200);
  });

  it('rechecks authority to submit a period', async () => {
    const owner = await h.agency('period-submit');
    const period = { startsOn: '2026-01-05', endsOn: '2026-01-18' };
    await asDemotedAdmin(owner, '/timesheets/submit', period, 'POST', 'caregiver');
    expect((await post(owner, '/timesheets/submit', period)).statusCode).toBe(200);
  });

  const create = async (owner: SignedIn, path: string, body: object) => {
    const response = await post(owner, path, body);
    expect(response.statusCode, path + ': ' + response.body).toBeLessThan(300);
    return (response.json().data as { id: string }).id;
  };

  /** A visit that can only be assigned with an administrative override. */
  async function overrideBody(owner: SignedIn, label: string) {
    const clientId = await create(owner, '/clients', {
      name: 'Client',
      preferredName: null,
      dateOfBirth: null,
      serviceNotes: null,
      status: 'active',
      contact: CONTACT,
      location: {
        label: 'Home',
        addressLine1: '1 Oak',
        addressLine2: null,
        city: 'Vancouver',
        province: 'BC',
        postalCode: 'V6H 1C1',
        accessNotes: null,
      },
    });
    const places = await send(owner, 'GET', `/clients/${clientId}/locations`);
    const locationId = places.json().data[0].id as string;
    const caregiverId = await create(owner, '/caregivers', {
      name: 'Caregiver',
      email: `caregiver@${label}.test`,
      phone: '604-555-0110',
      status: 'active',
      skills: [],
      preferredWeeklyMinutes: null,
    });
    await create(owner, `/caregivers/${caregiverId}/engagements`, {
      type: 'employee',
      startsOn: '2026-01-01',
      endsOn: null,
    });
    await create(owner, '/credential-types', { name: 'First aid', mandatory: true });
    return {
      clientId,
      locationId,
      caregiverId,
      date: '2026-02-02',
      startMinute: 540,
      endMinute: 660,
      service: 'Personal care',
      instructions: null,
      overrideReason: 'Renewal scheduled',
    };
  }

  it('rechecks an override even when the user still has ordinary scheduling authority', async () => {
    const owner = await h.agency('override-race');
    const body = await overrideBody(owner, 'override-race');
    await asDemotedAdmin(owner, '/schedule/visits', body);
    await create(owner, '/schedule/visits', body);
  });

  it('rechecks authority to change agency settings', async () => {
    const owner = await h.agency('settings-race');
    const read = async () =>
      (await h.app.inject({ url: '/api/v1/agency/settings', headers: owner.headers })).json().data;
    const before = await read();
    const body = { ...before, visitToleranceMinutes: before.visitToleranceMinutes + 1 };
    await asDemotedAdmin(owner, '/agency/settings', body, 'PUT');
    expect(await read()).toEqual(before);
    expect((await send(owner, 'PUT', '/agency/settings', body)).statusCode).toBe(200);
  });

  it('rechecks authority for every change to areas and their travel times', async () => {
    const owner = await h.agency('area-race');
    const north = await create(owner, '/agency/areas', { name: 'North' });
    const south = await create(owner, '/agency/areas', { name: 'South' });
    const travel = { fromAreaId: north, toAreaId: south, minutes: 20 };
    await asDemotedAdmin(owner, '/agency/areas', { name: 'East' });
    await asDemotedAdmin(owner, `/agency/areas/${north}`, { name: 'Up', version: 1 }, 'PATCH');
    await asDemotedAdmin(owner, '/agency/travel', travel, 'PUT');
    const impact = await h.app.inject({
      url: `/api/v1/agency/areas/${south}/impact`,
      headers: owner.headers,
    });
    const remove = `/agency/areas/${south}?confirmed=${impact.json().data.token}`;
    await asDemotedAdmin(owner, remove, undefined, 'DELETE');
    const kept = await h.app.inject({ url: '/api/v1/agency/areas', headers: owner.headers });
    expect(kept.json().data.areas.map((area: { name: string }) => area.name)).toEqual([
      'North',
      'South',
    ]);
    expect(kept.json().data.travel).toEqual([]);
  });

  it('rechecks authority to stop requiring a credential of everyone', async () => {
    const owner = await h.agency('mandatory-race');
    const id = await create(owner, '/credential-types', { name: 'First aid', mandatory: true });
    const optional = { name: 'First aid', mandatory: false, version: 1 };
    await asDemotedAdmin(owner, `/credential-types/${id}`, optional, 'PATCH');
    expect((await send(owner, 'PATCH', `/credential-types/${id}`, optional)).statusCode).toBe(200);
  });

  it('rechecks authority to add or change a billing agreement', async () => {
    const owner = await h.agency('agreement-race');
    const { clientId } = await overrideBody(owner, 'agreement-race');
    const path = `/clients/${clientId}/agreements`;
    const body = {
      basis: 'actual',
      rateCents: 4000,
      minimumMinutes: null,
      roundingMinutes: null,
      taxBasisPoints: null,
      startsOn: '2026-01-01',
      endsOn: null,
      notes: null,
    };
    await asDemotedAdmin(owner, path, body);
    const id = await create(owner, path, body);
    const changed = { ...body, rateCents: 1, version: 1 };
    await asDemotedAdmin(owner, `/billing/agreements/${id}`, changed, 'PATCH');
    const kept = await h.app.inject({ url: '/api/v1/billing/agreements', headers: owner.headers });
    expect(kept.json().data).toMatchObject([{ id, rateCents: 4000, version: 1 }]);
  });

  const waitUntilBlocked = () =>
    expect
      .poll(
        () =>
          h.count('pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))'),
        { timeout: 3000 },
      )
      .toBeGreaterThan(0);
  const actorOf = async (user: SignedIn) => ({
    ...(await h.identity.auth.authenticate(user.token)),
    requestId: 'locking',
  });

  // An override holds the agency before the client. Everything else must use that order.
  it.runIf(concurrent)('overrides a visit while its client is being billed', async () => {
    const owner = await h.agency('override-billing');
    const actor = await actorOf(owner);
    const body = await overrideBody(owner, 'override-billing');
    const held = barrier();
    const override = h.context.run(async () => {
      await new DrizzleAgencyRepository(h.context).lock(owner.tenantId);
      held.arrive();
      await waitUntilBlocked();
      return h.operations.scheduling.scheduling.create(actor, body);
    });
    const billing = held.ready.then(() =>
      h.operations.billing.billing.createDraft(actor, {
        clientId: body.clientId,
        startsOn: '2026-01-05',
        endsOn: '2026-01-18',
      }),
    );
    const [visit, draft] = await Promise.allSettled([override, billing]);
    expect(visit).toMatchObject({ status: 'fulfilled' });
    // Reaching the billing rule shows that the draft waited its turn instead of deadlocking.
    expect(draft).toMatchObject({
      status: 'rejected',
      reason: { message: 'This client has no visits in these dates.' },
    });
  });

  it.runIf(concurrent)('records a call-off while an incident links the same visit', async () => {
    const owner = await h.agency('incident-visit');
    const actor = await actorOf(owner);
    const body = await overrideBody(owner, 'incident-visit');
    const visitId = await create(owner, '/schedule/visits', body);
    const held = barrier();
    const callOff = h.context.run(async () => {
      const { version } = await h.operations.scheduling.scheduling.lockVisit(
        owner.tenantId,
        visitId,
      );
      held.arrive();
      await waitUntilBlocked();
      return h.operations.coverage.coverage.callOff(actor, visitId, {
        reason: 'Sick',
        received: null,
        version,
      });
    });
    const incident = held.ready.then(() =>
      h.operations.incidents.incidents.create(actor, {
        kind: 'incident',
        occurredAt: null,
        officeKnewAt: null,
        summary: 'Late arrival',
        description: null,
        severity: 'low',
        ownerId: null,
        clientId: null,
        caregiverId: null,
        visitId,
      }),
    );
    const results = await Promise.allSettled([callOff, incident]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
  });
});
