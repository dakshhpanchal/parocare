import { AsyncResource } from 'node:async_hooks';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createHarness, engines, PASSWORD, type Harness, type SignedIn } from './harness.js';
import { CONTACT } from './samples.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';
type Json = Record<string, unknown> & { id: string; version: number };

const DAY = 24 * 60 * 60_000;
// The harness clock starts on Saturday 2026-01-31, 06:30 in Vancouver.
const MONDAY = '2026-02-02';
const TUESDAY = '2026-02-03';

/** Starts work outside the open transaction, as another request would. */
const outside = new AsyncResource('request');

describe.each(engines)('operations on $engine', ({ open, concurrent }) => {
  let h: Harness;
  let n = 0;

  const call = (actor: SignedIn, method: Method, url: string, payload?: object) =>
    h.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: actor.headers,
      ...(payload ? { payload } : {}),
    });

  const ok = async (actor: SignedIn, method: Method, url: string, payload?: object) => {
    const response = await call(actor, method, url, payload);
    if (response.statusCode >= 300) {
      throw new Error(`${method} ${url}: ${response.body}`);
    }
    return response.json().data;
  };

  const code = async (actor: SignedIn, method: Method, url: string, payload?: object) => {
    const response = await call(actor, method, url, payload);
    return response.statusCode < 300 ? 'OK' : response.json().error.code;
  };

  /** An agency with one active client at one address. */
  const setup = async () => {
    n += 1;
    const label = `ops${n}${concurrent ? 'p' : 'l'}`;
    const owner = await h.agency(label);
    const client = await ok(owner, 'POST', '/clients', {
      name: 'Margaret Chen',
      preferredName: null,
      dateOfBirth: null,
      serviceNotes: null,
      status: 'active',
      contact: CONTACT,
      location: {
        label: 'Home',
        addressLine1: '1412 Oak Street',
        addressLine2: null,
        city: 'Vancouver',
        province: 'BC',
        postalCode: 'V6H 1C1',
        accessNotes: 'Key under mat',
      },
    });
    const [place] = await ok(owner, 'GET', `/clients/${client.id}/locations`);
    return { label, owner, client: client as Json, place: place as Json };
  };

  type World = Awaited<ReturnType<typeof setup>>;

  const carer = async (
    w: World,
    name: string,
    type: 'employee' | 'contractor' | null = 'employee',
  ): Promise<Json> => {
    const person = await ok(w.owner, 'POST', '/caregivers', {
      name,
      email: `${name.toLowerCase()}@${w.label}.test`,
      phone: '604-555-0100',
      status: 'active',
      skills: [],
      preferredWeeklyMinutes: null,
    });
    if (type) {
      await ok(w.owner, 'POST', `/caregivers/${person.id}/engagements`, {
        type,
        startsOn: '2026-01-01',
        endsOn: null,
      });
    }
    return person;
  };

  /** Invites the caregiver from their profile, activates, and signs in. */
  const login = async (w: World, person: Json): Promise<SignedIn> => {
    await ok(w.owner, 'POST', `/caregivers/${person.id}/invitation`, { version: person.version });
    await h.worker.drain();
    const response = await h.post('/api/v1/auth/invitations/accept', {
      token: h.mailer.tokenFor(String(person.email)),
      name: String(person.name),
      password: 'correct-horse-battery',
    });
    return h.signedIn(response);
  };

  const terms = (w: World, over: object = {}) => ({
    locationId: w.place.id,
    startMinute: 540,
    endMinute: 660,
    service: 'Personal care',
    instructions: 'Morning routine',
    ...over,
  });

  const visit = (w: World, over: object = {}, actor = w.owner): Promise<Json> =>
    ok(actor, 'POST', '/schedule/visits', {
      ...terms(w),
      clientId: w.client.id,
      date: MONDAY,
      caregiverId: null,
      overrideReason: null,
      ...over,
    });

  const get = (w: World, id: string) => ok(w.owner, 'GET', `/schedule/visits/${id}`);

  /** The full body an edit needs, from the visit as it is. */
  const edit = async (w: World, id: string, over: object = {}) => {
    const now = await get(w, id);
    return {
      locationId: now.locationId,
      startMinute: now.startMinute,
      endMinute: now.endMinute,
      service: now.service,
      instructions: now.instructions,
      date: now.date,
      caregiverId: now.caregiverId,
      scope: 'this',
      overrideReason: null,
      changeReason: 'Asked for by the family',
      version: now.version,
      ...over,
    };
  };

  const week = async (w: World, date = MONDAY): Promise<Json[]> =>
    (await ok(w.owner, 'GET', `/schedule/week?date=${date}`)).visits;

  const publish = (w: World, date = MONDAY) =>
    ok(w.owner, 'POST', '/schedule/publication', { date });

  const titles = async (actor: SignedIn): Promise<string[]> =>
    (await ok(actor, 'GET', '/notifications')).map((item: { title: string }) => item.title);

  const series = (w: World, over: object = {}) =>
    ok(w.owner, 'POST', '/schedule/series', {
      ...terms(w),
      clientId: w.client.id,
      caregiverId: null,
      weekdays: [1, 3, 5],
      startsOn: MONDAY,
      endsOn: '2026-02-27',
      ...over,
    });

  const credential = async (w: World, person: Json, expiresOn: string) => {
    const type = await ok(w.owner, 'POST', '/credential-types', {
      name: `First Aid ${Math.random()}`,
      mandatory: true,
    });
    await ok(w.owner, 'POST', `/caregivers/${person.id}/credentials`, {
      credentialTypeId: type.id,
      reference: null,
      issuedOn: null,
      expiresOn,
    });
    return type as Json;
  };

  const setStatus = async (w: World, status: string) => {
    const now = await ok(w.owner, 'GET', `/clients/${w.client.id}`);
    return ok(w.owner, 'POST', `/clients/${w.client.id}/status`, {
      status,
      reason: 'Test',
      version: now.version,
    });
  };

  const drainAll = async () => {
    while ((await h.worker.drain()) > 0);
  };

  beforeAll(async () => {
    h = await createHarness(open);
  });

  beforeEach(async () => {
    await drainAll();
    h.mailer.sent.length = 0;
    h.clock.set(new Date('2026-01-31T14:30:00.000Z'));
  });

  afterAll(async () => {
    await h.close();
  });

  describe('visits', () => {
    it('creates, edits, opens and cancels', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const made = await visit(w, { caregiverId: asha.id });
      expect(made).toMatchObject({
        caregiverName: 'Asha',
        assignedAs: 'employee',
        clientName: 'Margaret Chen',
        published: false,
        problems: [],
      });

      const url = `/schedule/visits/${made.id}`;
      const moved = await edit(w, made.id, { date: TUESDAY, startMinute: 600, endMinute: 700 });
      expect((await ok(w.owner, 'PUT', url, moved)).visit).toMatchObject({
        date: TUESDAY,
        caregiverId: asha.id,
      });
      expect(await code(w.owner, 'PUT', url, moved)).toBe('CONFLICT');
      await ok(w.owner, 'PUT', url, await edit(w, made.id, { caregiverId: null }));
      expect((await get(w, made.id)).caregiverId).toBeNull();

      const { version } = await get(w, made.id);
      await ok(w.owner, 'POST', `${url}/cancel`, {
        reason: 'Family visiting',
        scope: 'this',
        version,
      });
      expect(await get(w, made.id)).toMatchObject({
        status: 'cancelled',
        cancelReason: 'Family visiting',
      });
      expect(await code(w.owner, 'PUT', url, await edit(w, made.id))).toBe('VALIDATION_ERROR');
    });

    it('validates times, dates and locations', async () => {
      const w = await setup();
      const other = await setup();
      const bad = [
        { startMinute: 600, endMinute: 600 },
        { startMinute: 700, endMinute: 600 },
        { startMinute: 1440, endMinute: 1500 },
        { startMinute: 0, endMinute: 1441 },
        // Equal clock times, which a whole day later would be 24 hours.
        { startMinute: 480, endMinute: 1920 },
        { service: null },
        { service: ' ' },
        { date: '2026-01-30' },
        { date: '2026-02-30' },
        { locationId: other.place.id },
        { clientId: other.client.id },
        { caregiverId: other.client.id },
      ];
      for (const over of bad) {
        const response = await call(w.owner, 'POST', '/schedule/visits', {
          ...terms(w),
          clientId: w.client.id,
          date: MONDAY,
          caregiverId: null,
          overrideReason: null,
          ...over,
        });
        expect(response.statusCode, JSON.stringify(over)).toBe(422);
      }
      // Overnight is fine, up to a minute short of 24 hours.
      await visit(w, { startMinute: 1320, endMinute: 1800 });
      await visit(w, { startMinute: 480, endMinute: 1919 });
    });

    it('uses the agency’s date, not the server’s', async () => {
      const w = await setup();
      // Already 1 February in UTC, still 31 January in Vancouver.
      h.clock.set(new Date('2026-02-01T05:00:00.000Z'));
      await visit(w, { date: '2026-01-31' });
    });

    it('refuses overlapping visits, including across midnight', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      await visit(w, { caregiverId: asha.id, startMinute: 1380, endMinute: 1560 });
      const attempt = (over: object) =>
        code(w.owner, 'POST', '/schedule/visits', {
          ...terms(w, over),
          clientId: w.client.id,
          caregiverId: asha.id,
          overrideReason: null,
          ...over,
        });

      expect(await attempt({ date: TUESDAY, startMinute: 60, endMinute: 180 })).toBe(
        'ASSIGNMENT_BLOCKED',
      );
      expect(await attempt({ date: TUESDAY, startMinute: 120, endMinute: 180 })).toBe('OK');
    });

    it('keeps double booking out of the database itself', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const first = await visit(w, { caregiverId: asha.id });
      const second = await visit(w, { startMinute: 600, endMinute: 700 });
      await expect(
        h.exec(
          `UPDATE visits SET caregiver_id = '${asha.id}', assigned_as = 'employee'
           WHERE id = '${second.id}'`,
        ),
      ).rejects.toThrow(/no_double_booking/);
      expect(first.id).not.toBe(second.id);
    });

    it('allows a cancelled visit’s time to be used again', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const first = await visit(w, { caregiverId: asha.id });
      await ok(w.owner, 'POST', `/schedule/visits/${first.id}/cancel`, {
        reason: 'x',
        scope: 'this',
        version: first.version,
      });
      await visit(w, { caregiverId: asha.id });
    });

    it('never assigns a contractor directly', async () => {
      const w = await setup();
      const priya = await carer(w, 'Priya', 'contractor');
      const body = {
        ...terms(w),
        clientId: w.client.id,
        date: MONDAY,
        caregiverId: priya.id,
        overrideReason: 'please',
      };
      expect(await code(w.owner, 'POST', '/schedule/visits', body)).toBe('OFFER_REQUIRED');
      expect(
        await code(w.owner, 'POST', '/schedule/series', {
          ...terms(w),
          clientId: w.client.id,
          caregiverId: priya.id,
          weekdays: [1],
          startsOn: MONDAY,
          endsOn: null,
        }),
      ).toBe('OFFER_REQUIRED');
      const opened = await visit(w);
      expect(
        await code(
          w.owner,
          'PUT',
          `/schedule/visits/${opened.id}`,
          await edit(w, opened.id, { caregiverId: priya.id }),
        ),
      ).toBe('OFFER_REQUIRED');
      expect(
        await code(w.owner, 'POST', `/coverage/visits/${opened.id}/assign`, {
          version: (await get(w, opened.id)).version,
          caregiverId: priya.id,
          overrideReason: null,
        }),
      ).toBe('OFFER_REQUIRED');
    });

    it('blocks an expired credential, and lets an owner override with a reason (D)', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      await credential(w, asha, '2026-02-01');
      const scheduler = await h.join(w.owner, `s@${w.label}.test`, ['scheduler']);
      const body = {
        ...terms(w),
        clientId: w.client.id,
        date: MONDAY,
        caregiverId: asha.id,
        overrideReason: null as string | null,
      };

      expect(await code(scheduler, 'POST', '/schedule/visits', body)).toBe('ASSIGNMENT_BLOCKED');
      const reasoned = { ...body, overrideReason: 'Renewal booked' };
      expect(await code(scheduler, 'POST', '/schedule/visits', reasoned)).toBe('FORBIDDEN');
      expect(
        await code(w.owner, 'POST', '/schedule/visits', { ...body, overrideReason: ' ' }),
      ).toBe('VALIDATION_ERROR');
      const made = await ok(w.owner, 'POST', '/schedule/visits', reasoned);
      expect(made).toMatchObject({ overrideReason: 'Renewal booked', problems: [] });
      expect(
        await h.count(
          `audit_log WHERE action = 'scheduling.assignment.overridden'
           AND entity_id = '${made.id}'`,
        ),
      ).toBe(1);
      // The day before, the credential was still valid.
      await visit(w, { date: '2026-02-01', caregiverId: asha.id });
    });

    it('does not let an override reach past credentials', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      await credential(w, asha, '2026-01-01');
      await visit(w, { caregiverId: asha.id, overrideReason: 'ok' });
      const response = await call(w.owner, 'POST', '/schedule/visits', {
        ...terms(w),
        clientId: w.client.id,
        date: MONDAY,
        caregiverId: asha.id,
        overrideReason: 'ok',
      });
      expect(response.json().error.code).toBe('ASSIGNMENT_BLOCKED');
      expect(response.json().error.message).toContain('Already assigned');
    });

    it('explains a check before saving', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      await credential(w, asha, '2026-02-01');
      const result = await ok(w.owner, 'POST', '/schedule/check', {
        visitId: null,
        clientId: w.client.id,
        date: MONDAY,
        startMinute: 540,
        endMinute: 660,
        caregiverId: asha.id,
      });
      expect(result).toMatchObject({
        outcome: 'blocked',
        overridable: true,
        engagement: 'employee',
      });
    });

    it('flags future visits of a hospitalized client and keeps the past (E)', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const person = await login(w, asha);
      const past = await visit(w, { date: '2026-01-31', caregiverId: asha.id });
      const future = await visit(w, { caregiverId: asha.id });
      await publish(w, '2026-01-31');
      await ok(person, 'POST', `/me/visits/${past.id}/clock-in`);
      await ok(person, 'POST', `/me/visits/${past.id}/clock-out`);

      const impact = await ok(w.owner, 'GET', `/clients/${w.client.id}/status-impact`);
      expect(impact.map((item: { visitId: string }) => item.visitId)).toEqual([future.id]);
      await setStatus(w, 'hospitalized');

      expect(await get(w, future.id)).toMatchObject({
        status: 'scheduled',
        caregiverId: asha.id,
        problems: [{ code: 'clientNotActive' }],
      });
      expect(await get(w, past.id)).toMatchObject({ status: 'completed', problems: [] });
      expect(
        await code(w.owner, 'POST', '/schedule/visits', {
          ...terms(w),
          clientId: w.client.id,
          date: TUESDAY,
          caregiverId: null,
          overrideReason: null,
        }),
      ).toBe('VALIDATION_ERROR');
      expect(await code(w.owner, 'POST', '/schedule/publication', { date: MONDAY })).toBe(
        'PUBLISH_CONFLICTS',
      );
    });

    it('shows what time off would affect, and flags it once approved', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const overnight = await visit(w, {
        date: '2026-02-01',
        caregiverId: asha.id,
        startMinute: 1380,
        endMinute: 1500,
      });
      const morning = await visit(w, { caregiverId: asha.id });
      await visit(w, { date: TUESDAY, caregiverId: asha.id });
      const request = await ok(w.owner, 'POST', `/caregivers/${asha.id}/time-off`, {
        startsOn: MONDAY,
        endsOn: MONDAY,
        reason: null,
      });
      const impact = await ok(w.owner, 'GET', `/time-off/${request.id}/impact`);
      expect(impact.visits.map((item: { visitId: string }) => item.visitId)).toEqual([
        overnight.id,
        morning.id,
      ]);
      await ok(w.owner, 'POST', `/time-off/${request.id}/decision`, {
        decision: 'approved',
        confirmed: impact.token,
        version: 1,
      });
      expect(await get(w, morning.id)).toMatchObject({
        caregiverId: asha.id,
        problems: [{ code: 'timeOff' }],
      });
    });

    it('does not change visits that have started or are past', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const person = await login(w, asha);
      const today = await visit(w, { date: '2026-01-31', caregiverId: asha.id });
      const unworked = await visit(w, { date: '2026-01-31', startMinute: 900, endMinute: 960 });
      await publish(w, '2026-01-31');
      await ok(person, 'POST', `/me/visits/${today.id}/clock-in`);
      const put = async (id: string) =>
        code(w.owner, 'PUT', `/schedule/visits/${id}`, await edit(w, id, { service: 'x' }));

      expect(await put(today.id)).toBe('VALIDATION_ERROR');
      h.clock.advance(DAY);
      expect(await put(unworked.id)).toBe('VALIDATION_ERROR');
      expect(
        await code(w.owner, 'POST', `/schedule/visits/${unworked.id}/cancel`, {
          reason: 'x',
          scope: 'this',
          version: unworked.version + 1,
        }),
      ).toBe('VALIDATION_ERROR');
    });

    it('creates once when a request is repeated', async () => {
      const w = await setup();
      const send = () =>
        h.post(
          '/api/v1/schedule/visits',
          {
            ...terms(w),
            clientId: w.client.id,
            date: MONDAY,
            caregiverId: null,
            overrideReason: null,
          },
          { headers: { ...w.owner.headers, 'idempotency-key': 'visit-key-0001' } },
        );
      const [first, second] = [await send(), await send()];
      expect(second.json()).toEqual(first.json());
      expect(await week(w)).toHaveLength(1);
    });

    it.runIf(concurrent)('lets one of two schedulers fill an open visit (C)', async () => {
      for (let round = 0; round < 5; round += 1) {
        const w = await setup();
        const [asha, noah] = [await carer(w, 'Asha'), await carer(w, 'Noah')];
        const opened = await visit(w);
        const body = await edit(w, opened.id);
        const results = await Promise.all(
          [asha, noah].map((person) =>
            code(w.owner, 'PUT', `/schedule/visits/${opened.id}`, {
              ...body,
              caregiverId: person.id,
            }),
          ),
        );
        expect(results.sort()).toEqual(['CONFLICT', 'OK']);
      }
    });

    it.runIf(concurrent)('never double-books one caregiver under load (C)', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      // Already created, so only the caregiver's own lock keeps these apart.
      const opened = await Promise.all(
        Array.from({ length: 12 }, (_, index) =>
          visit(w, { startMinute: 540 + index * 5, endMinute: 660 + index * 5 }),
        ),
      );
      const bodies = await Promise.all(
        opened.map((item) => edit(w, item.id, { caregiverId: asha.id })),
      );
      const assigned = await Promise.all(
        opened.map((item, index) =>
          code(w.owner, 'PUT', `/schedule/visits/${item.id}`, bodies[index]),
        ),
      );
      expect(assigned.filter((result) => result === 'OK')).toHaveLength(1);
      expect(new Set(assigned)).toEqual(new Set(['OK', 'ASSIGNMENT_BLOCKED']));
      const noah = await carer(w, 'Noah');
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, index) =>
          code(w.owner, 'POST', '/schedule/visits', {
            ...terms(w, { startMinute: 540 + index * 5, endMinute: 660 + index * 5 }),
            clientId: w.client.id,
            date: MONDAY,
            caregiverId: noah.id,
            overrideReason: null,
          }),
        ),
      );
      expect(results.filter((result) => result === 'OK')).toHaveLength(1);
      expect(new Set(results)).toEqual(new Set(['OK', 'ASSIGNMENT_BLOCKED']));
    });

    it.runIf(concurrent)('does not let time off and an assignment pass each other', async () => {
      for (let round = 0; round < 5; round += 1) {
        const w = await setup();
        const asha = await carer(w, 'Asha');
        const request = await ok(w.owner, 'POST', `/caregivers/${asha.id}/time-off`, {
          startsOn: MONDAY,
          endsOn: MONDAY,
          reason: null,
        });
        const { token } = await ok(w.owner, 'GET', `/time-off/${request.id}/impact`);
        const [decided] = await Promise.all([
          call(w.owner, 'POST', `/time-off/${request.id}/decision`, {
            decision: 'approved',
            confirmed: token,
            version: 1,
          }),
          call(w.owner, 'POST', '/schedule/visits', {
            ...terms(w),
            clientId: w.client.id,
            date: MONDAY,
            caregiverId: asha.id,
            overrideReason: null,
          }),
        ]);
        // A visit saved first changes what the approval affects, so the approval is refused and
        // asked for again. Otherwise the visit is refused, or it is there and flagged.
        // Never both approved and unnoticed.
        if (decided.statusCode === 409) continue;
        expect(decided.statusCode).toBeLessThan(300);
        for (const item of await week(w)) {
          expect(item.problems).toMatchObject([{ code: 'timeOff' }]);
        }
      }
    });
  });

  describe('series and publication', () => {
    it('creates a series, publishes it, and tells caregivers once (A)', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const person = await login(w, asha);
      const made = await series(w, { caregiverId: asha.id });
      expect(made).toMatchObject({ created: 12, leftOpen: [] });
      expect((await week(w)).map((item) => item.date)).toEqual([
        MONDAY,
        '2026-02-04',
        '2026-02-06',
      ]);
      expect((await ok(person, 'GET', '/me/schedule')).visits).toEqual([]);

      await drainAll();
      h.mailer.sent.length = 0;
      const summary = await ok(w.owner, 'GET', `/schedule/publication?date=${MONDAY}`);
      expect(summary).toMatchObject({ ready: 3, open: 0, caregivers: 1, conflicts: [] });
      await publish(w);
      await drainAll();

      expect(h.mailer.sent).toHaveLength(1);
      expect(h.mailer.sent[0]).toMatchObject({
        to: asha.email,
        subject: 'Your schedule was published',
      });
      expect(h.mailer.sent[0]?.text).not.toContain('Margaret');
      expect((await ok(person, 'GET', '/me/schedule')).visits).toHaveLength(3);
      // Publishing again tells nobody anything new.
      expect(await publish(w)).toMatchObject({ ready: 0, alreadyPublished: 3 });
      await drainAll();
      expect(h.mailer.sent).toHaveLength(1);
    });

    it('keeps local times across a clock change', async () => {
      const w = await setup();
      // BC moves its clocks forward on Sunday 8 March 2026.
      await series(w, { weekdays: [0, 6], startsOn: '2026-03-07', endsOn: '2026-03-15' });
      for (const date of ['2026-03-07', '2026-03-09']) {
        for (const item of await week(w, date)) {
          expect(item).toMatchObject({ startMinute: 540, endMinute: 660 });
        }
      }
    });

    it('leaves blocked occurrences open and says why', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      await credential(w, asha, '2026-02-06');
      const made = await series(w, { caregiverId: asha.id });
      expect(made.created).toBe(12);
      expect(made.leftOpen).toHaveLength(9);
      expect(made.leftOpen[0]).toMatchObject({ date: '2026-02-09' });
    });

    it('edits this occurrence, this and future, or all', async () => {
      const w = await setup();
      await series(w);
      const all = async () =>
        (await Promise.all([MONDAY, '2026-02-09', '2026-02-16'].map((date) => week(w, date))))
          .flat()
          .map((item) => item.startMinute);
      const [first] = await week(w);
      const [, second] = await week(w, '2026-02-09');
      const put = async (id: string, over: object) =>
        ok(w.owner, 'PUT', `/schedule/visits/${id}`, await edit(w, id, over));

      await put(first?.id as string, { startMinute: 480, scope: 'this' });
      expect(await all()).toEqual([480, 540, 540, 540, 540, 540, 540, 540, 540]);

      const future = await put(second?.id as string, { startMinute: 600, scope: 'future' });
      expect(future.changed).toBe(8);
      expect(await all()).toEqual([480, 540, 540, 540, 600, 600, 600, 600, 600]);

      // Both parts are still one series; only the visit edited on its own keeps its time.
      const [, wednesday] = await week(w);
      const id = wednesday?.id as string;
      const change = { startMinute: 500, scope: 'all' };
      expect(await code(w.owner, 'PUT', `/schedule/visits/${id}`, await edit(w, id, change))).toBe(
        'TIMES_DIFFER',
      );
      const impact = await ok(
        w.owner,
        'GET',
        `/schedule/visits/${id}/time-impact?scope=all&startMinute=500&endMinute=660`,
      );
      expect(impact.groups).toHaveLength(2);
      const whole = await put(id, { ...change, confirmedTimes: impact.token });
      expect(whole.changed).toBe(11);
      expect(await all()).toEqual([480, 500, 500, 500, 500, 500, 500, 500, 500]);
    });

    it('never rewrites completed or past visits of a series', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const person = await login(w, asha);
      await series(w, {
        caregiverId: asha.id,
        weekdays: [0, 1, 2, 3, 4, 5, 6],
        startsOn: '2026-01-31',
        endsOn: '2026-02-08',
      });
      await publish(w, '2026-01-31');
      await publish(w);
      const [done] = await week(w, '2026-01-31');
      await ok(person, 'POST', `/me/visits/${done?.id}/clock-in`);
      await ok(person, 'POST', `/me/visits/${done?.id}/clock-out`);
      h.clock.advance(3 * DAY);

      const later = (await week(w)).find((item) => item.date === '2026-02-05') as Json;
      await ok(
        w.owner,
        'PUT',
        `/schedule/visits/${later.id}`,
        await edit(w, later.id, { startMinute: 600, scope: 'all' }),
      );
      const starts = [...(await week(w, '2026-01-31')), ...(await week(w))].map(
        (item) => `${String(item.date)} ${String(item.startMinute)}`,
      );
      expect(starts).toContain('2026-01-31 540');
      expect(starts).toContain('2026-02-02 540');
      expect(starts).toContain('2026-02-03 600');
    });

    it('cancels this and future, and generates nothing more', async () => {
      const w = await setup();
      await series(w, { endsOn: null });
      const [, second] = await week(w, '2026-02-09');
      const result = await ok(w.owner, 'POST', `/schedule/visits/${second?.id}/cancel`, {
        reason: 'Moved away',
        scope: 'future',
        version: second?.version,
      });
      expect(result.changed).toBeGreaterThan(20);
      const status = async (date: string) => (await week(w, date)).map((item) => item.status);
      expect(await status('2026-02-09')).toEqual(['scheduled', 'cancelled', 'cancelled']);

      h.clock.advance(60 * DAY);
      await drainAll();
      expect(await week(w, '2026-06-08')).toEqual([]);
    });

    it('leaves a visit moved into the past alone when the rest is cancelled', async () => {
      const w = await setup();
      await series(w, { weekdays: [4], endsOn: null });
      const [moved] = await week(w);
      await ok(
        w.owner,
        'PUT',
        `/schedule/visits/${moved?.id}`,
        await edit(w, moved?.id as string, { date: MONDAY }),
      );
      // Past its new date, but not yet the date the series gave it.
      h.clock.advance(3 * DAY);
      const [next] = await week(w, '2026-02-09');
      await ok(w.owner, 'POST', `/schedule/visits/${next?.id}/cancel`, {
        reason: 'x',
        scope: 'all',
        version: next?.version,
      });
      expect((await get(w, moved?.id as string)).status).toBe('scheduled');
      expect((await get(w, next?.id as string)).status).toBe('cancelled');
    });

    it('keeps an endless series topped up', async () => {
      const w = await setup();
      await series(w, { weekdays: [1], endsOn: null });
      expect(await week(w, '2026-05-04')).toEqual([]);
      for (let index = 0; index < 4; index += 1) {
        h.clock.advance(7 * DAY + 1000);
        await drainAll();
      }
      expect(await week(w, '2026-05-04')).toHaveLength(1);
    });

    it('pauses generation while the client is away and resumes after', async () => {
      const w = await setup();
      await series(w, { weekdays: [1], endsOn: null });
      await setStatus(w, 'on_hold');
      h.clock.advance(28 * DAY);
      await drainAll();
      expect(await week(w, '2026-05-04')).toEqual([]);
      await setStatus(w, 'active');
      h.clock.advance(7 * DAY + 1000);
      await drainAll();
      expect(await week(w, '2026-05-04')).toHaveLength(1);
    });

    it('keeps topping up the new half after a split', async () => {
      const w = await setup();
      await series(w, { weekdays: [1], endsOn: null });
      const [second] = await week(w, '2026-02-09');
      await ok(
        w.owner,
        'PUT',
        `/schedule/visits/${second?.id}`,
        await edit(w, second?.id as string, { startMinute: 600, scope: 'future' }),
      );
      for (let index = 0; index < 4; index += 1) {
        h.clock.advance(7 * DAY + 1000);
        await drainAll();
      }
      const [far, ...extra] = await week(w, '2026-05-04');
      expect(far).toMatchObject({ startMinute: 600 });
      expect(extra).toEqual([]);
    });

    it('sends one message for a change to a whole series', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      await login(w, asha);
      await series(w, { caregiverId: asha.id });
      for (const date of [MONDAY, '2026-02-09', '2026-02-16', '2026-02-23']) {
        await publish(w, date);
      }
      await drainAll();
      h.mailer.sent.length = 0;
      const [first] = await week(w);
      await ok(
        w.owner,
        'PUT',
        `/schedule/visits/${first?.id}`,
        await edit(w, first?.id as string, { startMinute: 600, scope: 'all' }),
      );
      await drainAll();
      expect(h.mailer.sent.map((mail) => mail.subject)).toEqual(['Your schedule changed']);
      expect(h.mailer.sent[0]?.text).toContain('12 changed');
    });

    it('moves a series to another caregiver, leaving clashes open', async () => {
      const w = await setup();
      const [asha, noah] = [await carer(w, 'Asha'), await carer(w, 'Noah')];
      await series(w, { caregiverId: asha.id });
      await visit(w, { date: '2026-02-11', caregiverId: noah.id });
      const [first] = await week(w);
      const path = `/schedule/visits/${first?.id}`;
      const body = await edit(w, first?.id as string, { caregiverId: noah.id, scope: 'all' });
      expect(await code(w.owner, 'PUT', path, body)).toBe('TIMES_DIFFER');
      const review = await ok(
        w.owner,
        'GET',
        path +
          `/time-impact?scope=all&startMinute=${body.startMinute}&endMinute=${body.endMinute}&caregiverId=${noah.id}`,
      );
      expect(review.lostAssignments).toMatchObject([{ date: '2026-02-11' }]);
      const result = await ok(w.owner, 'PUT', path, { ...body, confirmedTimes: review.token });
      expect(result.changed).toBe(12);
      expect(result.leftOpen).toMatchObject([{ date: '2026-02-11' }]);
    });

    describe.each(['on_hold', 'hospitalized', 'discharged'])('of a client who is %s', (status) => {
      const label = status.replace('_', ' ');
      /** Tuesday 3 February: Monday's visit is over, and the one on the 11th is open. */
      const paused = async () => {
        const w = await setup();
        const [asha, noah] = [await carer(w, 'Asha'), await carer(w, 'Noah')];
        const clash = await visit(w, { date: '2026-02-11', caregiverId: asha.id });
        await series(w, { caregiverId: asha.id });
        await ok(w.owner, 'POST', `/schedule/visits/${clash.id}/cancel`, {
          reason: 'x',
          scope: 'this',
          version: clash.version,
        });
        h.clock.advance(3 * DAY);
        const all = async () => [
          ...(await week(w)),
          ...(await week(w, '2026-02-09')),
          ...(await week(w, '2026-02-16')),
          ...(await week(w, '2026-02-23')),
        ];
        const on = async (date: string) =>
          (await all()).find((item) => item.date === date && item.status === 'scheduled') as Json;
        expect(await on('2026-02-11')).toMatchObject({ caregiverId: null });
        await setStatus(w, status);
        const put = async (date: string, over: object) => {
          const { id } = await on(date);
          return call(w.owner, 'PUT', `/schedule/visits/${id}`, await edit(w, id, over));
        };
        const reviewed = async (date: string, caregiverId: string | null, scope: string) => {
          const over = { caregiverId, scope };
          const blocked = await put(date, over);
          expect(blocked.statusCode).toBe(409);
          expect(blocked.json().error.code).toBe('TIMES_DIFFER');
          const { id } = await on(date);
          const { locationId, startMinute, endMinute, service, instructions, version } = await edit(
            w,
            id,
            over,
          );
          const impact = await ok(w.owner, 'POST', '/schedule/visits/' + id + '/time-impact', {
            date,
            locationId,
            startMinute,
            endMinute,
            service,
            instructions,
            version,
            ...over,
          });
          expect(impact.token).toBeTruthy();
          return put(date, { ...over, confirmedTimes: impact.token });
        };
        return { w, asha, noah, all, on, put, reviewed };
      };

      it.each(['future', 'all'])('assigns nobody with a change to %s visits', async (scope) => {
        const { w, asha, noah, all, on, put, reviewed } = await paused();
        const before = await all();
        const seriesCount = () => h.count(`visit_series WHERE client_id = '${w.client.id}'`);
        const refused = await put('2026-02-06', { caregiverId: noah.id, scope });
        expect(refused.statusCode).toBe(422);
        expect(refused.json().error).toMatchObject({
          code: 'VALIDATION_ERROR',
          message: expect.stringContaining(`Nobody can be assigned while the client is ${label}`),
        });
        // An open visit cannot bring a caregiver in either.
        expect((await put('2026-02-11', { caregiverId: asha.id, scope })).statusCode).toBe(422);
        expect(await all()).toEqual(before);
        expect(await seriesCount()).toBe(1);

        await setStatus(w, 'active');
        expect((await reviewed('2026-02-06', noah.id, scope)).statusCode).toBe(200);
        expect(await on('2026-02-11')).toMatchObject({ caregiverId: noah.id });
        expect((await all())[0]).toMatchObject({ date: MONDAY, caregiverId: asha.id });
      });

      it.each(['future', 'all'])('still changes the times of %s visits', async (scope) => {
        const { asha, all, on, put, reviewed } = await paused();
        const past = (await all())[0];
        const date = '2026-02-06';
        expect((await put(date, { startMinute: 600, scope })).statusCode).toBe(200);
        expect(await on(date)).toMatchObject({ startMinute: 600, caregiverId: asha.id });
        // Only the time was changed, so nobody is put on the visit that is open.
        expect(await on('2026-02-11')).toMatchObject({ startMinute: 600, caregiverId: null });
        expect((await reviewed(date, null, scope)).statusCode).toBe(200);
        expect(await on('2026-02-16')).toMatchObject({ caregiverId: null });
        expect((await all())[0]).toEqual(past);
      });
    });

    it('lists caregivers who cannot be told', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      await visit(w, { caregiverId: asha.id });
      await visit(w, { date: TUESDAY });
      expect(await publish(w)).toMatchObject({ ready: 1, open: 1, unreachable: ['Asha'] });
      // Publishing did not make the open visit covered.
      const queue = await ok(w.owner, 'GET', '/coverage');
      expect(queue).toMatchObject([{ status: 'uncovered', reason: 'Unassigned' }]);
    });

    it('refuses to publish a week with conflicts or one that is over', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      await visit(w, { caregiverId: asha.id });
      const now = await ok(w.owner, 'GET', `/caregivers/${asha.id}`);
      await ok(w.owner, 'PATCH', `/caregivers/${asha.id}`, {
        name: 'Asha',
        email: now.email,
        phone: now.phone,
        status: 'inactive',
        skills: [],
        preferredWeeklyMinutes: null,
        version: now.version,
      });
      expect(await code(w.owner, 'POST', '/schedule/publication', { date: MONDAY })).toBe(
        'PUBLISH_CONFLICTS',
      );
      expect(await code(w.owner, 'POST', '/schedule/publication', { date: '2026-01-20' })).toBe(
        'VALIDATION_ERROR',
      );
    });

    it('tells caregivers at once when a published visit changes', async () => {
      const w = await setup();
      const [asha, noah] = [await carer(w, 'Asha'), await carer(w, 'Noah')];
      const [a, b] = [await login(w, asha), await login(w, noah)];
      const made = await visit(w, { caregiverId: asha.id });
      const put = async (over: object) =>
        ok(w.owner, 'PUT', `/schedule/visits/${made.id}`, await edit(w, made.id, over));
      await put({ startMinute: 500 });
      expect(await titles(a)).toEqual([]);
      await publish(w);
      h.clock.advance(1000);
      await put({ startMinute: 510 });
      h.clock.advance(1000);
      await put({ caregiverId: noah.id });
      h.clock.advance(1000);
      await ok(w.owner, 'POST', `/schedule/visits/${made.id}/cancel`, {
        reason: 'x',
        scope: 'this',
        version: (await get(w, made.id)).version,
      });

      expect((await titles(a)).reverse()).toEqual([
        'Your schedule was published',
        'A visit changed',
        'A visit was removed',
      ]);
      expect((await titles(b)).reverse()).toEqual(['You have a new visit', 'A visit was removed']);
    });

    it.runIf(concurrent)('publishes a week once when two people press together', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      await login(w, asha);
      await series(w, { caregiverId: asha.id });
      await drainAll();
      h.mailer.sent.length = 0;
      const results = await Promise.all([
        code(w.owner, 'POST', '/schedule/publication', { date: MONDAY }),
        code(w.owner, 'POST', '/schedule/publication', { date: MONDAY }),
      ]);
      await drainAll();
      expect(results).toEqual(['OK', 'OK']);
      expect(h.mailer.sent).toHaveLength(1);
    });
  });

  describe('coverage', () => {
    const offerTo = async (w: World, visitId: string, person: Json, deadlineMinutes = 240) =>
      ok(w.owner, 'POST', `/coverage/visits/${visitId}/offers`, {
        version: (await get(w, visitId)).version,
        caregiverId: person.id,
        deadlineMinutes,
        message: 'Can you help?',
      });
    const offers = (w: World, visitId: string) =>
      ok(w.owner, 'GET', `/coverage/visits/${visitId}/offers`);
    const queueStatus = async (w: World) =>
      (await ok(w.owner, 'GET', '/coverage')).map((item: { status: string }) => item.status);

    it('covers a call-off with an employee (B)', async () => {
      const w = await setup();
      const [asha, noah] = [await carer(w, 'Asha'), await carer(w, 'Noah')];
      const [a, b] = [await login(w, asha), await login(w, noah)];
      const made = await visit(w, { caregiverId: asha.id });
      await publish(w);
      const { version } = await get(w, made.id);
      await ok(w.owner, 'POST', `/coverage/visits/${made.id}/call-off`, {
        reason: 'Sick',
        received: null,
        version,
      });
      expect(await ok(w.owner, 'GET', '/coverage')).toMatchObject([
        { status: 'uncovered', reason: 'Call-off: Sick' },
      ]);
      expect((await call(a, 'GET', `/me/visits/${made.id}`)).statusCode).toBe(404);

      const { suggestions } = await ok(w.owner, 'GET', `/coverage/visits/${made.id}/suggestions`);
      expect(suggestions.map((item: { name: string }) => item.name)).toEqual(['Noah', 'Asha']);
      expect(suggestions[1].concerns).toContainEqual(
        expect.objectContaining({ code: 'calledOff', severity: 'block' }),
      );
      expect(suggestions[1].outcome).toBe('blocked');
      expect(JSON.stringify(suggestions)).not.toMatch(/score|percent|%/i);

      await ok(w.owner, 'POST', `/coverage/visits/${made.id}/assign`, {
        version: (await get(w, made.id)).version,
        caregiverId: noah.id,
        overrideReason: null,
      });
      expect(
        await code(w.owner, 'POST', `/coverage/visits/${made.id}/assign`, {
          version: (await get(w, made.id)).version,
          caregiverId: asha.id,
          overrideReason: null,
        }),
      ).toBe('ALREADY_COVERED');
      expect(await queueStatus(w)).toEqual([]);
      expect((await ok(b, 'GET', '/me/schedule')).visits).toHaveLength(1);
      expect(await titles(b)).toContain('You have a new visit');
    });

    it('covers with a contractor only after acceptance and confirmation (B)', async () => {
      const w = await setup();
      const priya = await carer(w, 'Priya', 'contractor');
      const p = await login(w, priya);
      const made = await visit(w);
      await offerTo(w, made.id, priya);
      expect(await queueStatus(w)).toEqual(['offered']);
      const [own] = await ok(p, 'GET', '/me/offers');
      expect(own).toMatchObject({ city: 'Vancouver', status: 'pending' });
      // Before it is theirs, they learn neither who nor exactly where.
      expect(JSON.stringify(own)).not.toMatch(/Margaret|Oak/);
      expect((await call(p, 'GET', `/me/visits/${made.id}`)).statusCode).toBe(404);

      const confirm = `/coverage/offers/${own.id}/confirm`;
      expect(await code(w.owner, 'POST', confirm)).toBe('VALIDATION_ERROR');
      await ok(p, 'POST', `/me/offers/${own.id}/accept`);
      await ok(p, 'POST', `/me/offers/${own.id}/accept`);
      expect(await queueStatus(w)).toEqual(['accepted']);
      expect((await get(w, made.id)).caregiverId).toBeNull();

      await ok(w.owner, 'POST', confirm);
      expect(await get(w, made.id)).toMatchObject({
        caregiverId: priya.id,
        assignedAs: 'contractor',
        published: true,
      });
      expect(await queueStatus(w)).toEqual([]);
      expect((await offers(w, made.id))[0].status).toBe('confirmed');
      expect(await titles(p)).not.toContain('An offer was withdrawn');
      expect(await code(w.owner, 'POST', confirm)).toBe('VALIDATION_ERROR');
      expect(await code(p, 'POST', `/me/offers/${own.id}/decline`)).toBe('OFFER_CLOSED');
    });

    it('checks eligibility again at confirmation', async () => {
      const w = await setup();
      const priya = await carer(w, 'Priya', 'contractor');
      const p = await login(w, priya);
      const made = await visit(w);
      await offerTo(w, made.id, priya);
      const [own] = await ok(p, 'GET', '/me/offers');
      await ok(p, 'POST', `/me/offers/${own.id}/accept`);
      await ok(w.owner, 'POST', '/credential-types', { name: 'CPR', mandatory: true });

      expect(await code(w.owner, 'POST', `/coverage/offers/${own.id}/confirm`)).toBe(
        'ASSIGNMENT_BLOCKED',
      );
      expect((await offers(w, made.id))[0].status).toBe('accepted');
      expect((await get(w, made.id)).caregiverId).toBeNull();
    });

    it('expires a missed offer and escalates; silence is never cover (J)', async () => {
      const w = await setup();
      const priya = await carer(w, 'Priya', 'contractor');
      const p = await login(w, priya);
      const made = await visit(w);
      await offerTo(w, made.id, priya, 60);
      const [own] = await ok(p, 'GET', '/me/offers');
      h.clock.advance(59 * 60_000);
      await drainAll();
      expect(await queueStatus(w)).toEqual(['offered']);

      h.clock.advance(60_000);
      // Refused at the deadline even if the timer has not run yet.
      expect(await code(p, 'POST', `/me/offers/${own.id}/accept`)).toBe('OFFER_EXPIRED');
      await drainAll();
      expect(await queueStatus(w)).toEqual(['escalated']);
      expect((await get(w, made.id)).caregiverId).toBeNull();
      expect(await titles(w.owner)).toContain('Visit still uncovered');
    });

    it('waits for the last open offer before escalating', async () => {
      const w = await setup();
      const [priya, sam] = [
        await carer(w, 'Priya', 'contractor'),
        await carer(w, 'Sam', 'contractor'),
      ];
      const [p, s] = [await login(w, priya), await login(w, sam)];
      const made = await visit(w);
      await offerTo(w, made.id, priya);
      await offerTo(w, made.id, sam);
      const [one] = await ok(p, 'GET', '/me/offers');
      const [two] = await ok(s, 'GET', '/me/offers');
      await ok(p, 'POST', `/me/offers/${one.id}/decline`);
      expect(await queueStatus(w)).toEqual(['offered']);
      await ok(s, 'POST', `/me/offers/${two.id}/decline`);
      expect(await queueStatus(w)).toEqual(['escalated']);
      // Offering again resumes the search.
      await offerTo(w, made.id, priya);
      expect(await queueStatus(w)).toEqual(['offered']);
    });

    it('withdraws the other offers when a visit is filled', async () => {
      const w = await setup();
      const noah = await carer(w, 'Noah');
      const priya = await carer(w, 'Priya', 'contractor');
      const p = await login(w, priya);
      const made = await visit(w);
      await offerTo(w, made.id, priya);
      const [own] = await ok(p, 'GET', '/me/offers');
      await ok(w.owner, 'POST', `/coverage/visits/${made.id}/assign`, {
        version: (await get(w, made.id)).version,
        caregiverId: noah.id,
        overrideReason: null,
      });
      expect(await code(p, 'POST', `/me/offers/${own.id}/accept`)).toBe('OFFER_CLOSED');
      expect(await titles(p)).toContain('An offer was withdrawn');
    });

    it('withdraws offers when the visit changes or is cancelled', async () => {
      const w = await setup();
      const priya = await carer(w, 'Priya', 'contractor');
      await login(w, priya);
      const made = await visit(w);
      await offerTo(w, made.id, priya);
      await ok(
        w.owner,
        'PUT',
        `/schedule/visits/${made.id}`,
        await edit(w, made.id, { instructions: 'Only a note' }),
      );
      expect((await offers(w, made.id))[0].status).toBe('pending');
      await ok(
        w.owner,
        'PUT',
        `/schedule/visits/${made.id}`,
        await edit(w, made.id, { startMinute: 600 }),
      );
      expect((await offers(w, made.id))[0]).toMatchObject({
        status: 'withdrawn',
        closedReason: 'The visit changed',
      });
    });

    it('will not change what a contractor agreed to', async () => {
      const w = await setup();
      const priya = await carer(w, 'Priya', 'contractor');
      const p = await login(w, priya);
      const made = await visit(w);
      await offerTo(w, made.id, priya);
      const [own] = await ok(p, 'GET', '/me/offers');
      await ok(p, 'POST', `/me/offers/${own.id}/accept`);
      await ok(w.owner, 'POST', `/coverage/offers/${own.id}/confirm`);
      const url = `/schedule/visits/${made.id}`;
      expect(await code(w.owner, 'PUT', url, await edit(w, made.id, { startMinute: 600 }))).toBe(
        'OFFER_REQUIRED',
      );
      expect(
        await code(w.owner, 'PUT', url, await edit(w, made.id, { instructions: 'note' })),
      ).toBe('OK');
      expect(await code(w.owner, 'PUT', url, await edit(w, made.id, { caregiverId: null }))).toBe(
        'OK',
      );
    });

    it('refuses offers that make no sense', async () => {
      const w = await setup();
      const noah = await carer(w, 'Noah');
      const [priya, silent] = [
        await carer(w, 'Priya', 'contractor'),
        await carer(w, 'Silent', 'contractor'),
      ];
      await login(w, priya);
      await login(w, noah);
      const made = await visit(w);
      const attempt = async (person: Json, deadlineMinutes = 60) =>
        code(w.owner, 'POST', `/coverage/visits/${made.id}/offers`, {
          version: (await get(w, made.id)).version,
          caregiverId: person.id,
          deadlineMinutes,
          message: null,
        });
      expect(await attempt(silent)).toBe('VALIDATION_ERROR');
      expect(await attempt(priya, 5 * 24 * 60)).toBe('VALIDATION_ERROR');
      expect(await attempt(priya)).toBe('OK');
      expect(await attempt(priya)).toBe('OFFER_EXISTS');
      // FD-7: an employee with a sign-in may be offered the visit too.
      expect(await attempt(noah)).toBe('OK');
      expect(
        await code(w.owner, 'POST', `/coverage/visits/${made.id}/call-off`, {
          reason: 'x',
          received: null,
          version: made.version,
        }),
      ).toBe('VALIDATION_ERROR');
    });

    it('previews the effect on hours and the rest of the day (I)', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      await visit(w, { caregiverId: asha.id, startMinute: 780, endMinute: 900 });
      await visit(w, { caregiverId: asha.id, date: TUESDAY });
      const opened = await visit(w);
      const { suggestions } = await ok(w.owner, 'GET', `/coverage/visits/${opened.id}/suggestions`);
      expect(suggestions[0]).toMatchObject({
        name: 'Asha',
        outcome: 'warning',
        weeklyMinutesBefore: 240,
        weeklyMinutesAfter: 360,
        sameDay: [{ startMinute: 780, endMinute: 900 }],
      });
      expect(suggestions[0].concerns.map((item: { code: string }) => item.code)).toContain(
        'travelUnknown',
      );
    });

    it('lists people who know the client first', async () => {
      const w = await setup();
      const [asha, zoe] = [await carer(w, 'Asha'), await carer(w, 'Zoe')];
      const z = await login(w, zoe);
      const past = await visit(w, { date: '2026-01-31', caregiverId: zoe.id });
      await publish(w, '2026-01-31');
      await ok(z, 'POST', `/me/visits/${past.id}/clock-in`);
      await ok(z, 'POST', `/me/visits/${past.id}/clock-out`);
      const opened = await visit(w);
      const { suggestions } = await ok(w.owner, 'GET', `/coverage/visits/${opened.id}/suggestions`);
      const names = suggestions.map((item: { name: string }) => item.name);
      expect(names).toEqual(['Zoe', 'Asha']);
      expect(suggestions[0].reasons).toContain('Known to client');
      expect(asha.id).toBeDefined();
    });

    it.runIf(concurrent)('settles accept against expiry, and confirm against confirm', async () => {
      const w = await setup();
      const [priya, sam] = [
        await carer(w, 'Priya', 'contractor'),
        await carer(w, 'Sam', 'contractor'),
      ];
      const [p, s] = [await login(w, priya), await login(w, sam)];
      const made = await visit(w);
      await offerTo(w, made.id, priya);
      await offerTo(w, made.id, sam);
      const [one] = await ok(p, 'GET', '/me/offers');
      const [two] = await ok(s, 'GET', '/me/offers');
      await Promise.all([
        ok(p, 'POST', `/me/offers/${one.id}/accept`),
        ok(s, 'POST', `/me/offers/${two.id}/accept`),
      ]);
      const results = await Promise.all(
        [one, two].map((offer) => code(w.owner, 'POST', `/coverage/offers/${offer.id}/confirm`)),
      );
      expect(results.filter((result) => result === 'OK')).toHaveLength(1);
      const statuses = (await offers(w, made.id)).map((item: { status: string }) => item.status);
      expect(statuses.sort()).toEqual(['confirmed', 'withdrawn']);
      // Each offer keeps when it was sent and answered.
      for (const item of await offers(w, made.id)) {
        expect(item.sentText).toMatch(/\d/);
        expect(item.respondedText).toMatch(/\d/);
      }

      const other = await visit(w, { date: TUESDAY });
      await offerTo(w, other.id, priya, 10);
      const [late] = await ok(p, 'GET', '/me/offers');
      h.clock.advance(10 * 60_000);
      const [answer] = await Promise.all([
        code(p, 'POST', `/me/offers/${late.id}/accept`),
        drainAll(),
      ]);
      expect(answer).toMatch(/OFFER_EXPIRED|OFFER_CLOSED/);
      expect((await offers(w, other.id))[0].status).toBe('expired');
    });
  });

  describe('the caregiver’s own side', () => {
    it('lets a caregiver set their own weekly availability, which the office sees', async () => {
      const w = await setup();
      const priya = await carer(w, 'Priya', 'contractor');
      const p = await login(w, priya);
      expect(await ok(p, 'GET', '/me/availability')).toMatchObject({ version: 0, weekly: [] });
      const saved = await ok(p, 'PUT', '/me/availability', {
        weekly: [{ weekday: 1, startMinute: 540, endMinute: 1020 }],
        exceptions: [],
        version: 0,
      });
      expect(saved.version).toBe(1);
      expect(await ok(w.owner, 'GET', `/caregivers/${priya.id}/availability`)).toMatchObject({
        weekly: [{ weekday: 1, startMinute: 540, endMinute: 1020 }],
      });
      expect(
        await code(p, 'PUT', '/me/availability', {
          weekly: [{ weekday: 1, startMinute: 600, endMinute: 540 }],
          exceptions: [],
          version: 1,
        }),
      ).toBe('VALIDATION_ERROR');
      expect(
        await code(w.owner, 'PUT', '/me/availability', { weekly: [], exceptions: [], version: 0 }),
      ).toBe('NO_CAREGIVER_RECORD');
    });

    it('clocks a contractor in and out with no location (L)', async () => {
      const w = await setup();
      const priya = await carer(w, 'Priya', 'contractor');
      const p = await login(w, priya);
      const made = await visit(w, { date: '2026-01-31' });
      await ok(w.owner, 'POST', `/coverage/visits/${made.id}/offers`, {
        version: (await get(w, made.id)).version,
        caregiverId: priya.id,
        deadlineMinutes: 30,
        message: null,
      });
      const [own] = await ok(p, 'GET', '/me/offers');
      await ok(p, 'POST', `/me/offers/${own.id}/accept`);
      await ok(w.owner, 'POST', `/coverage/offers/${own.id}/confirm`);

      const file = await ok(w.owner, 'GET', `/clients/${w.client.id}`);
      const saved = await ok(w.owner, 'PATCH', `/clients/${w.client.id}`, {
        name: file.name,
        preferredName: null,
        dateOfBirth: null,
        serviceNotes: null,
        allergies: 'Penicillin',
        medicalNotes: 'Type 2 diabetes',
        carePlan: 'Help with breakfast; check blood sugar.',
        version: file.version,
      });
      // A save without the health fields keeps them.
      const kept = await ok(w.owner, 'PATCH', `/clients/${w.client.id}`, {
        name: file.name,
        preferredName: 'Maggie',
        dateOfBirth: null,
        serviceNotes: null,
        version: saved.version,
      });
      expect(kept).toMatchObject({ preferredName: 'Maggie', allergies: 'Penicillin' });

      h.clock.set(new Date('2026-01-31T17:12:00.000Z'));
      const before = await ok(p, 'GET', `/me/visits/${made.id}`);
      expect(before).toMatchObject({
        allergies: 'Penicillin',
        medicalNotes: 'Type 2 diabetes',
        carePlan: 'Help with breakfast; check blood sugar.',
        accessNotes: 'Key under mat',
        canClockIn: true,
        canClockOut: false,
      });
      expect(await code(p, 'POST', `/me/visits/${made.id}/clock-out`)).toBe('VALIDATION_ERROR');
      await ok(p, 'POST', `/me/visits/${made.id}/clock-in`);
      h.clock.set(new Date('2026-01-31T18:55:00.000Z'));
      // A retry changes nothing.
      await ok(p, 'POST', `/me/visits/${made.id}/clock-in`);
      const done = await ok(p, 'POST', `/me/visits/${made.id}/clock-out`);
      await ok(p, 'POST', `/me/visits/${made.id}/clock-out`);

      expect(done).toMatchObject({
        status: 'completed',
        // How to get in, and health details, are no longer theirs to see.
        accessNotes: null,
        allergies: null,
        clock: [
          { type: 'in', at: '2026-01-31 09:12' },
          { type: 'out', at: '2026-01-31 10:55' },
        ],
      });
      expect(await ok(w.owner, 'GET', `/schedule/visits/${made.id}/evidence`)).toMatchObject({
        actualMinutes: 103,
        clock: [
          { scheduledStartMinute: 540, scheduledEndMinute: 660 },
          { scheduledStartMinute: 540, scheduledEndMinute: 660 },
        ],
      });
      // Location is only ever kept for employees where the agency checks it; never for contractors.
      expect(
        await h.count(
          `clock_events WHERE visit_id = '${made.id}'
           AND (latitude IS NOT NULL OR longitude IS NOT NULL OR location_status IS NOT NULL)`,
        ),
      ).toBe(0);
    });

    it('limits when a clock can be pressed', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const a = await login(w, asha);
      const made = await visit(w, { caregiverId: asha.id });
      await publish(w);
      const clockIn = () => code(a, 'POST', `/me/visits/${made.id}/clock-in`);
      expect(await clockIn()).toBe('VALIDATION_ERROR');
      h.clock.set(new Date('2026-02-02T19:00:00.000Z'));
      expect(await clockIn()).toBe('VALIDATION_ERROR');
      h.clock.set(new Date('2026-02-02T18:59:00.000Z'));
      expect(await clockIn()).toBe('OK');
      h.clock.advance(3 * DAY);
      expect(await code(a, 'POST', `/me/visits/${made.id}/clock-out`)).toBe('VALIDATION_ERROR');
    });

    it('clocks an overnight visit in after midnight', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const a = await login(w, asha);
      const made = await visit(w, { caregiverId: asha.id, startMinute: 1380, endMinute: 1800 });
      await publish(w);
      h.clock.set(new Date('2026-02-03T08:30:00.000Z'));
      await ok(a, 'POST', `/me/visits/${made.id}/clock-in`);
      h.clock.set(new Date('2026-02-03T14:00:00.000Z'));
      expect(await ok(a, 'POST', `/me/visits/${made.id}/clock-out`)).toMatchObject({
        clock: [{ at: '2026-02-03 00:30' }, { at: '2026-02-03 06:00' }],
      });
    });

    it('refuses to alter clock evidence', async () => {
      for (const statement of [
        'UPDATE clock_events SET occurred_at = now()',
        'DELETE FROM clock_events',
        'TRUNCATE clock_events',
      ]) {
        await expect(h.exec(statement)).rejects.toThrow(/append-only/);
      }
    });

    it('shows nothing that is not theirs or not published', async () => {
      const w = await setup();
      const other = await setup();
      const [asha, noah] = [await carer(w, 'Asha'), await carer(w, 'Noah')];
      const a = await login(w, asha);
      const draft = await visit(w, { caregiverId: asha.id });
      const another = await visit(w, { caregiverId: noah.id });
      const foreign = await visit(other);
      for (const made of [draft, another, foreign]) {
        for (const [method, path, body] of [
          ['GET', ''],
          ['POST', '/clock-in'],
          ['POST', '/clock-out'],
          ['POST', '/notes', { body: 'x' }],
        ] as const) {
          const response = await call(a, method, `/me/visits/${made.id}${path}`, body);
          expect(response.statusCode, `${method} ${path}`).toBe(404);
        }
      }
      await publish(w);
      expect((await ok(a, 'GET', '/me/schedule')).visits).toMatchObject([{ id: draft.id }]);
    });

    it('keeps offers private between contractors', async () => {
      const w = await setup();
      const [priya, sam] = [
        await carer(w, 'Priya', 'contractor'),
        await carer(w, 'Sam', 'contractor'),
      ];
      const [p, s] = [await login(w, priya), await login(w, sam)];
      const made = await visit(w);
      await ok(w.owner, 'POST', `/coverage/visits/${made.id}/offers`, {
        version: (await get(w, made.id)).version,
        caregiverId: priya.id,
        deadlineMinutes: 60,
        message: null,
      });
      const [own] = await ok(p, 'GET', '/me/offers');
      expect(await ok(s, 'GET', '/me/offers')).toEqual([]);
      expect(await code(s, 'POST', `/me/offers/${own.id}/accept`)).toBe('NOT_FOUND');
    });

    it('adds notes and asks for time off', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const a = await login(w, asha);
      const made = await visit(w, { date: '2026-01-31', caregiverId: asha.id });
      await publish(w, '2026-01-31');
      const noted = await ok(a, 'POST', `/me/visits/${made.id}/notes`, { body: 'All well' });
      expect(noted.notes).toMatchObject([{ body: 'All well' }]);
      await ok(a, 'POST', '/me/time-off', {
        startsOn: MONDAY,
        endsOn: MONDAY,
        reason: 'Personal',
      });
      expect(await ok(w.owner, 'GET', '/time-off?status=pending')).toMatchObject([
        { caregiverName: 'Asha' },
      ]);
    });

    it('rejects a stale invitation recipient before creating an account or queueing email', async () => {
      const w = await setup();
      const person = await carer(w, 'Rey', null);
      const path = `/caregivers/${person.id}`;
      const editor = await h.join(w.owner, `editor@${w.label}.test`, ['scheduler']);
      const updated = await ok(editor, 'PATCH', path, {
        name: person.name,
        email: `changed@${w.label}.test`,
        phone: '604-555-0110',
        status: 'active',
        skills: [],
        preferredWeeklyMinutes: null,
        version: person.version,
      });
      const before = [await h.count('users'), await h.count('email_deliveries')];
      expect(await code(w.owner, 'POST', path + '/invitation', {})).toBe('VALIDATION_ERROR');
      const stale = await call(w.owner, 'POST', path + '/invitation', { version: person.version });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.code).toBe('CONFLICT');
      expect([await h.count('users'), await h.count('email_deliveries')]).toEqual(before);
      expect((await ok(w.owner, 'GET', path)).userId).toBeNull();
      const invited = await ok(w.owner, 'POST', path + '/invitation', { version: updated.version });
      const target = await ok(w.owner, 'GET', `/identity/accounts/${invited.userId}`);
      expect(target).toMatchObject({
        email: updated.email,
        status: 'invited',
        canLinkCaregiver: true,
      });
      const [event] = await h.context.current().query.auditLog.findMany({
        where: (row, { and, eq }) =>
          and(eq(row.entityId, person.id), eq(row.action, 'caregivers.profile.accountLinked')),
      });
      expect(event?.details).toEqual({
        changed: ['userId'],
        previousUserId: null,
        userId: target.id,
      });
    });

    /** Holds `change` uncommitted until `request` is waiting on one of its locks. */
    const racing = async <T>(change: () => Promise<unknown>, request: () => Promise<T>) => {
      let pending!: Promise<T>;
      await h.context.run(async () => {
        await change();
        pending = outside.runInAsyncScope(request);
        await expect
          .poll(
            () =>
              h.count(
                'pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))',
              ),
            { timeout: 5_000 },
          )
          .toBeGreaterThan(0);
      });
      return pending;
    };

    it.runIf(concurrent)(
      'refuses an invitation whose recipient changes while it waits for the profile',
      async () => {
        const w = await setup();
        const person = await carer(w, 'Rue', null);
        const path = `/caregivers/${person.id}`;
        const before = [await h.count('users'), await h.count('email_deliveries')];
        const response = await racing(
          () =>
            h.context
              .current()
              .execute(
                sql`update caregivers set email = 'swapped@race.test', version = version + 1 where id = ${person.id}`,
              ),
          () => call(w.owner, 'POST', `${path}/invitation`, { version: person.version }),
        );
        expect(response.statusCode).toBe(409);
        expect(response.json().error.code).toBe('CONFLICT');
        expect([await h.count('users'), await h.count('email_deliveries')]).toEqual(before);
        expect(await ok(w.owner, 'GET', path)).toMatchObject({
          email: 'swapped@race.test',
          userId: null,
        });
      },
    );

    it.runIf(concurrent)(
      'rechecks link eligibility after waiting for the account to be deactivated',
      async () => {
        const w = await setup();
        const person = await carer(w, 'Rowe', null);
        const account = await h.join(w.owner, `late@${w.label}.test`, ['caregiver']);
        const link = () =>
          call(w.owner, 'PUT', `/caregivers/${person.id}/account`, {
            userId: account.id,
            version: person.version,
          });
        const response = await racing(async () => {
          const { version } = await ok(w.owner, 'GET', `/identity/accounts/${account.id}`);
          const actor = {
            ...(await h.identity.auth.authenticate(w.owner.token)),
            requestId: 'deactivate',
          };
          await h.identity.accounts.deactivate(actor, account.id, { version });
        }, link);
        expect(response.statusCode).toBe(422);
        expect(response.json().error.message).toContain('active or invited account');
        expect((await ok(w.owner, 'GET', `/caregivers/${person.id}`)).userId).toBeNull();
      },
    );

    it('links an account that is still invited, before its owner signs in', async () => {
      const w = await setup();
      const person = await carer(w, 'Rain', null);
      const invited = (await h.invite(w.owner, `pending@${w.label}.test`, ['caregiver'])).json()
        .data;
      expect(invited).toMatchObject({ status: 'invited', canLinkCaregiver: true });
      expect(
        await ok(w.owner, 'PUT', `/caregivers/${person.id}/account`, {
          userId: invited.id,
          version: person.version,
        }),
      ).toMatchObject({ userId: invited.id });
    });

    it('rejects ineligible links and audits link, replacement and removal by identifier', async () => {
      const w = await setup();
      const person = await carer(w, 'Rory', null);
      const path = `/caregivers/${person.id}/account`;
      const scheduler = await h.join(w.owner, `scheduler@${w.label}.test`, ['scheduler']);
      const disabled = await h.join(w.owner, `inactive@${w.label}.test`, ['caregiver']);
      const disabledPath = `/identity/accounts/${disabled.id}`;
      await ok(w.owner, 'POST', disabledPath + '/deactivate', {
        version: (await ok(w.owner, 'GET', disabledPath)).version,
      });
      for (const user of [scheduler, disabled]) {
        expect((await ok(w.owner, 'GET', `/identity/accounts/${user.id}`)).canLinkCaregiver).toBe(
          false,
        );
        expect(await code(w.owner, 'PUT', path, { userId: user.id, version: person.version })).toBe(
          'VALIDATION_ERROR',
        );
      }
      const multi = await h.join(w.owner, `multi@${w.label}.test`, ['scheduler', 'caregiver']);
      const linked = await ok(w.owner, 'PUT', path, { userId: multi.id, version: person.version });
      const schedulerPath = `/identity/accounts/${scheduler.id}`;
      const withExtra = await ok(w.owner, 'PUT', schedulerPath + '/grants', {
        version: (await ok(w.owner, 'GET', schedulerPath)).version,
        roles: ['scheduler'],
        extraPermissions: ['selfService.schedule.read'],
      });
      expect(withExtra.canLinkCaregiver).toBe(true);
      const replaced = await ok(w.owner, 'PUT', path, {
        userId: scheduler.id,
        version: linked.version,
      });
      expect(await code(multi, 'GET', '/me/schedule')).toBe('NO_CAREGIVER_RECORD');
      expect(await code(scheduler, 'GET', '/me/schedule')).toBe('OK');
      await ok(w.owner, 'PUT', path, { userId: null, version: replaced.version });
      expect(await code(scheduler, 'GET', '/me/schedule')).toBe('NO_CAREGIVER_RECORD');
      const entries = await h.context.current().query.auditLog.findMany({
        where: (row, { eq }) => eq(row.entityId, person.id),
      });
      const events = entries.filter((entry) =>
        entry.action.startsWith('caregivers.profile.account'),
      );
      expect(events).toHaveLength(3);
      for (const [action, previousUserId, userId] of [
        ['accountLinked', null, multi.id],
        ['accountReplaced', multi.id, scheduler.id],
        ['accountUnlinked', scheduler.id, null],
      ] as const) {
        const event = events.find((entry) => entry.action === `caregivers.profile.${action}`);
        expect(event).toMatchObject({ actorId: w.owner.id, tenantId: w.owner.tenantId });
        expect(event?.details).toEqual({ changed: ['userId'], previousUserId, userId });
      }
    });

    it('keeps the profile invitation linked through activation and a fresh password login', async () => {
      const w = await setup();
      const person = await carer(w, 'Meera', null);
      const path = `/caregivers/${person.id}`;
      const invited = await ok(w.owner, 'POST', path + '/invitation', { version: person.version });
      expect(invited).toMatchObject({ id: person.id, userId: expect.any(String) });
      expect(await ok(w.owner, 'GET', `/identity/accounts/${invited.userId}`)).toMatchObject({
        status: 'invited',
        roles: ['caregiver'],
      });
      await h.worker.drain();
      const email = String(person.email);
      const activated = h.signedIn(
        await h.post('/api/v1/auth/invitations/accept', {
          token: h.mailer.tokenFor(email),
          name: 'Meera Patel',
          password: PASSWORD,
        }),
      );
      expect(activated.id).toBe(invited.userId);
      expect(await ok(activated, 'GET', '/me/schedule')).toMatchObject({
        name: 'Meera',
        visits: [],
      });
      const signedIn = await h.login(email);
      expect(await ok(w.owner, 'GET', path)).toMatchObject({ userId: signedIn.id });
      expect(await ok(signedIn, 'GET', '/me/schedule')).toMatchObject({
        name: 'Meera',
        visits: [],
      });
    });

    it('requires an explicit same-agency link for an existing staff sign-in, even with matching email', async () => {
      const w = await setup();
      const person = await carer(w, 'Rae', null);
      const account = await h.join(w.owner, String(person.email), ['caregiver']);
      const missing = await call(account, 'GET', '/me/schedule');
      expect(missing.statusCode).toBe(409);
      expect(missing.json().error).toMatchObject({
        code: 'NO_CAREGIVER_RECORD',
        message: expect.stringContaining('link your sign-in account'),
      });
      const path = `/caregivers/${person.id}`;
      const other = await setup();
      const foreign = await h.join(other.owner, `rae@foreign-${other.label}.test`, ['caregiver']);
      const link = (userId: string) => ({ userId, version: person.version });
      expect(await code(w.owner, 'PUT', path + '/account', link(foreign.id))).toBe(
        'VALIDATION_ERROR',
      );
      expect((await ok(w.owner, 'GET', path)).userId).toBeNull();
      await ok(w.owner, 'PUT', path + '/account', link(account.id));
      expect(await ok(account, 'GET', '/me/schedule')).toMatchObject({ name: 'Rae', visits: [] });
      expect(await code(foreign, 'GET', '/me/schedule')).toBe('NO_CAREGIVER_RECORD');
    });

    it('stops an unlinked, inactive or signed-out caregiver', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const a = await login(w, asha);
      const stranger = await h.join(w.owner, `x@${w.label}.test`, ['caregiver']);
      expect(await code(stranger, 'GET', '/me/schedule')).toBe('NO_CAREGIVER_RECORD');
      let now = await ok(w.owner, 'GET', `/caregivers/${asha.id}`);
      await ok(w.owner, 'PATCH', `/caregivers/${asha.id}`, {
        name: 'Asha',
        email: now.email,
        phone: now.phone,
        status: 'inactive',
        skills: [],
        preferredWeeklyMinutes: null,
        version: now.version,
      });
      expect(await code(a, 'GET', '/me/schedule')).toBe('NO_CAREGIVER_RECORD');
      expect((await call(a, 'GET', '/me/schedule')).json().error.message).toContain(
        'profile is not active',
      );
      now = await ok(w.owner, 'GET', `/caregivers/${asha.id}`);
      const link = (actor: SignedIn, userId: string | null) =>
        code(actor, 'PUT', `/caregivers/${asha.id}/account`, { userId, version: now.version });
      const scheduler = await h.join(w.owner, `sch@${w.label}.test`, ['scheduler']);
      expect(await link(scheduler, null)).toBe('FORBIDDEN');
      const other = await setup();
      expect(await link(w.owner, other.owner.id)).toBe('VALIDATION_ERROR');
      expect(await link(w.owner, null)).toBe('OK');
    });

    it('does not let a delegated account editor link or invite from a caregiver profile', async () => {
      const w = await setup();
      const person = await carer(w, 'Casey');
      const staff = await h.join(w.owner, `editor@${w.label}.test`, ['scheduler']);
      const account = `/identity/accounts/${staff.id}`;
      await ok(w.owner, 'PUT', account + '/grants', {
        roles: ['scheduler'],
        extraPermissions: ['identity.accounts.update', 'identity.accounts.invite'],
        version: (await ok(w.owner, 'GET', account)).version,
      });
      const path = `/caregivers/${person.id}`;
      expect(
        await code(staff, 'PUT', path + '/account', { userId: staff.id, version: person.version }),
      ).toBe('FORBIDDEN');
      expect(await code(staff, 'POST', path + '/invitation', { version: person.version })).toBe(
        'FORBIDDEN',
      );
      const admin = await h.join(w.owner, `admin@${w.label}.test`, ['admin']);
      expect(await code(admin, 'POST', path + '/invitation', { version: person.version })).toBe(
        'OK',
      );
    });

    it('links one account to one caregiver', async () => {
      const w = await setup();
      const [asha, noah] = [await carer(w, 'Asha'), await carer(w, 'Noah')];
      const a = await login(w, asha);
      expect(
        await code(w.owner, 'PUT', `/caregivers/${noah.id}/account`, {
          userId: a.id,
          version: noah.version,
        }),
      ).toBe('DUPLICATE');
      const linked = await ok(w.owner, 'GET', `/caregivers/${asha.id}`);
      expect(
        await code(w.owner, 'POST', `/caregivers/${asha.id}/invitation`, {
          version: linked.version,
        }),
      ).toBe('VALIDATION_ERROR');
    });

    it.runIf(concurrent)('records one clock-in when pressed many times together', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const a = await login(w, asha);
      const made = await visit(w, { date: '2026-01-31', caregiverId: asha.id });
      await publish(w, '2026-01-31');
      const results = await Promise.all(
        Array.from({ length: 5 }, () => code(a, 'POST', `/me/visits/${made.id}/clock-in`)),
      );
      expect(new Set(results)).toEqual(new Set(['OK']));
      expect(await h.count(`clock_events WHERE visit_id = '${made.id}'`)).toBe(1);
    });
  });

  describe('access', () => {
    const routes = (w: World, made: Json, offerId: string): Array<[Method, string, object?]> => {
      const body = {
        ...terms(w),
        date: MONDAY,
        caregiverId: null,
        overrideReason: null,
      };
      const v = `/schedule/visits/${made.id}`;
      const c = `/coverage/visits/${made.id}`;
      return [
        ['GET', v],
        ['PUT', v, { ...body, scope: 'this', version: made.version }],
        ['POST', `${v}/cancel`, { reason: 'x', scope: 'this', version: made.version }],
        ['GET', `${v}/evidence`],
        ['POST', `${c}/call-off`, { reason: 'x', received: null, version: made.version }],
        ['GET', `${c}/suggestions`],
        [
          'POST',
          `${c}/assign`,
          { version: made.version, caregiverId: made.id, overrideReason: null },
        ],
        [
          'POST',
          `${c}/offers`,
          { version: made.version, caregiverId: made.id, deadlineMinutes: 60, message: null },
        ],
        ['POST', `/coverage/offers/${offerId}/withdraw`],
        ['POST', `/coverage/offers/${offerId}/confirm`],
      ];
    };

    it('keeps agencies apart (G)', async () => {
      const [mine, theirs] = [await setup(), await setup()];
      const priya = await carer(theirs, 'Priya', 'contractor');
      await login(theirs, priya);
      const made = await visit(theirs);
      await ok(theirs.owner, 'POST', `/coverage/visits/${made.id}/offers`, {
        version: made.version,
        caregiverId: priya.id,
        deadlineMinutes: 60,
        message: null,
      });
      const [offer] = await ok(theirs.owner, 'GET', `/coverage/visits/${made.id}/offers`);
      for (const [method, url, body] of routes(theirs, made, offer.id)) {
        const response = await call(mine.owner, method, url, body);
        expect(response.statusCode, `${method} ${url}`).toBe(404);
      }
      expect(await week(mine)).toEqual([]);
      expect(await ok(mine.owner, 'GET', '/coverage')).toEqual([]);
      expect(await ok(mine.owner, 'GET', '/schedule/people')).toEqual([]);
      expect(await ok(mine.owner, 'GET', `/clients/${theirs.client.id}/visits`)).toEqual([]);
      expect(await ok(mine.owner, 'GET', `/coverage/visits/${made.id}/offers`)).toEqual([]);
    });

    it('denies office routes to caregivers and own routes to the office', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const a = await login(w, asha);
      const made = await visit(w);
      const office: Array<[Method, string, object?]> = [
        ...routes(w, made, made.id),
        ['GET', '/schedule/week'],
        ['GET', '/schedule/people'],
        ['GET', '/coverage'],
        ['GET', `/clients/${w.client.id}/visits`],
        ['GET', `/coverage/visits/${made.id}/offers`],
        ['GET', `/schedule/publication?date=${MONDAY}`],
        ['POST', '/schedule/publication', { date: MONDAY }],
        [
          'POST',
          '/schedule/visits',
          {
            ...terms(w),
            clientId: w.client.id,
            date: MONDAY,
            caregiverId: null,
            overrideReason: null,
          },
        ],
        [
          'POST',
          '/schedule/series',
          {
            ...terms(w),
            clientId: w.client.id,
            caregiverId: null,
            weekdays: [1],
            startsOn: MONDAY,
            endsOn: null,
          },
        ],
        [
          'POST',
          '/schedule/check',
          {
            visitId: null,
            clientId: w.client.id,
            date: MONDAY,
            startMinute: 1,
            endMinute: 2,
            caregiverId: asha.id,
          },
        ],
        ['PUT', `/caregivers/${asha.id}/account`, { userId: null, version: 1 }],
        ['POST', `/caregivers/${asha.id}/invitation`, { version: asha.version }],
      ];
      for (const [method, url, body] of office) {
        expect((await call(a, method, url, body)).statusCode, `${method} ${url}`).toBe(403);
      }
      const own: Array<[Method, string, object?]> = [
        ['GET', '/me/schedule'],
        ['GET', `/me/visits/${made.id}`],
        ['POST', `/me/visits/${made.id}/clock-in`],
        ['POST', `/me/visits/${made.id}/clock-out`],
        ['POST', `/me/visits/${made.id}/notes`, { body: 'x' }],
      ];
      for (const [method, url, body] of own) {
        expect((await call(w.owner, method, url, body)).statusCode, `${method} ${url}`).toBe(403);
      }
    });
  });
});
