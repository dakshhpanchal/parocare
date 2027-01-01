import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { RETRY_DELAYS_MS } from '../src/modules/notifications/domain/delivery.js';
import { retryWhenBusy } from '../src/shared/application/retry-busy.js';
import { BusyError } from '../src/shared/errors/domain-error.js';
import { createHarness, engines, type Harness, type SignedIn } from './harness.js';
import { CONTACT } from './samples.js';

/** Regression tests for remediation steps 6 and 7. The numbers are those of STEP_6_7.md. */

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';
type Json = Record<string, unknown> & { id: string; version: number };

const DAY = 24 * 60 * 60_000;
// The harness clock starts on Saturday 2026-01-31, 06:30 in Vancouver.
const MONDAY = '2026-02-02';
const WEEKS = [MONDAY, '2026-02-09', '2026-02-16', '2026-02-23'];
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-/;

/** How notices write these February dates. */
const FEB_DAY = { '02': 'Mon 2 Feb', '04': 'Wed 4 Feb', '06': 'Fri 6 Feb' } as const;

describe.each(engines)('steps 6 and 7 on $engine', ({ open, concurrent }) => {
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
  const refusal = async (actor: SignedIn, method: Method, url: string, payload?: object) => {
    const response = await call(actor, method, url, payload);
    return response.statusCode < 300
      ? { status: response.statusCode, code: 'OK', message: '' }
      : { status: response.statusCode, ...response.json().error };
  };
  const code = async (...args: Parameters<typeof call>) => (await refusal(...args)).code as string;

  const setup = async () => {
    n += 1;
    const label = `s67x${n}${concurrent ? 'p' : 'l'}`;
    const owner = await h.agency(label);
    const client: Json = await ok(owner, 'POST', '/clients', {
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
        accessNotes: null,
      },
    });
    const [place] = await ok(owner, 'GET', `/clients/${client.id}/locations`);
    return { label, owner, client, place: place as Json };
  };
  type World = Awaited<ReturnType<typeof setup>>;

  const carer = async (
    w: World,
    name: string,
    type: 'employee' | 'contractor' = 'employee',
    over: object = {},
  ): Promise<Json> => {
    const person = await ok(w.owner, 'POST', '/caregivers', {
      name,
      email: `${name.toLowerCase()}@${w.label}.test`,
      phone: '604-555-0100',
      status: 'active',
      skills: [],
      preferredWeeklyMinutes: null,
      ...over,
    });
    await ok(w.owner, 'POST', `/caregivers/${person.id}/engagements`, {
      type,
      startsOn: '2026-01-01',
      endsOn: null,
    });
    return person;
  };
  const login = async (w: World, person: Json): Promise<SignedIn> => {
    await ok(w.owner, 'POST', `/caregivers/${person.id}/invitation`, { version: person.version });
    await h.worker.drain();
    return h.signedIn(
      await h.post('/api/v1/auth/invitations/accept', {
        token: h.mailer.tokenFor(String(person.email)),
        name: String(person.name),
        password: 'correct-horse-battery',
      }),
    );
  };
  /** A contractor who can answer offers. */
  const contractor = async (w: World, name: string) => {
    const person = await carer(w, name, 'contractor');
    return { person, actor: await login(w, person) };
  };

  const terms = (w: World, over: object = {}) => ({
    locationId: w.place.id,
    startMinute: 540,
    endMinute: 660,
    service: 'Personal care',
    instructions: null,
    ...over,
  });
  const visit = (w: World, over: object = {}): Promise<Json> =>
    ok(w.owner, 'POST', '/schedule/visits', {
      ...terms(w),
      clientId: w.client.id,
      date: MONDAY,
      caregiverId: null,
      overrideReason: null,
      ...over,
    });
  /** Mondays, Wednesdays and Fridays: twelve visits. */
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
  const get = (w: World, id: string) => ok(w.owner, 'GET', `/schedule/visits/${id}`);
  const editBody = async (w: World, id: string, over: object = {}) => {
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
      changeReason: null,
      version: now.version,
      ...over,
    };
  };
  const put = async (w: World, id: string, over: object = {}) =>
    ok(w.owner, 'PUT', `/schedule/visits/${id}`, await editBody(w, id, over));
  const previewEdit = async (w: World, id: string, over: object = {}) => {
    const {
      locationId,
      startMinute,
      endMinute,
      service,
      instructions,
      caregiverId,
      date,
      version,
      scope,
    } = await editBody(w, id, { scope: 'all', ...over });
    return ok(w.owner, 'POST', `/schedule/visits/${id}/time-impact`, {
      locationId,
      startMinute,
      endMinute,
      service,
      instructions,
      caregiverId,
      date,
      version,
      scope,
    });
  };
  const tryPut = async (w: World, id: string, over: object = {}) =>
    refusal(w.owner, 'PUT', `/schedule/visits/${id}`, await editBody(w, id, over));
  const cancel = async (w: World, id: string, scope: string) =>
    ok(w.owner, 'POST', `/schedule/visits/${id}/cancel`, {
      reason: 'Moved away',
      scope,
      version: (await get(w, id)).version,
    });
  const callOff = async (w: World, id: string, over: object = {}, actor = w.owner) =>
    refusal(actor, 'POST', `/coverage/visits/${id}/call-off`, {
      reason: 'Sick',
      received: null,
      version: (await get(w, id)).version,
      ...over,
    });
  const assign = async (w: World, id: string, person: Json, overrideReason: string | null = null) =>
    refusal(w.owner, 'POST', `/coverage/visits/${id}/assign`, {
      version: (await get(w, id)).version,
      caregiverId: person.id,
      overrideReason,
    });
  const offer = async (w: World, id: string, person: Json) =>
    refusal(w.owner, 'POST', `/coverage/visits/${id}/offers`, {
      version: (await get(w, id)).version,
      caregiverId: person.id,
      deadlineMinutes: 240,
      message: null,
    });
  const offers = (w: World, id: string): Promise<Json[]> =>
    ok(w.owner, 'GET', `/coverage/visits/${id}/offers`);
  const answer = async (actor: SignedIn, reply: 'accept' | 'decline') => {
    const own = await ok(actor, 'GET', '/me/offers');
    const pending = own.find((item: { status: string }) => item.status === 'pending');
    await ok(actor, 'POST', `/me/offers/${pending.id}/${reply}`);
    return pending.id as string;
  };
  const confirm = (w: World, offerId: string) =>
    refusal(w.owner, 'POST', `/coverage/offers/${offerId}/confirm`);
  /** Offered, accepted and confirmed. */
  const place = async (w: World, id: string, who: { person: Json; actor: SignedIn }) => {
    expect((await offer(w, id, who.person)).code).toBe('OK');
    return confirm(w, await answer(who.actor, 'accept'));
  };
  const suggestion = async (w: World, id: string, person: Json) => {
    const { suggestions } = await ok(w.owner, 'GET', `/coverage/visits/${id}/suggestions`);
    return suggestions.find((item: { caregiverId: string }) => item.caregiverId === person.id);
  };
  const queue = (w: World): Promise<Array<Record<string, unknown>>> =>
    ok(w.owner, 'GET', '/coverage');
  const week = async (w: World, date = MONDAY): Promise<Json[]> =>
    (await ok(w.owner, 'GET', `/schedule/week?date=${date}`)).visits;
  /** All the visits of the four weeks, in order. */
  const month = async (w: World) => (await Promise.all(WEEKS.map((date) => week(w, date)))).flat();
  const on = async (w: World, date: string) =>
    (await month(w)).find((item) => item.date === date) as Json;
  const publish = (w: World, date = MONDAY) =>
    ok(w.owner, 'POST', '/schedule/publication', { date });
  const titles = async (actor: SignedIn): Promise<string[]> =>
    (await ok(actor, 'GET', '/notifications')).map((item: { title: string }) => item.title);
  const deactivate = async (w: World, actor: SignedIn) => {
    const url = '/identity/accounts/' + actor.id;
    const { version } = await ok(w.owner, 'GET', url);
    await ok(w.owner, 'POST', url + '/deactivate', { version });
  };
  const drainAll = async () => {
    while ((await h.worker.drain()) > 0);
  };

  const setOwner = async (w: World, id: string, userId: string | null, actor = w.owner) =>
    refusal(actor, 'PUT', `/coverage/visits/${id}/owner`, {
      userId,
      version: (await get(w, id)).version,
    });

  const lostOwner = async () => {
    const w = await setup();
    const scheduler = await h.join(w.owner, 's@' + w.label + '.test', ['scheduler']);
    const colleague = await h.join(w.owner, 'c@' + w.label + '.test', ['scheduler']);
    const made = await visit(w);
    await publish(w);
    expect((await setOwner(w, made.id, scheduler.id)).code).toBe('OK');
    await drainAll();
    expect(await queue(w)).toMatchObject([
      { owner: { id: scheduler.id }, visit: { published: true } },
    ]);
    await deactivate(w, scheduler);
    return { w, colleague, made };
  };
  const queuedChange = async (remove: boolean) => {
    const w = await setup();
    const asha = await carer(w, 'Asha');
    const actor = await login(w, asha);
    const made = await visit(w, { caregiverId: asha.id });
    await publish(w);
    await drainAll();
    const changes = remove ? { caregiverId: null } : { service: 'Meals' };
    expect(
      (await put(w, made.id, { ...changes, changeReason: 'Family request' })).unreachable,
    ).toEqual([]);
    const reminders = async () =>
      (await ok(w.owner, 'GET', '/notifications')).filter(
        (notice: Json) => notice.title === 'Please phone Asha',
      );
    expect(await reminders()).toEqual([]);
    return { w, actor, made, reminders };
  };

  it.each([true, false])(
    'R9 keeps the original visit and recipient when access is lost before a retry (removed %s)',
    async (remove) => {
      const { w, actor, reminders } = await queuedChange(remove);
      h.mailer.failing = true;
      try {
        await drainAll();
      } finally {
        h.mailer.failing = false;
      }
      await deactivate(w, actor);
      h.clock.advance(61000);
      await drainAll();
      await drainAll();
      expect(await reminders()).toMatchObject([
        { body: expect.stringMatching(/not sent.*Asha.*Mon 2 Feb, 9:00 AM/) },
      ]);
      expect((await reminders())[0].body).toContain(
        remove ? 'A visit was removed' : 'A visit changed',
      );
    },
  );

  beforeAll(async () => {
    // Twelve simultaneous saves, a held lock and an independent lock observer.
    h = await createHarness(() => open(14));
  });
  beforeEach(async () => {
    await drainAll();
    h.mailer.sent.length = 0;
    h.clock.set(new Date('2026-01-31T14:30:00.000Z'));
  });
  afterAll(async () => {
    await h.close();
  });

  describe('a series that was split (6.1)', () => {
    /** Split on the 11th: four visits at 9:00, then eight at 10:00. */
    const split = async (w: World, over: object = {}) => {
      await series(w, over);
      return put(w, (await on(w, '2026-02-11')).id, {
        startMinute: 600,
        endMinute: 720,
        scope: 'future',
      });
    };
    const statuses = async (w: World) => (await month(w)).map((item) => item.status);

    it.each([
      ['the first part', MONDAY],
      ['the later part', '2026-02-18'],
    ])('is cancelled whole from %s', async (_label, date) => {
      const w = await setup();
      expect((await split(w)).changed).toBe(8);
      expect(await cancel(w, (await on(w, date)).id, 'all')).toMatchObject({ changed: 12 });
      expect(new Set(await statuses(w))).toEqual(new Set(['cancelled']));
    });

    it('makes no more visits once an endless one is cancelled from its first part', async () => {
      const w = await setup();
      await split(w, { endsOn: null });
      await cancel(w, (await on(w, MONDAY)).id, 'all');
      for (let index = 0; index < 5; index += 1) {
        h.clock.advance(7 * DAY + 1000);
        await drainAll();
      }
      expect(await week(w, '2026-05-04')).toEqual([]);
      expect(
        await h.count(`visits WHERE client_id = '${w.client.id}' AND status <> 'cancelled'`),
      ).toBe(0);
    });

    it('is cancelled from a date on across its parts, and keeps what came before', async () => {
      const w = await setup();
      await split(w);
      expect(await cancel(w, (await on(w, '2026-02-06')).id, 'future')).toMatchObject({
        changed: 10,
      });
      expect((await statuses(w)).slice(0, 3)).toEqual(['scheduled', 'scheduled', 'cancelled']);
    });

    it('stays one series however often it is split', async () => {
      const w = await setup();
      await split(w);
      // Once in the later part, and once more in the first.
      await put(w, (await on(w, '2026-02-20')).id, { service: 'Companionship', scope: 'future' });
      await put(w, (await on(w, '2026-02-04')).id, { service: 'Meals', scope: 'future' });
      expect(
        await h.count(`visit_series WHERE client_id = '${w.client.id}' AND root_id IS NULL`),
      ).toBe(1);
      expect(await cancel(w, (await on(w, '2026-02-27')).id, 'all')).toMatchObject({ changed: 12 });
    });

    it('takes only the field that was changed, in every part', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      await split(w, { caregiverId: asha.id, endsOn: null });
      const first = await on(w, MONDAY);
      const result = await put(w, first.id, { service: 'Companionship', scope: 'all' });
      expect(result.changed).toBeGreaterThan(30);
      expect(result.leftOpen).toEqual([]);
      const all = await month(w);
      expect(new Set(all.map((item) => item.service))).toEqual(new Set(['Companionship']));
      expect(all.map((item) => item.startMinute)).toEqual([
        ...Array.from({ length: 4 }, () => 540),
        ...Array.from({ length: 8 }, () => 600),
      ]);
      // Visits made later follow the part they belong to.
      for (let index = 0; index < 4; index += 1) {
        h.clock.advance(7 * DAY + 1000);
        await drainAll();
      }
      expect((await week(w, '2026-05-04'))[0]).toMatchObject({
        startMinute: 600,
        service: 'Companionship',
        caregiverId: asha.id,
      });
    });

    it('goes on into later parts when changed from a date', async () => {
      const w = await setup();
      await split(w);
      const result = await put(w, (await on(w, '2026-02-06')).id, {
        service: 'Companionship',
        scope: 'future',
      });
      expect(result.changed).toBe(10);
      expect((await month(w)).map((item) => `${item.startMinute} ${item.service}`)).toEqual([
        ...Array.from({ length: 2 }, () => '540 Personal care'),
        ...Array.from({ length: 2 }, () => '540 Companionship'),
        ...Array.from({ length: 8 }, () => '600 Companionship'),
      ]);
    });

    describe('and gets one new time for parts that have different ones', () => {
      const twoTimes = async (over: object = {}) => {
        const w = await setup();
        await series(w, over);
        await put(w, (await on(w, '2026-02-11')).id, {
          startMinute: 840,
          endMinute: 960,
          scope: 'future',
        });
        return { w, first: await on(w, MONDAY) };
      };
      const impact = async (w: World, id: string, startMinute: number, endMinute: number) =>
        ok(
          w.owner,
          'GET',
          `/schedule/visits/${id}/time-impact?scope=all&startMinute=${startMinute}&endMinute=${endMinute}`,
        );
      const ranges = async (w: World) => [
        ...new Set((await month(w)).map((item) => `${item.startMinute}-${item.endMinute}`)),
      ];

      it('RR2 reviews replacement conflicts on published visits even without retiming', async () => {
        const w = await setup();
        const asha = await carer(w, 'Asha'),
          rina = await carer(w, 'Rina');
        await series(w, { caregiverId: asha.id, endsOn: '2026-02-06' });
        await publish(w);
        const first = await on(w, MONDAY);
        const edit = { scope: 'all', changeReason: 'Change of caregiver', caregiverId: rina.id };
        const previous = await previewEdit(w, first.id, edit);
        await visit(w, { date: '2026-02-04', caregiverId: rina.id });
        const before = await week(w);
        const current = await previewEdit(w, first.id, edit);
        expect(current.affected).toHaveLength(3);
        expect(current.lostAssignments).toMatchObject([
          {
            date: '2026-02-04',
            caregiverName: 'Asha',
            reason: expect.stringMatching(/already assigned/i),
          },
        ]);
        expect(current.token).not.toBe(previous.token);
        for (const confirmedTimes of [null, previous.token]) {
          expect((await tryPut(w, first.id, { ...edit, confirmedTimes })).code).toBe(
            'TIMES_DIFFER',
          );
        }
        expect(await week(w)).toEqual(before);
        expect(await put(w, first.id, { ...edit, confirmedTimes: current.token })).toMatchObject({
          changed: 3,
          leftOpen: [{ date: '2026-02-04' }],
        });
      });

      it.each([false, true])(
        'RR2 RR3 review and save agree for service changes with retiming %s',
        async (retime) => {
          const w = await setup();
          const asha = await carer(w, 'Asha');
          await series(w, { caregiverId: asha.id, endsOn: '2026-02-06' });
          const first = await on(w, MONDAY),
            later = await on(w, '2026-02-04');
          const times = retime ? { startMinute: 840, endMinute: 960 } : {};
          if (retime) await put(w, later.id, { ...times, scope: 'future' });
          await publish(w);
          const url = '/caregivers/' + asha.id + '/engagements';
          const [old] = await ok(w.owner, 'GET', url);
          await ok(w.owner, 'PATCH', url + '/' + old.id, {
            type: 'employee',
            startsOn: old.startsOn,
            endsOn: '2026-02-03',
            version: old.version,
          });
          const edit = { scope: 'all', service: 'Meals', changeReason: 'Plan update', ...times };
          const before = await week(w);
          const preview = await previewEdit(w, first.id, edit);
          expect(preview.lostAssignments).toMatchObject([
            { date: '2026-02-04' },
            { date: '2026-02-06' },
          ]);
          expect(preview.token).toBeTruthy();
          expect((await previewEdit(w, first.id, edit)).token).toBe(preview.token);
          expect((await tryPut(w, first.id, edit)).code).toBe('TIMES_DIFFER');
          expect(
            (
              await tryPut(w, first.id, {
                ...edit,
                service: 'Other',
                confirmedTimes: preview.token,
              })
            ).code,
          ).toBe('TIMES_DIFFER');
          expect(await week(w)).toEqual(before);
          expect(await put(w, first.id, { ...edit, confirmedTimes: preview.token })).toMatchObject({
            changed: 3,
          });
          expect(await get(w, later.id)).toMatchObject({
            published: true,
            service: 'Meals',
            caregiverId: null,
            ...times,
          });
        },
      );

      it('R3 binds the reviewed losses to the actual proposed range and eligibility', async () => {
        const w = await setup();
        const asha = await carer(w, 'Asha');
        await series(w, { caregiverId: asha.id });
        const first = await on(w, MONDAY);
        const later = await on(w, '2026-02-11');
        await put(w, later.id, { startMinute: 840, endMinute: 960, scope: 'future' });
        for (const date of WEEKS) await publish(w, date);
        const before = await impact(w, first.id, 480, 660);
        expect(before.lostAssignments).toEqual([]);
        await visit(w, {
          date: later.date,
          startMinute: 510,
          endMinute: 570,
          caregiverId: asha.id,
        });
        const after = await impact(w, first.id, 480, 660);
        expect(after.token).toBeTruthy();
        expect(after.token).not.toBe(before.token);
        expect(after.lostAssignments).toMatchObject([
          {
            visitId: later.id,
            date: later.date,
            caregiverName: 'Asha',
            reason: expect.stringMatching(/already assigned/i),
          },
        ]);
        const edit = { scope: 'all', startMinute: 480, changeReason: 'New routine' };
        expect((await tryPut(w, first.id, { ...edit, confirmedTimes: before.token })).code).toBe(
          'TIMES_DIFFER',
        );
        expect(await get(w, later.id)).toMatchObject({ startMinute: 840, caregiverId: asha.id });
        expect(await get(w, first.id)).toMatchObject({ startMinute: 540, caregiverId: asha.id });
        expect(await put(w, first.id, { ...edit, confirmedTimes: after.token })).toMatchObject({
          leftOpen: [{ date: later.date }],
        });
        expect(await get(w, later.id)).toMatchObject({
          startMinute: 480,
          caregiverId: null,
          published: true,
        });
        expect(await get(w, first.id)).toMatchObject({ startMinute: 480, caregiverId: asha.id });
      });

      it('changes nothing until someone agrees, and says what they would replace', async () => {
        const { w, first } = await twoTimes();
        const before = await month(w);
        // Only the start: 14:00 to 16:00 must not become 8:00 to 16:00.
        const refused = await tryPut(w, first.id, { startMinute: 480, scope: 'all' });
        expect(refused).toMatchObject({ status: 409, code: 'TIMES_DIFFER' });
        expect(refused.message).toContain('9:00 AM–11:00 AM (4 visits, 2 Feb 2026 to 9 Feb 2026)');
        expect(refused.message).toContain('2:00 PM–4:00 PM (8 visits, 11 Feb 2026 to 27 Feb 2026)');
        expect(refused.message).toContain('give all of them 8:00 AM–11:00 AM');
        expect(await month(w)).toEqual(before);

        const { groups, token } = await impact(w, first.id, 480, 660);
        expect(groups).toEqual([
          { startMinute: 540, endMinute: 660, visits: 4, from: MONDAY, to: '2026-02-09' },
          {
            startMinute: 840,
            endMinute: 960,
            visits: 8,
            from: '2026-02-11',
            to: '2026-02-27',
          },
        ]);
        const all = { startMinute: 480, scope: 'all', confirmedTimes: token };
        expect(await put(w, first.id, all)).toMatchObject({ changed: 12 });
        expect(await ranges(w)).toEqual(['480-660']);
        expect(
          await h.count(
            `audit_log WHERE action = 'scheduling.series.timesReplaced' AND entity_id = '${first.id}'`,
          ),
        ).toBe(1);
      });

      it('asks again when another time or other visits were agreed to', async () => {
        const { w, first } = await twoTimes();
        const { token } = await impact(w, first.id, 480, 660);
        const agreed = { scope: 'all', confirmedTimes: token };
        expect((await tryPut(w, first.id, { ...agreed, startMinute: 500 })).code).toBe(
          'TIMES_DIFFER',
        );
        await cancel(w, (await on(w, '2026-02-27')).id, 'this');
        expect((await tryPut(w, first.id, { ...agreed, startMinute: 480 })).code).toBe(
          'TIMES_DIFFER',
        );
        expect(await ranges(w)).toEqual(['540-660', '840-960']);
      });

      it('counts visits an endless series still has to make', async () => {
        const { w, first } = await twoTimes({ endsOn: null });
        // Every visit made so far from the 11th on is edited on its own, so only new ones count.
        await h.exec(`UPDATE visits SET is_exception = true
          WHERE client_id = '${w.client.id}' AND date >= '2026-02-11'`);
        const { groups, token } = await impact(w, first.id, 480, 660);
        expect(groups).toMatchObject([{ visits: 4 }, { visits: 0, from: '2026-02-11', to: null }]);
        expect(token).not.toBeNull();
      });

      it('shows matching visits too and refuses a stale token after the ranges converge', async () => {
        const { w, first } = await twoTimes();
        const { groups, token } = await impact(w, first.id, 840, 960);
        expect(groups).toHaveLength(2);
        expect(token).toBeTruthy();
        const edit = { startMinute: 840, endMinute: 960, scope: 'all' };
        expect((await tryPut(w, first.id, edit)).code).toBe('TIMES_DIFFER');
        await put(w, (await on(w, '2026-02-11')).id, {
          startMinute: 540,
          endMinute: 660,
          scope: 'future',
        });
        expect((await tryPut(w, first.id, { ...edit, confirmedTimes: token })).code).toBe(
          'TIMES_DIFFER',
        );
        expect(await ranges(w)).toEqual(['540-660']);
      });

      it('does not ask when they all have the same times', async () => {
        const { w, first } = await twoTimes();
        const later = await on(w, '2026-02-18');
        expect((await tryPut(w, later.id, { startMinute: 850, scope: 'future' })).code).toBe('OK');
        const plain = await setup();
        await series(plain);
        const only = await on(plain, MONDAY);
        expect(await impact(plain, only.id, 480, 660)).toMatchObject({ token: null });
        expect(await put(plain, only.id, { startMinute: 480, scope: 'all' })).toMatchObject({
          changed: 12,
        });
        // Anything but the time needs no agreement either.
        expect((await tryPut(w, first.id, { service: 'Meals', scope: 'all' })).code).toBe('OK');
      });

      it('shows the impact only to staff of the agency who may change series', async () => {
        const { w, first } = await twoTimes();
        const other = await setup();
        const caregiver = await login(w, await carer(w, 'Asha'));
        const url = `/schedule/visits/${first.id}/time-impact?scope=all&startMinute=480&endMinute=660`;
        expect((await refusal(caregiver, 'GET', url)).status).toBe(403);
        expect((await refusal(other.owner, 'GET', url)).status).toBe(404);
      });
    });

    it('says so when nothing was changed for the rest of the series', async () => {
      const w = await setup();
      await series(w);
      expect((await tryPut(w, (await on(w, MONDAY)).id, { scope: 'all' })).message).toContain(
        'Nothing was changed',
      );
    });

    it('does not use a reason given for one caregiver to override for another', async () => {
      const w = await setup();
      const [asha, noah] = [await carer(w, 'Asha'), await carer(w, 'Noah')];
      const type = await ok(w.owner, 'POST', '/credential-types', {
        name: 'First Aid',
        mandatory: true,
      });
      expect(type.id).toBeDefined();
      await series(w);
      const first = await on(w, MONDAY);
      await put(w, first.id, { caregiverId: asha.id, overrideReason: 'Renewal booked' });
      const edit = { caregiverId: noah.id, scope: 'all' };
      expect((await tryPut(w, first.id, edit)).code).toBe('TIMES_DIFFER');
      const review = await previewEdit(w, first.id, edit);
      const result = await put(w, first.id, { ...edit, confirmedTimes: review.token });
      expect(result.leftOpen).toHaveLength(12);
      expect((await get(w, first.id)).caregiverId).toBeNull();
    });

    it('leaves completed visits exactly as they were', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const actor = await login(w, asha);
      await split(w, { caregiverId: asha.id });
      await publish(w);
      h.clock.set(new Date('2026-02-02T17:10:00.000Z'));
      const done = await on(w, MONDAY);
      await ok(actor, 'POST', `/me/visits/${done.id}/clock-in`);
      await ok(actor, 'POST', `/me/visits/${done.id}/clock-out`);
      const before = await get(w, done.id);
      expect(before.status).toBe('completed');
      const later = await on(w, '2026-02-18');
      await put(w, later.id, { service: 'Meals', scope: 'all', changeReason: 'New care plan' });
      expect(await cancel(w, later.id, 'all')).toMatchObject({ changed: 11 });
      expect(await get(w, done.id)).toEqual(before);
    });

    it.runIf(concurrent)('misses nothing when it is split and cancelled at once', async () => {
      for (let round = 0; round < 6; round += 1) {
        const w = await setup();
        await series(w);
        const [first, middle] = [await on(w, MONDAY), await on(w, '2026-02-13')];
        const change = await editBody(w, middle.id, { service: 'Meals', scope: 'future' });
        const results = await Promise.all([
          code(w.owner, 'PUT', `/schedule/visits/${middle.id}`, change),
          code(w.owner, 'POST', `/schedule/visits/${first.id}/cancel`, {
            reason: 'x',
            scope: 'all',
            version: first.version,
          }),
        ]);
        // The cancellation always gets everything. The change came first or was refused.
        expect(results[1]).toBe('OK');
        expect(['OK', 'CONFLICT', 'VALIDATION_ERROR']).toContain(results[0]);
        expect(new Set(await statuses(w))).toEqual(new Set(['cancelled']));
      }
    });
  });

  describe('a visit moved to another day (6.1b)', () => {
    /** Wednesday the 4th. Monday's visit was moved to Thursday the 5th. */
    const moved = async () => {
      const w = await setup();
      await series(w);
      const { id } = await on(w, MONDAY);
      await put(w, id, { date: '2026-02-05' });
      h.clock.advance(4 * DAY);
      return { w, id };
    };

    it.each(['another visit', 'the moved visit'])(
      'is cancelled with the series from %s',
      async (from) => {
        const { w, id } = await moved();
        const chosen = from === 'the moved visit' ? id : (await on(w, '2026-02-13')).id;
        expect(await cancel(w, chosen, 'all')).toMatchObject({ changed: 12 });
        expect((await get(w, id)).status).toBe('cancelled');
      },
    );

    it('counts from the day it is on now', async () => {
      const { w, id } = await moved();
      expect(await cancel(w, id, 'future')).toMatchObject({ changed: 11 });
      expect((await on(w, '2026-02-04')).status).toBe('scheduled');
      expect((await get(w, id)).status).toBe('cancelled');
    });
  });

  describe('times and service (6.2, 6.5)', () => {
    /** As versions before this one could leave it. */
    const old = async (w: World, over: string, caregiverId: string | null = null) => {
      const made = await visit(w, { caregiverId });
      await h.exec(`UPDATE visits SET ${over} WHERE id = '${made.id}'`);
      return made;
    };

    it('refuses the same start and end when a time is changed', async () => {
      const w = await setup();
      const made = await visit(w);
      expect((await tryPut(w, made.id, { endMinute: 540 })).status).toBe(422);
      expect((await tryPut(w, made.id, { endMinute: 540 + 1440 })).status).toBe(422);
      expect((await tryPut(w, made.id, { startMinute: 1320, endMinute: 1800 })).code).toBe('OK');
    });

    it('leaves an older 24-hour visit usable until its times are changed', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const made = await old(w, 'end_minute = 1980', asha.id);
      expect((await tryPut(w, made.id, { caregiverId: null })).code).toBe('OK');
      expect((await tryPut(w, made.id, { startMinute: 600, endMinute: 2040 })).status).toBe(422);
    });

    it('requires a service for new visits, and keeps older ones without usable', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      for (const service of [null, '', '  ']) {
        const body = { ...terms(w), service, clientId: w.client.id, caregiverId: null };
        expect(
          await code(w.owner, 'POST', '/schedule/visits', {
            ...body,
            date: MONDAY,
            overrideReason: null,
          }),
        ).toBe('VALIDATION_ERROR');
        expect(
          await code(w.owner, 'POST', '/schedule/series', {
            ...body,
            weekdays: [1],
            startsOn: MONDAY,
            endsOn: null,
          }),
        ).toBe('VALIDATION_ERROR');
      }
      const made = await old(w, 'service = NULL', asha.id);
      expect((await tryPut(w, made.id, { caregiverId: null })).code).toBe('OK');
      expect((await tryPut(w, made.id, { service: 'Meals' })).code).toBe('OK');
      expect(await tryPut(w, made.id, { service: null })).toMatchObject({
        status: 422,
        message: 'Enter the service',
      });
    });
  });

  describe('changing a published visit (6.3)', () => {
    it('needs a reason, and keeps it with what changed', async () => {
      const w = await setup();
      const [asha, noah] = [await carer(w, 'Asha'), await carer(w, 'Noah')];
      const made = await visit(w, { caregiverId: asha.id });
      // Nobody was told about a draft, so it can be changed freely.
      expect((await tryPut(w, made.id, { startMinute: 550 })).code).toBe('OK');
      await publish(w);
      const change = { endMinute: 690, caregiverId: noah.id };
      for (const changeReason of [null, undefined]) {
        expect(await tryPut(w, made.id, { ...change, changeReason })).toMatchObject({
          status: 422,
          code: 'CHANGE_REASON_REQUIRED',
        });
      }
      expect((await get(w, made.id)).endMinute).toBe(660);
      await put(w, made.id, { ...change, changeReason: 'The family asked for more time' });
      // Saving without changing anything changes nothing, so it needs no reason.
      expect((await tryPut(w, made.id)).code).toBe('OK');
      expect(await ok(w.owner, 'GET', `/schedule/visits/${made.id}/changes`)).toMatchObject([
        {
          reason: 'The family asked for more time',
          at: '2026-01-31 06:30',
          changes: [
            { field: 'time', before: '9:10 AM–11:00 AM', after: '9:10 AM–11:30 AM' },
            { field: 'caregiver', before: 'Asha', after: 'Noah' },
          ],
        },
      ]);
      const [entry] = await ok(w.owner, 'GET', `/schedule/visits/${made.id}/changes`);
      expect(entry.by).toBeTruthy();
      // The audit log names fields, never the text.
      expect(await h.count(`audit_log WHERE details::text LIKE '%family asked%'`)).toBe(0);
    });

    it('needs one for a series as soon as one of its visits is published', async () => {
      const w = await setup();
      await series(w);
      await publish(w);
      const draft = await on(w, '2026-02-18');
      expect(draft.published).toBe(false);
      const before = await month(w);
      expect((await tryPut(w, draft.id, { service: 'Meals', scope: 'all' })).code).toBe(
        'CHANGE_REASON_REQUIRED',
      );
      expect(await month(w)).toEqual(before);
      // From this visit on, none was published.
      expect((await tryPut(w, draft.id, { service: 'Meals', scope: 'future' })).code).toBe('OK');
      const all = { service: 'Companionship', scope: 'all', changeReason: 'New care plan' };
      expect((await tryPut(w, draft.id, all)).code).toBe('OK');
      const { id } = await on(w, MONDAY);
      expect(await ok(w.owner, 'GET', `/schedule/visits/${id}/changes`)).toHaveLength(1);
    });

    it('cannot be rewritten, or read by another agency or a caregiver', async () => {
      const [w, other] = [await setup(), await setup()];
      const asha = await carer(w, 'Asha');
      const actor = await login(w, asha);
      const made = await visit(w, { caregiverId: asha.id });
      await publish(w);
      await put(w, made.id, { service: 'Meals', changeReason: 'Asked for' });
      const url = `/schedule/visits/${made.id}/changes`;
      expect((await refusal(other.owner, 'GET', url)).status).toBe(404);
      expect((await refusal(actor, 'GET', url)).status).toBe(403);
      for (const statement of [
        `UPDATE visit_change_history SET reason = 'x'`,
        'DELETE FROM visit_change_history',
        'TRUNCATE visit_change_history',
      ]) {
        await expect(h.exec(statement)).rejects.toThrow(/append-only/);
      }
    });

    it('takes what the family agreed as the reason for a move', async () => {
      const w = await setup();
      const made = await visit(w);
      await publish(w);
      await ok(w.owner, 'POST', `/coverage/visits/${made.id}/move`, {
        date: '2026-02-04',
        startMinute: 600,
        endMinute: 720,
        familyAgreement: 'Amy said Wednesday works',
        version: (await get(w, made.id)).version,
      });
      expect(await ok(w.owner, 'GET', `/schedule/visits/${made.id}/changes`)).toMatchObject([
        {
          reason: 'Amy said Wednesday works',
          changes: [{ field: 'date', before: MONDAY, after: '2026-02-04' }, { field: 'time' }],
        },
      ]);
    });
  });

  describe('publishing and messages (6.6, 6.7, 6.9)', () => {
    it('names who is told and who has to be phoned, before and after', async () => {
      const w = await setup();
      const [asha, ben, noah] = [
        await carer(w, 'Asha'),
        await carer(w, 'Ben'),
        await carer(w, 'Noah'),
      ];
      const actor = await login(w, noah);
      // Invited, but never signed in: nothing sent to them would arrive.
      await ok(w.owner, 'POST', `/caregivers/${ben.id}/invitation`, { version: ben.version });
      for (const [index, person] of [asha, ben, noah].entries()) {
        await visit(w, {
          caregiverId: person.id,
          startMinute: 540 + index * 150,
          endMinute: 660 + index * 150,
        });
      }
      const lists = {
        notified: ['Noah'],
        publishedEarlier: [],
        unreachable: ['Asha', 'Ben'],
        caregivers: 1,
        ready: 3,
      };
      expect(await ok(w.owner, 'GET', `/schedule/publication?date=${MONDAY}`)).toMatchObject(lists);
      expect(await publish(w)).toMatchObject(lists);
      expect(await titles(actor)).toContain('Your schedule was published');
      // Pressed again, or by a colleague: nobody new is told, and who to phone is still there.
      const again = { ...lists, notified: [], publishedEarlier: ['Noah'], caregivers: 0, ready: 0 };
      expect(await publish(w)).toMatchObject(again);
      expect(await ok(w.owner, 'GET', `/schedule/publication?date=${MONDAY}`)).toMatchObject(again);
      expect((await titles(actor)).filter((title) => title.includes('published'))).toHaveLength(1);
    });

    it('keeps earlier published days in the audience but does not publish old drafts', async () => {
      const w = await setup();
      const [asha, ben] = [await carer(w, 'Asha'), await carer(w, 'Ben')];
      await visit(w, { caregiverId: asha.id });
      await publish(w);
      const draft = await visit(w, { caregiverId: ben.id });
      h.clock.set(new Date('2026-02-04T14:00:00Z'));
      expect(await publish(w)).toMatchObject({
        ready: 0,
        alreadyPublished: 1,
        unreachable: ['Asha'],
      });
      expect(await get(w, draft.id)).toMatchObject({ published: false });
    });

    it('keeps who to phone from the whole week when one visit is added later', async () => {
      const w = await setup();
      const [asha, ben] = [await carer(w, 'Asha'), await carer(w, 'Ben')];
      await visit(w, { caregiverId: asha.id });
      await publish(w);
      await visit(w, { caregiverId: ben.id, startMinute: 700, endMinute: 760 });
      expect(await publish(w)).toMatchObject({ ready: 1, unreachable: ['Asha', 'Ben'] });
    });

    it.runIf(concurrent)('tells both of two people publishing at once the same', async () => {
      const w = await setup();
      const [asha, noah] = [await carer(w, 'Asha'), await carer(w, 'Noah')];
      const actor = await login(w, noah);
      await visit(w, { caregiverId: asha.id });
      await visit(w, { caregiverId: noah.id, startMinute: 700, endMinute: 760 });
      const results = await Promise.all([publish(w), publish(w), publish(w)]);
      for (const result of results) {
        expect(result.unreachable).toEqual(['Asha']);
        expect([...result.notified, ...result.publishedEarlier]).toEqual(['Noah']);
      }
      expect(results.filter((result) => result.notified.length > 0)).toHaveLength(1);
      expect((await titles(actor)).filter((title) => title.includes('published'))).toHaveLength(1);
    });

    describe('a published visit that changes for someone without an account', () => {
      const phone = async (actor: SignedIn) =>
        (await ok(actor, 'GET', '/notifications')).filter((item: { title: string }) =>
          item.title.startsWith('Please phone'),
        );

      it('asks whoever changed it to phone them', async () => {
        const w = await setup();
        const [asha, ben] = [await carer(w, 'Asha'), await carer(w, 'Ben')];
        const scheduler = await h.join(w.owner, `s@${w.label}.test`, ['scheduler']);
        const made = await visit(w, { caregiverId: asha.id });
        await put(w, made.id, { startMinute: 550 });
        // Not published yet, so she has heard nothing that could be wrong now.
        expect(await phone(w.owner)).toEqual([]);
        await publish(w);
        const body = await editBody(w, made.id, { startMinute: 560, changeReason: 'Family' });
        await ok(scheduler, 'PUT', `/schedule/visits/${made.id}`, body);
        expect(await phone(scheduler)).toMatchObject([
          { title: 'Please phone Asha', body: expect.stringContaining('Now Mon 2 Feb, 9:20 AM') },
        ]);
        expect(await phone(scheduler)).not.toMatchObject([
          { body: expect.stringContaining('Margaret') },
        ]);
        expect(await phone(w.owner)).toEqual([]);
        expect(await put(w, made.id, { caregiverId: ben.id, changeReason: 'Swap' })).toMatchObject({
          unreachable: ['Asha', 'Ben'],
        });
        expect((await phone(w.owner)).map((item: { title: string }) => item.title).sort()).toEqual([
          'Please phone Asha',
          'Please phone Ben',
        ]);
      });

      it('returns the phone list for new instructions and cancellation', async () => {
        const w = await setup();
        const asha = await carer(w, 'Asha');
        const made = await visit(w, { caregiverId: asha.id });
        await publish(w);
        expect(
          await put(w, made.id, { instructions: 'Ring twice', changeReason: 'Family request' }),
        ).toMatchObject({ unreachable: ['Asha'] });
        expect(await cancel(w, made.id, 'this')).toMatchObject({ unreachable: ['Asha'] });
        expect(await phone(w.owner)).toHaveLength(2);
      });

      it('asks once for a whole series, and not for someone with an account', async () => {
        const w = await setup();
        const [asha, noah] = [await carer(w, 'Asha'), await carer(w, 'Noah')];
        const actor = await login(w, noah);
        await series(w, { caregiverId: asha.id });
        await series(w, { caregiverId: noah.id, startMinute: 700, endMinute: 760 });
        for (const date of WEEKS) {
          await publish(w, date);
        }
        for (const minute of [540, 700]) {
          const item = (await week(w)).find((one) => one.startMinute === minute) as Json;
          await put(w, item.id, { startMinute: minute + 5, scope: 'all', changeReason: 'x' });
        }
        expect(await phone(w.owner)).toMatchObject([
          { title: 'Please phone Asha', body: expect.stringContaining('12 changed') },
        ]);
        expect(await titles(actor)).toContain('Your schedule changed');
      });

      it('does not ask to phone the person who just called off', async () => {
        const w = await setup();
        const asha = await carer(w, 'Asha');
        const made = await visit(w, { caregiverId: asha.id });
        await publish(w);
        expect((await callOff(w, made.id)).code).toBe('OK');
        expect(await phone(w.owner)).toEqual([]);
      });
    });

    it('never shows a person an internal id', async () => {
      const w = await setup();
      const made = await visit(w);
      const stale = await editBody(w, made.id, { startMinute: 550 });
      await put(w, made.id, { startMinute: 555 });
      const missing = '00000000-0000-4000-8000-000000000000';
      const url = `/schedule/visits/${made.id}`;
      const answers = [
        await refusal(w.owner, 'PUT', url, stale),
        await refusal(w.owner, 'POST', `${url}/cancel`, { reason: 'x', scope: 'this', version: 1 }),
        await refusal(w.owner, 'POST', `${url}/extra-travel`, { agreed: true, version: 1 }),
        await refusal(w.owner, 'PUT', `/coverage/visits/${made.id}/owner`, {
          userId: null,
          version: 1,
        }),
        await refusal(w.owner, 'GET', `/schedule/visits/${missing}`),
        await refusal(w.owner, 'GET', `/coverage/visits/${missing}/suggestions`),
      ];
      expect(answers.map((item) => item.code)).toEqual([
        'CONFLICT',
        'CONFLICT',
        'CONFLICT',
        'CONFLICT',
        'NOT_FOUND',
        'NOT_FOUND',
      ]);
      for (const { message } of answers) {
        expect(message).not.toMatch(UUID);
      }
      expect(answers[0]?.message).toContain('Someone else changed the visit');
    });

    it.runIf(concurrent)('publishes while whole series are changed and cancelled', async () => {
      const w = await setup();
      for (let index = 0; index < 24; index += 1) {
        await series(w, {
          startMinute: 300 + index * 20,
          endMinute: 310 + index * 20,
          weekdays: [1, 2, 3, 4, 5],
        });
      }
      const mondays = (await week(w)).filter((item) => item.date === MONDAY);
      const results = await Promise.all([
        code(w.owner, 'POST', '/schedule/publication', { date: MONDAY }),
        ...mondays.map(async (item, index) =>
          index % 2
            ? code(w.owner, 'POST', `/schedule/visits/${item.id}/cancel`, {
                reason: 'x',
                scope: 'all',
                version: item.version,
              })
            : code(w.owner, 'PUT', `/schedule/visits/${item.id}`, {
                ...terms(w),
                startMinute: item.startMinute,
                endMinute: item.endMinute,
                service: 'Meals',
                date: MONDAY,
                caregiverId: null,
                scope: 'all',
                overrideReason: null,
                changeReason: 'x',
                version: item.version,
              }),
        ),
        code(w.owner, 'POST', '/schedule/publication', { date: MONDAY }),
      ]);
      // One can find its visit published meanwhile. None fails, and none is left half done.
      expect(results[0]).toBe('OK');
      expect(results.filter((result) => !['OK', 'CONFLICT'].includes(result))).toEqual([]);
    });

    it.runIf(concurrent)(
      'tries again when the database ends one of two waiting changes',
      async () => {
        const w = await setup();
        const ids = [await visit(w), await visit(w, { startMinute: 700, endMinute: 760 })].map(
          (item) => item.id,
        );
        const { context: database } = h;
        const both = (order: string[], attempts: { count: number }) =>
          database.run(async () => {
            attempts.count += 1;
            for (const id of order) {
              await database
                .current()
                .execute(sql`SELECT id FROM visits WHERE id = ${id} FOR UPDATE`);
              await new Promise((resolve) => setTimeout(resolve, 150));
            }
            return 'done';
          });
        const counts = { count: 0 };
        const plain = await Promise.allSettled([
          both(ids, counts),
          both([...ids].reverse(), counts),
        ]);
        const failed = plain.filter((result) => result.status === 'rejected');
        expect(failed).toHaveLength(1);
        expect(failed[0]?.reason).toBeInstanceOf(BusyError);
        expect(String(failed[0]?.reason)).not.toContain('deadlock');

        const again = { count: 0 };
        expect(
          await Promise.all([
            retryWhenBusy(() => both(ids, again)),
            retryWhenBusy(() => both([...ids].reverse(), again)),
          ]),
        ).toEqual(['done', 'done']);
        expect(again.count).toBe(3);
      },
    );
  });

  describe('replacing a contractor (7.1b)', () => {
    it('confirms another contractor after a call-off, and keeps the first in the history', async () => {
      const w = await setup();
      const [priya, sam] = [await contractor(w, 'Priya'), await contractor(w, 'Sam')];
      const made = await visit(w);
      expect((await place(w, made.id, priya)).code).toBe('OK');
      expect((await callOff(w, made.id)).code).toBe('OK');
      h.clock.advance(1000);
      expect((await place(w, made.id, sam)).code).toBe('OK');
      expect(await get(w, made.id)).toMatchObject({
        caregiverName: 'Sam',
        assignedAs: 'contractor',
      });
      expect(await offers(w, made.id)).toMatchObject([
        { caregiverName: 'Sam', status: 'confirmed', endedText: null, closedReason: null },
        {
          caregiverName: 'Priya',
          status: 'confirmed',
          endedText: '2026-01-31 06:30',
          closedReason: 'Called off',
        },
      ]);
      // Neither is told anything untrue about whose visit it is.
      expect(await ok(priya.actor, 'GET', '/me/offers')).toMatchObject([
        { status: 'confirmed', ended: true },
      ]);
      expect(await ok(sam.actor, 'GET', '/me/offers')).toMatchObject([
        { status: 'confirmed', ended: false },
      ]);
    });

    it('confirms the same contractor again after the visit was made open', async () => {
      const w = await setup();
      const priya = await contractor(w, 'Priya');
      const made = await visit(w);
      await place(w, made.id, priya);
      await put(w, made.id, { caregiverId: null, changeReason: 'New time' });
      expect((await offers(w, made.id))[0]).toMatchObject({ closedReason: 'Taken off the visit' });
      expect((await suggestion(w, made.id, priya.person)).offer).toMatchObject({ status: 'ended' });
      expect((await place(w, made.id, priya)).code).toBe('OK');
    });

    it('confirms another after the first became an employee and was taken off', async () => {
      const w = await setup();
      const [priya, sam] = [await contractor(w, 'Priya'), await contractor(w, 'Sam')];
      const made = await visit(w);
      // She accepts as a contractor, and is an employee by the time it is confirmed.
      await offer(w, made.id, priya.person);
      const accepted = await answer(priya.actor, 'accept');
      const url = `/caregivers/${priya.person.id}/engagements`;
      const [old] = await ok(w.owner, 'GET', url);
      const { type, startsOn, version } = old;
      await ok(w.owner, 'PATCH', `${url}/${old.id}`, {
        type,
        startsOn,
        endsOn: '2026-01-31',
        version,
      });
      await ok(w.owner, 'POST', url, { type: 'employee', startsOn: '2026-02-01', endsOn: null });
      expect((await confirm(w, accepted)).code).toBe('OK');
      expect(await get(w, made.id)).toMatchObject({
        caregiverId: priya.person.id,
        assignedAs: 'employee',
      });

      await put(w, made.id, { caregiverId: null, changeReason: 'Asked to' });
      expect((await place(w, made.id, sam)).code).toBe('OK');
      expect(await get(w, made.id)).toMatchObject({
        caregiverId: sam.person.id,
        assignedAs: 'contractor',
      });
      const list = await offers(w, made.id);
      expect(
        list.map((item) => [item.caregiverName, item.status, item.endedText !== null]),
      ).toEqual(
        expect.arrayContaining([
          ['Priya', 'confirmed', true],
          ['Sam', 'confirmed', false],
        ]),
      );
    });

    it('lets an employee replace a contractor', async () => {
      const w = await setup();
      const [priya, noah] = [await contractor(w, 'Priya'), await carer(w, 'Noah')];
      const made = await visit(w);
      await place(w, made.id, priya);
      await callOff(w, made.id);
      expect((await assign(w, made.id, noah)).code).toBe('OK');
      expect(await queue(w)).toEqual([]);
    });

    it('still allows only one contractor at a time', async () => {
      const w = await setup();
      const [priya, sam] = [await contractor(w, 'Priya'), await contractor(w, 'Sam')];
      const made = await visit(w);
      await place(w, made.id, priya);
      await expect(
        h.exec(`INSERT INTO visit_offers (id, tenant_id, visit_id, caregiver_id, deadline_at, status,
            created_at, updated_at, created_by, updated_by)
          SELECT gen_random_uuid(), tenant_id, id, '${sam.person.id}', now(), 'confirmed',
            now(), now(), created_by, created_by FROM visits WHERE id = '${made.id}'`),
      ).rejects.toThrow(/visit_offers_confirmed_uidx/);
    });

    it.runIf(concurrent)('confirms one of two replacements pressed together', async () => {
      const w = await setup();
      const people = [
        await contractor(w, 'Priya'),
        await contractor(w, 'Sam'),
        await contractor(w, 'Kim'),
      ] as const;
      const made = await visit(w);
      await place(w, made.id, people[0]);
      await callOff(w, made.id);
      const accepted: string[] = [];
      for (const who of people.slice(1)) {
        await offer(w, made.id, who.person);
        accepted.push(await answer(who.actor, 'accept'));
      }
      const results = await Promise.all(accepted.map((id) => confirm(w, id)));
      expect(results.filter((result) => result.code === 'OK')).toHaveLength(1);
      expect(
        (await offers(w, made.id)).filter((item) => item.status === 'confirmed' && !item.endedText),
      ).toHaveLength(1);
    });
  });

  describe('who called off (7.1)', () => {
    /** Asha was on Monday's visit and called off. */
    const calledOff = async (over: object = {}) => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const made = await visit(w, { caregiverId: asha.id, ...over });
      expect((await callOff(w, made.id)).code).toBe('OK');
      return { w, asha, id: made.id };
    };
    const correct = async (w: World, id: string, over: object = {}, actor = w.owner) => {
      const [item] = await ok(w.owner, 'GET', `/coverage/visits/${id}/call-offs`);
      return refusal(actor, 'POST', `/coverage/call-offs/${item.id}/correction`, {
        reason: 'It was Noah who called',
        version: item.version,
        ...over,
      });
    };

    it('cannot be put back on the visit in any way', async () => {
      const { w, asha, id } = await calledOff();
      expect(await suggestion(w, id, asha)).toMatchObject({
        outcome: 'blocked',
        concerns: [
          expect.objectContaining({ code: 'availabilityUnknown' }),
          { severity: 'block', code: 'calledOff', message: 'This caregiver called off this visit' },
        ].reverse(),
      });
      const blocked = { status: 422, code: 'ASSIGNMENT_BLOCKED' };
      expect(await assign(w, id, asha)).toMatchObject(blocked);
      // Not even with a reason: only missing or expired credentials can be overridden.
      expect(await assign(w, id, asha, 'They can come after all')).toMatchObject(blocked);
      expect(await tryPut(w, id, { caregiverId: asha.id })).toMatchObject(blocked);
      // Another time on the same day is still the day they cannot come.
      expect(
        await tryPut(w, id, { caregiverId: asha.id, startMinute: 900, endMinute: 960 }),
      ).toMatchObject(blocked);
      const { clientId, date, startMinute, endMinute } = await get(w, id);
      const slot = { visitId: id, clientId, date, startMinute, endMinute, caregiverId: asha.id };
      expect(await ok(w.owner, 'POST', '/schedule/check', slot)).toMatchObject({
        outcome: 'blocked',
        overridable: false,
      });
    });

    it('is left off that visit when the whole series is given to them', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      await series(w, { caregiverId: asha.id });
      const { id } = await on(w, '2026-02-04');
      await callOff(w, id);
      const first = await on(w, MONDAY);
      await put(w, first.id, { caregiverId: null });
      const result = await put(w, first.id, { caregiverId: asha.id, scope: 'all' });
      // The visit called off is an exception by then, so the series leaves it alone.
      expect(result.leftOpen).toEqual([]);
      expect((await get(w, id)).caregiverId).toBeNull();
      const own = await put(w, id, { caregiverId: null, service: 'Meals' });
      expect(own.visit.caregiverId).toBeNull();
      await put(w, first.id, { caregiverId: null });
      const forced = await tryPut(w, id, { caregiverId: asha.id, scope: 'all' });
      expect(forced.code).toBe('OK');
      expect((await get(w, id)).caregiverId).toBeNull();
    });

    it('cannot be offered it either, as a contractor', async () => {
      const w = await setup();
      const priya = await contractor(w, 'Priya');
      const made = await visit(w);
      await place(w, made.id, priya);
      await callOff(w, made.id);
      expect(await offer(w, made.id, priya.person)).toMatchObject({
        status: 422,
        message: 'This caregiver called off this visit',
      });
    });

    it('is refused at confirmation if an accepted offer is all that is left', async () => {
      const w = await setup();
      const priya = await contractor(w, 'Priya');
      const made = await visit(w);
      await offer(w, made.id, priya.person);
      const id = await answer(priya.actor, 'accept');
      await h.exec(`INSERT INTO call_offs (id, tenant_id, visit_id, caregiver_id, reason, visit_date,
          created_at, updated_at, created_by, updated_by)
        SELECT gen_random_uuid(), tenant_id, id, '${priya.person.id}', 'Sick', date,
          now(), now(), created_by, created_by FROM visits WHERE id = '${made.id}'`);
      expect((await confirm(w, id)).code).toBe('ASSIGNMENT_BLOCKED');
      expect((await get(w, made.id)).caregiverId).toBeNull();
    });

    it('can still take the client’s other visits', async () => {
      const { w, asha } = await calledOff();
      const other = await visit(w, { date: '2026-02-03' });
      expect((await assign(w, other.id, asha)).code).toBe('OK');
    });

    it('is looked at again when the visit moves to another day', async () => {
      const { w, asha, id } = await calledOff();
      await put(w, id, { date: '2026-02-05' });
      expect(await suggestion(w, id, asha)).toMatchObject({
        outcome: 'warning',
        concerns: expect.arrayContaining([
          {
            severity: 'warning',
            code: 'calledOff',
            message: 'Called off this visit when it was on 2 Feb 2026',
          },
        ]),
      });
      // Back on the day they could not come.
      await put(w, id, { date: MONDAY });
      expect((await assign(w, id, asha)).code).toBe('ASSIGNMENT_BLOCKED');
      // Moving it and putting them on it in one go is judged on the new day.
      expect((await tryPut(w, id, { date: '2026-02-05', caregiverId: asha.id })).code).toBe('OK');
      expect((await get(w, id)).problems).toEqual([]);
    });

    it('can be assigned again once the call-off is corrected, which stays on record', async () => {
      const { w, asha, id } = await calledOff();
      expect((await correct(w, id, { reason: ' ' })).status).toBe(422);
      expect((await correct(w, id, { version: 9 })).code).toBe('CONFLICT');
      expect((await correct(w, id)).code).toBe('OK');
      expect((await correct(w, id)).message).toBe('This call-off was already corrected');
      // Correcting puts nobody back by itself.
      expect((await get(w, id)).caregiverId).toBeNull();
      expect(await queue(w)).toMatchObject([{ reason: 'Unassigned' }]);
      expect((await assign(w, id, asha)).code).toBe('OK');
      const [item] = await ok(w.owner, 'GET', `/coverage/visits/${id}/call-offs`);
      expect(item).toMatchObject({
        caregiverName: 'Asha',
        reason: 'Sick',
        correctionReason: 'It was Noah who called',
        correctedText: '2026-01-31 06:30',
      });
      expect(
        await h.count(
          `audit_log WHERE action = 'coverage.callOff.corrected' AND entity_id = '${item.id}'`,
        ),
      ).toBe(1);
      // A second, real one counts again.
      await callOff(w, id);
      expect((await assign(w, id, asha)).code).toBe('ASSIGNMENT_BLOCKED');
    });

    it('keeps corrections to staff of the same agency who record call-offs', async () => {
      const { w, asha, id } = await calledOff();
      const other = await setup();
      const actor = await login(w, asha);
      expect((await correct(w, id, {}, other.owner)).status).toBe(404);
      expect((await correct(w, id, {}, actor)).status).toBe(403);
      expect((await refusal(actor, 'GET', `/coverage/visits/${id}/call-offs`)).status).toBe(403);
      expect(await ok(other.owner, 'GET', `/coverage/visits/${id}/call-offs`)).toEqual([]);
    });

    it('is flagged where an older version let them back on', async () => {
      const { w, asha, id } = await calledOff();
      await h.exec(
        `UPDATE visits SET caregiver_id = '${asha.id}', assigned_as = 'employee' WHERE id = '${id}'`,
      );
      expect(await get(w, id)).toMatchObject({ problems: [{ code: 'calledOff' }] });
      expect(await queue(w)).toMatchObject([{ status: 'problem' }]);
      await correct(w, id);
      expect(await queue(w)).toEqual([]);
    });

    it.runIf(concurrent)('never ends up back on it when two people act at once', async () => {
      for (let round = 0; round < 6; round += 1) {
        const w = await setup();
        const asha = await carer(w, 'Asha');
        const made = await visit(w, { caregiverId: asha.id });
        const results = await Promise.all([
          callOff(w, made.id),
          tryPut(w, made.id, { startMinute: 545 }),
          assign(w, made.id, asha),
        ]);
        expect(results.every((result) => result.status < 500)).toBe(true);
        if (results[0].code === 'OK') {
          expect((await get(w, made.id)).caregiverId).toBeNull();
        }
      }
    });
  });

  describe('when the call came in (7.3)', () => {
    it('keeps it apart from when it was entered', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const made = await visit(w, { caregiverId: asha.id });
      const received = (date: string, minute: number) => ({ received: { date, minute } });
      expect(await callOff(w, made.id, received('2026-01-31', 391))).toMatchObject({
        status: 422,
        message: 'The time the call was received can’t be in the future',
      });
      expect((await callOff(w, made.id, { received: undefined })).status).toBe(422);
      expect((await callOff(w, made.id, received('2026-01-30', 1290))).code).toBe('OK');
      expect(await ok(w.owner, 'GET', `/coverage/visits/${made.id}/call-offs`)).toMatchObject([
        { receivedText: '2026-01-30 21:30', recordedText: '2026-01-31 06:30' },
      ]);
    });

    it('takes "just now" as the moment it is saved', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const made = await visit(w, { caregiverId: asha.id });
      await callOff(w, made.id);
      expect(await ok(w.owner, 'GET', `/coverage/visits/${made.id}/call-offs`)).toMatchObject([
        { receivedText: '2026-01-31 06:30', recordedText: '2026-01-31 06:30' },
      ]);
    });

    it('is not for visits that are over', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const [morning, yesterday] = [
        await visit(w, { date: '2026-01-31', caregiverId: asha.id }),
        await visit(w, {
          date: '2026-01-31',
          startMinute: 700,
          endMinute: 760,
          caregiverId: asha.id,
        }),
      ];
      // 10:59, a minute before the end, and then the end.
      h.clock.set(new Date('2026-01-31T19:00:00.000Z'));
      expect(await callOff(w, morning.id)).toMatchObject({ status: 422 });
      h.clock.set(new Date('2026-01-31T18:59:00.000Z'));
      // It has begun, so when the call really came in has to be said.
      expect((await callOff(w, morning.id)).message).toContain('Enter when the call came in');
      expect((await callOff(w, morning.id, { reason: ' ' })).status).toBe(422);
      const received = { date: '2026-01-31', minute: 610 };
      expect((await callOff(w, morning.id, { received })).code).toBe('OK');
      h.clock.advance(DAY);
      expect((await callOff(w, yesterday.id)).message).toContain('This visit is over');
      expect((await get(w, yesterday.id)).caregiverId).toBe(asha.id);
    });

    it('uses actual instants at the start and through the spring clock change', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const made = await visit(w, {
        date: '2026-03-07',
        startMinute: 1320,
        endMinute: 1590,
        caregiverId: asha.id,
      });
      h.clock.set(new Date('2026-03-08T06:00:00Z'));
      expect((await callOff(w, made.id)).message).toContain('Enter when the call came in');
      // 02:30 did not exist, so the agency clock moves the end to 03:30.
      h.clock.set(new Date('2026-03-08T10:15:00Z'));
      expect(await get(w, made.id)).toMatchObject({ started: true, ended: false });
      const received = { date: '2026-03-08', minute: 190 };
      expect((await callOff(w, made.id, { received })).code).toBe('OK');
      h.clock.set(new Date('2026-03-08T10:30:00Z'));
      expect(await get(w, made.id)).toMatchObject({ ended: true });
    });

    it('can be recorded and covered after midnight while an overnight visit runs', async () => {
      const w = await setup();
      const [asha, noah] = [await carer(w, 'Asha'), await carer(w, 'Noah')];
      const night = { date: '2026-01-31', startMinute: 1320, endMinute: 1800 };
      const first = await visit(w, { ...night, caregiverId: asha.id });
      const second = await visit(w, { ...night, caregiverId: noah.id });
      await publish(w, '2026-01-31');
      // 00:45, five hours and a quarter before it ends.
      h.clock.set(new Date('2026-02-01T08:45:00.000Z'));
      expect(await get(w, first.id)).toMatchObject({ started: true, ended: false });
      const received = { date: '2026-02-01', minute: 30 };
      expect((await callOff(w, first.id, { received })).code).toBe('OK');
      expect(await queue(w)).toMatchObject([
        { status: 'uncovered', visit: { id: first.id }, owner: { id: w.owner.id } },
      ]);
      const ben = await carer(w, 'Ben');
      expect((await assign(w, first.id, ben)).code).toBe('OK');
      expect(await queue(w)).toEqual([]);
      // 06:00, when it ends.
      h.clock.set(new Date('2026-02-01T14:00:00.000Z'));
      expect((await callOff(w, second.id, { received })).message).toContain('This visit is over');
      expect(await get(w, second.id)).toMatchObject({ caregiverId: noah.id, ended: true });
    });

    it('is not for a visit the caregiver has clocked in to', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const actor = await login(w, asha);
      const made = await visit(w, { caregiverId: asha.id });
      await publish(w);
      h.clock.set(new Date('2026-02-02T17:10:00.000Z'));
      await ok(actor, 'POST', `/me/visits/${made.id}/clock-in`);
      const received = { date: MONDAY, minute: 545 };
      expect((await callOff(w, made.id, { received })).message).toContain('has clocked in');
      expect(await get(w, made.id)).toMatchObject({ status: 'in_progress', caregiverId: asha.id });
    });

    it('refuses a date from long before the visit', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const made = await visit(w, { caregiverId: asha.id });
      // Twelve weeks before the 2nd of February is the 10th of November.
      for (const date of ['1926-02-01', '2019-01-01', '2025-01-31', '2025-11-09']) {
        const refused = await callOff(w, made.id, { received: { date, minute: 1439 } });
        expect(refused).toMatchObject({ status: 422 });
        expect(refused.message).toContain('more than 12 weeks before the visit');
      }
      expect((await get(w, made.id)).caregiverId).toBe(asha.id);
      const received = { date: '2025-11-10', minute: 0 };
      expect((await callOff(w, made.id, { received })).code).toBe('OK');
      // One planned further ahead can be called off from the moment it was made.
      const far = await visit(w, { date: '2026-09-07', caregiverId: asha.id });
      const justBefore = { date: '2026-01-31', minute: 389 };
      const refused = await callOff(w, far.id, { received: justBefore });
      expect(refused.status).toBe(422);
      expect(refused.message).toContain('before this visit was created');
      expect((await get(w, far.id)).caregiverId).toBe(asha.id);
      const atCreation = { date: '2026-01-31', minute: 390 };
      expect((await callOff(w, far.id, { received: atCreation })).code).toBe('OK');
    });

    it('is not a way to put an employee on a visit that has ended', async () => {
      const w = await setup();
      const [asha, noah] = [await carer(w, 'Asha'), await carer(w, 'Noah')];
      const today = { date: '2026-01-31' };
      const open = await visit(w, today);
      const held = await visit(w, {
        ...today,
        startMinute: 700,
        endMinute: 720,
        caregiverId: asha.id,
      });
      const over = 'This visit is over';
      h.clock.set(new Date('2026-01-31T18:59:00.000Z'));
      expect((await assign(w, open.id, noah)).code).toBe('OK');
      await put(w, open.id, { caregiverId: null, changeReason: 'x' });
      h.clock.set(new Date('2026-01-31T21:00:00.000Z'));
      expect((await assign(w, open.id, noah)).message).toContain(over);
      for (const [id, caregiverId] of [
        [open.id, noah.id],
        [held.id, noah.id],
      ] as const) {
        const refused = await tryPut(w, id, { caregiverId, changeReason: 'x' });
        expect(refused.message).toContain(over);
      }
      expect(
        (
          await refusal(w.owner, 'POST', '/schedule/visits', {
            ...terms(w),
            ...today,
            clientId: w.client.id,
            caregiverId: noah.id,
            overrideReason: null,
          })
        ).message,
      ).toContain(over);
      expect(
        (
          await tryPut(w, open.id, {
            caregiverId: noah.id,
            startMinute: 900,
            endMinute: 960,
            changeReason: 'Late',
          })
        ).message,
      ).toContain(over);
      // A series that starts today: today's is over, so it is left open, and the rest are not.
      const made = await series(w, {
        startsOn: today.date,
        endsOn: '2026-02-14',
        weekdays: [6],
        caregiverId: noah.id,
      });
      expect(made).toMatchObject({ created: 3, leftOpen: [{ date: today.date }] });
      expect(made.leftOpen[0].reason).toContain(over);
    });

    it('leaves today’s visit alone when its series gets someone after it ended', async () => {
      const w = await setup();
      const noah = await carer(w, 'Noah');
      await series(w, { startsOn: '2026-01-31', endsOn: '2026-02-14', weekdays: [6] });
      h.clock.set(new Date('2026-01-31T21:00:00.000Z'));
      const later = await on(w, '2026-02-07');
      expect(await put(w, later.id, { caregiverId: noah.id, scope: 'all' })).toMatchObject({
        changed: 2,
        leftOpen: [],
      });
      expect((await week(w, '2026-01-31')).map((item) => item.caregiverId)).toEqual([null]);
    });
  });

  describe('suggestions (7.2, 7.4, 7.5)', () => {
    it('shows the latest offer to each person', async () => {
      const w = await setup();
      const [priya, sam] = [await contractor(w, 'Priya'), await contractor(w, 'Sam')];
      const made = await visit(w);
      const offerOf = async (person: Json) => (await suggestion(w, made.id, person)).offer;
      expect(await offerOf(priya.person)).toBeNull();
      await offer(w, made.id, priya.person);
      expect(await offerOf(priya.person)).toEqual({
        status: 'pending',
        deadlineText: '2026-01-31 10:30',
        respondedText: null,
      });
      expect(await offerOf(sam.person)).toBeNull();
      await answer(priya.actor, 'decline');
      expect(await offerOf(priya.person)).toMatchObject({
        status: 'declined',
        respondedText: '2026-01-31 06:30',
      });
      h.clock.advance(1000);
      await offer(w, made.id, priya.person);
      await answer(priya.actor, 'accept');
      expect(await offerOf(priya.person)).toMatchObject({ status: 'accepted' });
      h.clock.advance(1000);
      await offer(w, made.id, sam.person);
      h.clock.advance(5 * 60 * 60_000);
      // Too late even before the timer has run.
      expect(await offerOf(sam.person)).toMatchObject({ status: 'expired' });
    });

    it('calls only someone with the credentials and skills qualified', async () => {
      const w = await setup();
      await ok(w.owner, 'POST', '/skills', { name: 'Lifting' });
      const [able, unable] = [
        await carer(w, 'Able', 'employee', { skills: ['Lifting'] }),
        await carer(w, 'Unable'),
      ];
      const stranger = await ok(w.owner, 'POST', '/caregivers', {
        name: 'Stranger',
        email: null,
        phone: '604-555-0100',
        status: 'active',
        skills: ['Lifting'],
        preferredWeeklyMinutes: null,
      });
      const needs = await ok(w.owner, 'GET', `/clients/${w.client.id}/requirements`);
      await ok(w.owner, 'PUT', `/clients/${w.client.id}/requirements`, {
        serviceType: null,
        serviceFrequency: null,
        preferences: null,
        careNotes: null,
        requiredCredentialTypeIds: [],
        requiredSkills: ['Lifting'],
        excludedCaregiverIds: [],
        priority: 'EP1',
        hasPets: false,
        smokingHome: false,
        genderPreference: null,
        genderStrict: false,
        version: needs.version,
      });
      const made = await visit(w);
      expect((await suggestion(w, made.id, able)).reasons).toContain('Qualified');
      // A missing skill is a block, and cannot be overridden.
      expect(await suggestion(w, made.id, unable)).toMatchObject({ outcome: 'blocked' });
      expect((await suggestion(w, made.id, unable)).reasons).not.toContain('Qualified');
      expect((await assign(w, made.id, unable, 'please')).code).toBe('ASSIGNMENT_BLOCKED');
      const nobody = await suggestion(w, made.id, stranger);
      expect(nobody).toMatchObject({ outcome: 'blocked', reasons: [] });
    });

    it('refuses a man at confirmation when "only women" was saved after he accepted', async () => {
      const w = await setup();
      const sam = await contractor(w, 'Sam');
      const made = await visit(w);
      await offer(w, made.id, sam.person);
      const id = await answer(sam.actor, 'accept');
      await ok(w.owner, 'PUT', `/clients/${w.client.id}/requirements`, {
        serviceType: null,
        serviceFrequency: null,
        preferences: null,
        careNotes: null,
        requiredCredentialTypeIds: [],
        requiredSkills: [],
        excludedCaregiverIds: [],
        priority: 'EP1',
        hasPets: false,
        smokingHome: false,
        genderPreference: 'female',
        genderStrict: true,
        version: (await ok(w.owner, 'GET', `/clients/${w.client.id}/requirements`)).version,
      });
      expect((await suggestion(w, made.id, sam.person)).outcome).toBe('blocked');
      const refused = await confirm(w, id);
      expect(refused.code).toBe('ASSIGNMENT_BLOCKED');
      expect(refused.message).toContain('only a female caregiver');
    });
  });

  describe('escalation and who is responsible (7.8)', () => {
    const states = async (w: World) => (await queue(w)).map((item) => item.status);
    it('escalates when the last live offer is withdrawn, not before', async () => {
      const w = await setup();
      const [priya, sam] = [await contractor(w, 'Priya'), await contractor(w, 'Sam')];
      const scheduler = await h.join(w.owner, `s@${w.label}.test`, ['scheduler']);
      const made = await visit(w);
      await offer(w, made.id, priya.person);
      await offer(w, made.id, sam.person);
      const withdraw = async (name: string) => {
        const live = (await offers(w, made.id)).find((item) => item.caregiverName === name);
        await ok(w.owner, 'POST', `/coverage/offers/${live?.id}/withdraw`);
      };
      await withdraw('Priya');
      expect(await states(w)).toEqual(['offered']);
      expect(await titles(scheduler)).not.toContain('Visit still uncovered');
      await withdraw('Sam');
      expect(await states(w)).toEqual(['escalated']);
      expect(await titles(scheduler)).toContain('Visit still uncovered');
      expect((await get(w, made.id)).caregiverId).toBeNull();
    });

    it('stays escalated when it is edited, until there is a new offer', async () => {
      const w = await setup();
      const [asha, priya] = [await carer(w, 'Asha'), await contractor(w, 'Priya')];
      const made = await visit(w);
      const escalate = async () => {
        await offer(w, made.id, priya.person);
        await answer(priya.actor, 'decline');
        expect(await states(w)).toEqual(['escalated']);
      };
      await escalate();
      const edits = [{ startMinute: 550 }, { date: '2026-02-03' }, { service: 'Meals' }];
      for (const change of [...edits, { instructions: 'Ring twice' }]) {
        expect((await put(w, made.id, change)).visit, JSON.stringify(change)).toMatchObject({
          escalated: true,
        });
      }
      expect(await states(w)).toEqual(['escalated']);
      await offer(w, made.id, priya.person);
      expect(await states(w)).toEqual(['offered']);
      await answer(priya.actor, 'decline');
      expect(await states(w)).toEqual(['escalated']);
      expect((await assign(w, made.id, asha)).code).toBe('OK');
      expect((await get(w, made.id)).escalated).toBe(false);
    });

    it('escalates when changing the visit withdraws them', async () => {
      const w = await setup();
      const priya = await contractor(w, 'Priya');
      const made = await visit(w);
      await offer(w, made.id, priya.person);
      expect((await put(w, made.id, { startMinute: 600 })).visit).toMatchObject({
        escalated: true,
        version: (await get(w, made.id)).version,
      });
      expect(await states(w)).toEqual(['escalated']);
      // Covering it ends that, and so does cancelling another like it.
      const other = await visit(w, { date: '2026-02-03' });
      await offer(w, other.id, priya.person);
      await cancel(w, other.id, 'this');
      expect((await get(w, other.id)).escalated).toBe(false);
    });

    it('does not escalate a visit by time alone', async () => {
      const w = await setup();
      await visit(w, { date: '2026-02-01' });
      h.clock.advance(DAY - 60 * 60_000);
      await drainAll();
      expect(await states(w)).toEqual(['uncovered']);
    });

    it('makes whoever starts looking responsible until it is covered', async () => {
      const w = await setup();
      const [asha, noah] = [await carer(w, 'Asha'), await carer(w, 'Noah')];
      const priya = await contractor(w, 'Priya');
      const scheduler = await h.join(w.owner, `s@${w.label}.test`, ['scheduler']);
      const made = await visit(w, { caregiverId: asha.id });
      const opened = await visit(w, { date: '2026-02-03' });
      expect(await queue(w)).toMatchObject([{ owner: null }]);

      await callOff(w, made.id, {}, scheduler);
      const ownerOf = async (id: string) =>
        (await queue(w)).find((item) => (item.visit as Json).id === id)?.owner as Json | null;
      expect((await ownerOf(made.id))?.id).toBe(scheduler.id);
      // An offer by someone else does not take it from them.
      await offer(w, made.id, priya.person);
      expect((await ownerOf(made.id))?.id).toBe(scheduler.id);
      await offer(w, opened.id, priya.person);
      expect((await ownerOf(opened.id))?.id).toBe(w.owner.id);

      await assign(w, made.id, noah);
      expect(await h.count(`visits WHERE id = '${made.id}' AND cover_owner_id IS NULL`)).toBe(1);
      expect(await setOwner(w, made.id, w.owner.id)).toMatchObject({ status: 422 });
    });

    it('is handed over, and told to the person who gets it', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const caregiver = await login(w, asha);
      const scheduler = await h.join(w.owner, `s@${w.label}.test`, ['scheduler']);
      const other = await setup();
      const made = await visit(w);
      const people = await ok(w.owner, 'GET', '/coverage/staff');
      expect(people.map((item: { id: string }) => item.id).sort()).toEqual(
        [w.owner.id, scheduler.id].sort(),
      );
      expect((await setOwner(w, made.id, scheduler.id)).code).toBe('OK');
      expect(await titles(scheduler)).toContain('You are finding cover for a visit');
      // Not a caregiver, and nobody of another agency.
      for (const id of [caregiver.id, other.owner.id]) {
        expect((await setOwner(w, made.id, id)).status).toBe(422);
      }
      expect((await setOwner(w, made.id, w.owner.id, caregiver)).status).toBe(403);
      expect((await setOwner(w, made.id, other.owner.id, other.owner)).status).toBe(404);
      expect((await refusal(caregiver, 'GET', '/coverage/staff')).status).toBe(403);
      expect((await setOwner(w, made.id, null)).code).toBe('OK');
      expect(await queue(w)).toMatchObject([{ owner: null }]);
      expect(
        await h.count(
          `audit_log WHERE action = 'scheduling.visit.coverOwnerChanged' AND entity_id = '${made.id}'`,
        ),
      ).toBe(2);
    });

    it('counts nobody as responsible who can no longer do it', async () => {
      const w = await setup();
      const priya = await contractor(w, 'Priya');
      const scheduler = await h.join(w.owner, `s@${w.label}.test`, ['scheduler']);
      const made = await visit(w);
      await setOwner(w, made.id, scheduler.id);
      await h.exec(`UPDATE users SET status = 'deactivated' WHERE id = '${scheduler.id}'`);
      expect(await queue(w)).toMatchObject([{ owner: null }]);
      // The next person to act on it takes it on.
      await offer(w, made.id, priya.person);
      expect(await queue(w)).toMatchObject([{ owner: { id: w.owner.id } }]);
    });

    describe('when that person can no longer do it', () => {
      /** Two uncovered visits a scheduler is finding cover for, with a colleague looking on. */
      const handled = async () => {
        const w = await setup();
        const asha = await carer(w, 'Asha');
        const scheduler = await h.join(w.owner, `s@${w.label}.test`, ['scheduler']);
        const colleague = await h.join(w.owner, `c@${w.label}.test`, ['scheduler']);
        const made = [
          await visit(w, { caregiverId: asha.id }),
          await visit(w, { caregiverId: asha.id, date: '2026-02-03' }),
        ];
        for (const { id } of made) {
          expect((await callOff(w, id, {}, scheduler)).code).toBe('OK');
        }
        await drainAll();
        return { w, asha, scheduler, colleague, made };
      };
      const account = async (w: World, id: string) =>
        (await ok(w.owner, 'GET', `/identity/accounts/${id}`)) as Json;
      const owners = async (w: World) =>
        (await queue(w)).map((item) => (item.owner as Json | null)?.id ?? null);
      const news = 'Someone else is finding cover now';

      it.each([true, false])(
        'R6 repairs once when the edit runs before the event: %s',
        async (editFirst) => {
          const { w, colleague, made } = await lostOwner();
          if (!editFirst) await drainAll();
          await put(w, made.id, { service: 'Meals', changeReason: 'Correction' });
          expect(await owners(w)).toEqual([w.owner.id]);
          expect((await titles(colleague)).filter((title) => title === news)).toHaveLength(1);
          await drainAll();
          expect(await owners(w)).toEqual([w.owner.id]);
          expect((await titles(colleague)).filter((title) => title === news)).toHaveLength(1);
        },
      );

      it('gives their visits to whoever deactivated them, and tells coverage staff once', async () => {
        const { w, scheduler, colleague, made } = await handled();
        expect(await owners(w)).toEqual([scheduler.id, scheduler.id]);
        const { version } = await account(w, scheduler.id);
        await ok(w.owner, 'POST', `/identity/accounts/${scheduler.id}/deactivate`, { version });
        await drainAll();
        expect(await owners(w)).toEqual([w.owner.id, w.owner.id]);
        for (const actor of [w.owner, colleague]) {
          const told = (await ok(actor, 'GET', '/notifications')).filter(
            (item: { title: string }) => item.title === news,
          );
          expect(told).toMatchObject([
            { body: expect.stringContaining('responsible for 2 visits') },
          ]);
        }
        expect(
          await h.count(`audit_log WHERE action = 'scheduling.visit.coverOwnerChanged'
            AND actor_id = '${w.owner.id}' AND entity_id IN ('${made[0]?.id}', '${made[1]?.id}')`),
        ).toBe(2);
        // Coming back does not take them away again.
        const again = await account(w, scheduler.id);
        await ok(w.owner, 'POST', `/identity/accounts/${scheduler.id}/reactivate`, {
          version: again.version,
        });
        await drainAll();
        expect(await owners(w)).toEqual([w.owner.id, w.owner.id]);
      });

      it('does the same when only their access changes, and nothing when they keep it', async () => {
        const { w, scheduler, colleague } = await handled();
        const grant = async (roles: string[]) =>
          ok(w.owner, 'PUT', `/identity/accounts/${scheduler.id}/grants`, {
            roles,
            extraPermissions: [],
            version: (await account(w, scheduler.id)).version,
          });
        await grant(['admin']);
        await grant(['scheduler']);
        await drainAll();
        expect(await owners(w)).toEqual([scheduler.id, scheduler.id]);
        await grant(['caregiver']);
        await drainAll();
        expect(await owners(w)).toEqual([w.owner.id, w.owner.id]);
        expect((await titles(colleague)).filter((title) => title === news)).toHaveLength(1);
      });

      it.runIf(concurrent)('leaves none behind when they call off at that moment', async () => {
        const { w, asha, scheduler } = await handled();
        const extra = await Promise.all(
          ['2026-02-04', '2026-02-05', '2026-02-06'].map((date) =>
            visit(w, { date, caregiverId: asha.id }),
          ),
        );
        const { version } = await account(w, scheduler.id);
        await Promise.all([
          ...extra.map((item) => callOff(w, item.id, {}, scheduler)),
          ok(w.owner, 'POST', `/identity/accounts/${scheduler.id}/deactivate`, { version }),
        ]);
        await drainAll();
        const found = await owners(w);
        expect(found.length).toBeGreaterThanOrEqual(2);
        expect(new Set(found)).toEqual(new Set([w.owner.id]));
      });
    });

    it('puts a published open shift in someone’s care and requires a handover', async () => {
      const w = await setup();
      const made = await visit(w);
      await publish(w);
      expect(await queue(w)).toMatchObject([{ owner: { id: w.owner.id } }]);
      expect((await get(w, made.id)).version).toBe(made.version + 1);
      expect((await setOwner(w, made.id, null)).status).toBe(422);
      expect(await queue(w)).toMatchObject([{ owner: { id: w.owner.id } }]);
    });

    it('takes responsibility for a previously published open shift without publishing it again', async () => {
      const w = await setup();
      const made = await visit(w);
      await h.exec(`UPDATE visits SET published_at = now() WHERE id = '${made.id}'`);
      await publish(w);
      expect(await queue(w)).toMatchObject([{ owner: { id: w.owner.id } }]);
      const version = (await get(w, made.id)).version;
      await publish(w);
      expect((await get(w, made.id)).version).toBe(version);
      expect(
        await h.count(
          `audit_log WHERE entity_id = '${made.id}' AND action = 'scheduling.visit.published'`,
        ),
      ).toBe(0);
    });

    it('makes whoever opens a published visit responsible', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const [draft, made] = [
        await visit(w, { caregiverId: asha.id, date: '2026-02-10' }),
        await visit(w, { caregiverId: asha.id }),
      ];
      await publish(w);
      await put(w, draft.id, { caregiverId: null });
      await put(w, made.id, { caregiverId: null, changeReason: 'Asha moved team' });
      expect(await queue(w)).toMatchObject([
        { visit: { id: made.id }, owner: { id: w.owner.id } },
        { visit: { id: draft.id }, owner: null },
      ]);
    });

    it('makes a colleague responsible when who opens it may not find cover', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const made = await visit(w, { caregiverId: asha.id });
      await publish(w);
      const helper = await h.join(w.owner, `h@${w.label}.test`, ['caregiver']);
      const { version } = await ok(w.owner, 'GET', `/identity/accounts/${helper.id}`);
      await ok(w.owner, 'PUT', `/identity/accounts/${helper.id}/grants`, {
        roles: ['caregiver'],
        extraPermissions: [
          'scheduling.visits.read',
          'scheduling.visits.update',
          'scheduling.assignments.assign',
        ],
        version,
      });
      const actor = await h.login(`h@${w.label}.test`);
      const body = await editBody(w, made.id, { caregiverId: null, changeReason: 'x' });
      await ok(actor, 'PUT', `/schedule/visits/${made.id}`, body);
      expect(await queue(w)).toMatchObject([{ owner: { id: w.owner.id } }]);
      expect(await titles(w.owner)).toContain('You are finding cover for a visit');
    });
  });

  it('R2 accepts disjoint visits when a skipped start resolves past the other visit', async () => {
    const w = await setup();
    const asha = await carer(w, 'Asha');
    const date = '2026-03-08';
    // The first visit starts at 03:30, so the second can end exactly then.
    const first = await visit(w, { date, startMinute: 150, endMinute: 240, caregiverId: asha.id });
    expect(first.scheduledMinutes).toBe(30);
    const second = await visit(w, { date, startMinute: 195, endMinute: 210 });
    expect((await assign(w, second.id, asha)).code).toBe('OK');
    expect(await publish(w, date)).toMatchObject({ ready: 1, alreadyPublished: 1 });
    expect(await get(w, first.id)).toMatchObject({ startMinute: 150, caregiverId: asha.id });
    expect(await get(w, second.id)).toMatchObject({ startMinute: 195, caregiverId: asha.id });
  });

  const setZone = async (w: World, timezone: string) => {
    const path = '/agency/settings';
    return refusal(w.owner, 'PUT', path, { ...(await ok(w.owner, 'GET', path)), timezone });
  };

  it('RR1B preserves a missed past booking only after a reasoned Verification decision', async () => {
    const w = await setup();
    expect((await setZone(w, 'UTC')).code).toBe('OK');
    const person = await carer(w, 'Asha');
    const date = '2026-03-08';
    const made = await visit(w, { date, caregiverId: person.id, startMinute: 150, endMinute: 195 });
    await publish(w, date);
    h.clock.set(new Date('2026-03-10T15:00:00Z'));
    const before = await get(w, made.id);
    const zone = () => setZone(w, 'America/Vancouver');
    expect(await zone()).toMatchObject({
      code: 'TIMEZONE_CONFLICT',
      message: expect.stringMatching(/2026-03-08.*02:30.*Verification.*Not worked.*reason/),
    });
    expect((await tryPut(w, made.id, { startMinute: 120, changeReason: 'Time' })).status).toBe(422);
    expect(
      (
        await refusal(w.owner, 'POST', '/schedule/visits/' + made.id + '/cancel', {
          version: before.version,
          scope: 'this',
          reason: 'Missed',
        })
      ).status,
    ).toBe(422);
    expect((await callOff(w, made.id)).status).toBe(422);
    const url = '/verification/visits/' + made.id;
    const decision = {
      action: 'notWorked',
      version: before.version,
      reason: 'Confirmed missed with caregiver',
    };
    expect(
      (await refusal(w.owner, 'POST', url + '/review', { ...decision, reason: '' })).status,
    ).toBe(422);
    expect((await zone()).code).toBe('TIMEZONE_CONFLICT');
    await ok(w.owner, 'POST', url + '/review', decision);
    expect((await zone()).code).toBe('OK');
    expect(await get(w, made.id)).toMatchObject({
      date,
      version: before.version,
      caregiverId: person.id,
      published: true,
      status: 'scheduled',
      startMinute: 150,
      endMinute: 195,
      scheduledMinutes: 45,
    });
    expect(
      await h.count(
        `visit_booking_intervals WHERE visit_id='${made.id}' AND slot=tstzrange('2026-03-08 02:30+00','2026-03-08 03:15+00','[)')`,
      ),
    ).toBe(1);
    expect((await ok(w.owner, 'GET', url)).history).toMatchObject([
      { action: 'notWorked', by: w.owner.id, reason: decision.reason },
    ]);
    expect((await tryPut(w, made.id, { startMinute: 120, changeReason: 'Time' })).status).toBe(422);
  });

  it.each([
    { assigned: false, published: true },
    { assigned: true, published: false },
  ])(
    'RR1B resolves a missed visit (assigned $assigned, published $published)',
    async ({ assigned, published }) => {
      const w = await setup();
      expect((await setZone(w, 'UTC')).code).toBe('OK');
      const person = await carer(w, 'Asha');
      const actor = await login(w, person);
      const caregiverId = assigned ? person.id : null;
      const date = '2026-03-08';
      const made = await visit(w, { date, caregiverId, startMinute: 150, endMinute: 195 });
      if (published) await publish(w, date);
      h.clock.set(new Date('2026-03-10T15:00:00Z'));
      const before = await get(w, made.id);
      expect(before).toMatchObject({ caregiverId, published, scheduledMinutes: 45 });
      const zone = () => setZone(w, 'America/Vancouver');
      const conflict = await zone();
      expect(conflict.code).toBe('TIMEZONE_CONFLICT');
      expect((await tryPut(w, made.id, { startMinute: 120, changeReason: 'Time' })).status).toBe(
        422,
      );
      expect(
        (
          await refusal(w.owner, 'POST', '/schedule/visits/' + made.id + '/cancel', {
            version: before.version,
            scope: 'this',
            reason: 'Missed',
          })
        ).status,
      ).toBe(422);
      const url = '/verification/visits/' + made.id;
      const decision = {
        action: 'notWorked',
        version: before.version,
        reason: 'Office confirmed the visit was missed',
      };
      expect(await code(actor, 'POST', url + '/review', decision)).toBe('FORBIDDEN');
      expect(
        (await refusal(w.owner, 'POST', url + '/review', { ...decision, reason: '  ' })).status,
      ).toBe(422);
      expect((await zone()).code).toBe('TIMEZONE_CONFLICT');
      await ok(w.owner, 'POST', url + '/review', decision);
      expect((await zone()).code).toBe('OK');
      expect(conflict.message).toMatch(/2026-03-08.*02:30.*Verification.*Not worked.*reason/);
      const checkHistory = async () => {
        expect(await get(w, made.id)).toMatchObject({
          date,
          caregiverId,
          published,
          version: before.version,
          status: 'scheduled',
          startMinute: 150,
          endMinute: 195,
          scheduledMinutes: 45,
        });
        const detail = await ok(w.owner, 'GET', url);
        expect(detail.outcome).toMatchObject({ state: 'reviewed', actualMinutes: 0 });
        expect(detail.history).toMatchObject([
          { action: 'notWorked', by: w.owner.id, reason: decision.reason },
        ]);
        const where = `WHERE tenant_id='${w.owner.tenantId}' AND visit_id='${made.id}'`;
        expect(await h.count('visit_booking_intervals ' + where)).toBe(assigned ? 1 : 0);
        const source = assigned ? 'visit_booking_intervals' : 'missed_open_visit_intervals';
        expect(
          await h.count(
            `${source} ${where} AND slot=tstzrange('2026-03-08 02:30+00','2026-03-08 03:15+00','[)')`,
          ),
        ).toBe(1);
      };
      await checkHistory();
      expect((await setZone(w, 'America/Toronto')).code).toBe('OK');
      await checkHistory();
      expect((await tryPut(w, made.id, { startMinute: 120, changeReason: 'Time' })).status).toBe(
        422,
      );
    },
  );

  it.each(['clock', 'correction'])(
    'RR1B keeps a conflict with work evidence (%s)',
    async (evidence) => {
      const w = await setup();
      expect((await setZone(w, 'UTC')).code).toBe('OK');
      const person = await carer(w, 'Asha');
      const actor = await login(w, person);
      const date = '2026-03-08';
      const made = await visit(w, {
        date,
        caregiverId: person.id,
        startMinute: 150,
        endMinute: 195,
      });
      if (evidence === 'clock') {
        await publish(w, date);
        h.clock.set(new Date('2026-03-08T02:30:00Z'));
        await ok(actor, 'POST', '/me/visits/' + made.id + '/clock-in');
      }
      h.clock.set(new Date('2026-03-10T15:00:00Z'));
      const { version } = await get(w, made.id);
      const url = '/verification/visits/' + made.id;
      const missed = { version, action: 'notWorked', reason: 'No time recorded' };
      if (evidence === 'clock') {
        // A clock-in by mistake may be marked not worked (review 9.1); the clock record stays.
        await ok(w.owner, 'POST', url + '/review', missed);
        expect((await ok(w.owner, 'GET', url)).history).toMatchObject([{ action: 'notWorked' }]);
      } else {
        await ok(w.owner, 'POST', url + '/review', missed);
        await ok(w.owner, 'POST', url + '/review', {
          version,
          action: 'corrected',
          reason: 'Confirmed actual work',
          start: { date, minute: 150 },
          end: { date, minute: 195 },
        });
        expect((await ok(w.owner, 'GET', url)).history).toMatchObject([
          { action: 'notWorked' },
          { action: 'corrected' },
        ]);
      }
      expect((await setZone(w, 'America/Vancouver')).code).toBe('TIMEZONE_CONFLICT');
      expect((await ok(w.owner, 'GET', '/agency/settings')).timezone).toBe('UTC');
    },
  );

  it('RR3 contractor replacement is rejected consistently at preview and save', async () => {
    const w = await setup();
    const a = await contractor(w, 'Rina');
    await series(w, { endsOn: '2026-02-06' });
    const first = await on(w, MONDAY);
    const over = { scope: 'all', caregiverId: a.person.id };
    const path = '/schedule/visits/' + first.id + '/time-impact';
    expect(
      (
        await refusal(w.owner, 'POST', path, {
          ...terms(w),
          date: MONDAY,
          version: first.version,
          ...over,
        })
      ).code,
    ).toBe('OFFER_REQUIRED');
    expect(
      (
        await refusal(
          w.owner,
          'GET',
          path + '?scope=all&startMinute=540&endMinute=660&caregiverId=' + a.person.id,
        )
      ).code,
    ).toBe('OFFER_REQUIRED');
    expect((await tryPut(w, first.id, over)).code).toBe('OFFER_REQUIRED');
    expect(await get(w, first.id)).toMatchObject({ caregiverId: null, version: first.version });
  });

  it('RR1 validates names even without visits and rejects newly overlapping published work', async () => {
    const w = await setup();
    for (const zone of ['America_Vancouver', 'US_Pacific', 'Unknown/City']) {
      expect((await setZone(w, zone)).status).toBe(422);
    }
    const hasAlias = await h.count("pg_timezone_names WHERE name='US/Pacific'");
    expect((await setZone(w, 'US/Pacific')).code).toBe(hasAlias ? 'OK' : 'VALIDATION_ERROR');
    for (const zone of ['Etc/UTC', 'America/Toronto', 'UTC'])
      expect((await setZone(w, zone)).code).toBe('OK');
    const person = await carer(w, 'Asha');
    await visit(w, {
      date: '2026-03-07',
      startMinute: 1320,
      endMinute: 1590,
      caregiverId: person.id,
    });
    await visit(w, {
      date: '2026-03-08',
      startMinute: 195,
      endMinute: 260,
      caregiverId: person.id,
    });
    expect((await publish(w, '2026-03-08')).ready).toBe(2);
    const before = await week(w, '2026-03-08');
    expect(await setZone(w, 'America/Vancouver')).toMatchObject({
      code: 'TIMEZONE_CONFLICT',
      message: expect.stringMatching(/2026-03-07.*overlap.*2026-03-08/),
    });
    expect((await ok(w.owner, 'GET', '/agency/settings')).timezone).toBe('UTC');
    expect(await week(w, '2026-03-08')).toEqual(before);
    expect((await setZone(w, 'Asia/Kolkata')).code).toBe('OK');
    expect(
      await h.count(
        `visit_booking_intervals WHERE caregiver_id='${person.id}' AND booking_key <> 'existing'`,
      ),
    ).toBe(2);
  });

  // Reproduce an agency that already had these wall labels before the refresh guard.
  // Only fixture setup bypasses the new settings check in this disposable schema.
  const legacyZone = async (w: World) =>
    h.exec(`
    ALTER TABLE agencies DISABLE TRIGGER refresh_visit_intervals;
    UPDATE agencies SET timezone='America/Vancouver' WHERE id='${w.owner.tenantId}';
    ALTER TABLE agencies ENABLE TRIGGER refresh_visit_intervals;`);

  it('R2 prevents clock-in on a published slot that resolves backwards after a timezone change', async () => {
    const w = await setup();
    const asha = await carer(w, 'Asha');
    const actor = await login(w, asha);
    await h.exec(`UPDATE agencies SET timezone='UTC' WHERE id='${w.owner.tenantId}'`);
    const made = await visit(w, {
      date: '2026-03-08',
      startMinute: 150,
      endMinute: 195,
      caregiverId: asha.id,
    });
    await publish(w, '2026-03-08');
    expect((await setZone(w, 'America/Vancouver')).code).toBe('TIMEZONE_CONFLICT');
    await legacyZone(w);
    h.clock.set(new Date('2026-03-08T10:05:00Z'));
    const path = '/me/visits/' + made.id;
    expect(await ok(actor, 'GET', path)).toMatchObject({ canClockIn: false });
    expect((await refusal(actor, 'POST', path + '/clock-in')).message).toMatch(/end must be after/);
  });

  it('R2 rejects reversed instants, blocks actual overlap before publishing and clocks in until the resolved end', async () => {
    const w = await setup();
    const asha = await carer(w, 'Asha');
    const actor = await login(w, asha);
    const night = await visit(w, {
      date: '2026-03-07',
      startMinute: 1320,
      endMinute: 1590,
      caregiverId: asha.id,
    });
    const next = await visit(w, { date: '2026-03-08', startMinute: 195, endMinute: 260 });
    expect((await tryPut(w, next.id, { startMinute: 150, endMinute: 195 })).message).toMatch(
      /end must be after/,
    );
    expect((await assign(w, next.id, asha)).code).toBe('ASSIGNMENT_BLOCKED');
    // The database also rejects a write that bypasses the board.
    await expect(
      h.exec(
        `UPDATE visits SET caregiver_id='${asha.id}',assigned_as='employee' WHERE id='${next.id}'`,
      ),
    ).rejects.toThrow(/visits_no_double_booking/);
    // Book the same labels in a zone without a gap. Reinterpreting them in Vancouver
    // exposes the same clash as a legacy pair.
    await h.exec(`UPDATE agencies SET timezone='UTC' WHERE id='${w.owner.tenantId}'`);
    await h.exec(
      `UPDATE visits SET caregiver_id='${asha.id}',assigned_as='employee' WHERE id='${next.id}'`,
    );
    expect((await setZone(w, 'America/Vancouver')).code).toBe('TIMEZONE_CONFLICT');
    await legacyZone(w);
    const summary = await ok(w.owner, 'GET', '/schedule/publication?date=2026-03-08');
    expect(summary.conflicts.map((row: Json) => row.visitId)).toEqual(
      expect.arrayContaining([night.id, next.id]),
    );
    expect(
      (await refusal(w.owner, 'POST', '/schedule/publication', { date: '2026-03-08' })).code,
    ).toBe('PUBLISH_CONFLICTS');
    await put(w, next.id, { caregiverId: null });
    await publish(w, '2026-03-08');
    h.clock.set(new Date('2026-03-08T10:20:00Z'));
    expect(await get(w, night.id)).toMatchObject({
      ended: false,
      started: true,
      scheduledMinutes: 270,
    });
    expect(await ok(actor, 'GET', '/me/visits/' + night.id)).toMatchObject({ canClockIn: true });
    await ok(actor, 'POST', '/me/visits/' + night.id + '/clock-in');
    h.clock.advance(600000);
    expect((await get(w, night.id)).ended).toBe(true);
  });

  it('R5 refuses retained assignments moved into the past and accepts future changes', async () => {
    const w = await setup();
    const asha = await carer(w, 'Asha');
    const made = await visit(w, {
      date: '2026-01-31',
      startMinute: 900,
      endMinute: 960,
      caregiverId: asha.id,
    });
    expect((await tryPut(w, made.id, { startMinute: 300, endMinute: 360 })).message).toMatch(
      /over/,
    );
    expect(await get(w, made.id)).toMatchObject({ startMinute: 900, version: made.version });
    await put(w, made.id, { startMinute: 960, endMinute: 1020 });
    expect(await get(w, made.id)).toMatchObject({ startMinute: 960, caregiverId: asha.id });
    const night = await visit(w, { date: '2026-01-31', startMinute: 1320, endMinute: 1500 });
    h.clock.set(new Date('2026-02-01T09:00:00Z'));
    expect((await assign(w, night.id, asha)).message).toMatch(/over/);
  });

  const relink = async (w: World, person: Json, userId: string | null) => {
    const path = '/caregivers/' + person.id;
    await ok(w.owner, 'PUT', path + '/account', {
      userId,
      version: (await ok(w.owner, 'GET', path)).version,
    });
  };
  const replacement = async (w: World) =>
    (await h.join(w.owner, 'other@' + w.label + '.test', ['caregiver'])).id;

  it.each(['unlink', 'deactivate first', 'drain first', 'replace'])(
    'RR4 restores escalation after losing the original recipient (%s)',
    async (mode) => {
      const w = await setup();
      const a = await contractor(w, 'Priya');
      const other = mode === 'replace' ? await replacement(w) : null;
      const made = await visit(w);
      await publish(w);
      expect((await offer(w, made.id, a.person)).code).toBe('OK');
      await ok(
        w.owner,
        'POST',
        '/coverage/offers/' + (await offers(w, made.id))[0]?.id + '/withdraw',
      );
      expect((await get(w, made.id)).escalated).toBe(true);
      expect((await offer(w, made.id, a.person)).code).toBe('OK');
      expect((await get(w, made.id)).escalated).toBe(false);
      if (mode.includes('first')) await deactivate(w, a.actor);
      if (mode === 'drain first') await drainAll();
      await relink(w, a.person, other);
      expect(await offers(w, made.id)).toMatchObject([
        { status: 'withdrawn' },
        { status: 'withdrawn' },
      ]);
      await drainAll();
      await drainAll();
      expect(await queue(w)).toMatchObject([{ pendingOffers: 0 }]);
      expect((await get(w, made.id)).escalated).toBe(true);
    },
  );

  it('RR4 old access events cannot withdraw a replacement account’s fresh offer', async () => {
    const w = await setup();
    const a = await contractor(w, 'Priya');
    const other = await h.join(w.owner, 'new@' + w.label + '.test', ['caregiver']);
    const made = await visit(w);
    expect((await offer(w, made.id, a.person)).code).toBe('OK');
    const old = (await offers(w, made.id))[0]?.id;
    await deactivate(w, a.actor);
    await relink(w, a.person, other.id);
    expect(await ok(other, 'GET', '/me/offers')).not.toContainEqual(
      expect.objectContaining({ id: old, status: 'pending' }),
    );
    expect((await offer(w, made.id, a.person)).code).toBe('OK');
    await drainAll();
    expect((await get(w, made.id)).escalated).toBe(false);
    const fresh = await answer(other, 'accept');
    expect(fresh).not.toBe(old);
    expect((await confirm(w, fresh)).code).toBe('OK');
    expect(await offers(w, made.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: old, status: 'withdrawn' }),
        expect.objectContaining({ id: fresh, status: 'confirmed' }),
      ]),
    );
  });

  it('RR4 keeps another answerable offer live after unlink', async () => {
    const w = await setup();
    const a = await contractor(w, 'Priya');
    const b = await contractor(w, 'Sam');
    const made = await visit(w);
    for (const who of [a, b]) expect((await offer(w, made.id, who.person)).code).toBe('OK');
    await relink(w, a.person, null);
    await drainAll();
    expect((await get(w, made.id)).escalated).toBe(false);
    expect((await confirm(w, await answer(b.actor, 'accept'))).code).toBe('OK');
  });

  const failAllAttempts = async () => {
    h.mailer.failing = true;
    try {
      await drainAll();
      for (const delay of RETRY_DELAYS_MS) {
        h.clock.advance(delay);
        await drainAll();
      }
      await drainAll();
    } finally {
      h.mailer.failing = false;
    }
  };

  it.each([false, true])(
    'RR7 retains the last commitment beyond 1000 characters (permanent failure %s)',
    async (permanent) => {
      const w = await setup();
      const person = await carer(w, 'Asha');
      const actor = await login(w, person);
      await series(w, {
        caregiverId: person.id,
        endsOn: '2026-03-15',
        weekdays: [0, 1, 2, 3, 4, 5, 6],
      });
      for (const day of [...WEEKS, '2026-03-02', '2026-03-09']) await publish(w, day);
      await drainAll();
      const first = await on(w, MONDAY);
      const edit = { scope: 'all', caregiverId: null, changeReason: 'Office change' };
      const impact = await previewEdit(w, first.id, edit);
      await put(w, first.id, { ...edit, confirmedTimes: impact.token });
      if (permanent) await failAllAttempts();
      else await deactivate(w, actor);
      await drainAll();
      const reminders = (await ok(w.owner, 'GET', '/notifications')).filter(
        (n: Json) => n.title === 'Please phone Asha',
      );
      expect(reminders).toMatchObject([
        {
          body: expect.stringMatching(
            /Visits: 42 removed.*Mon 2 Feb, 9:00 AM–11:00 AM.*Sun 15 Mar, 9:00 AM–11:00 AM/,
          ),
        },
      ]);
    },
  );

  const removedSeries = async (replace = false) => {
    const w = await setup();
    const other = replace ? await replacement(w) : null;
    const person = await carer(w, 'Asha');
    const actor = await login(w, person);
    for (const startMinute of [540, 840])
      await series(w, {
        caregiverId: person.id,
        endsOn: '2026-02-06',
        startMinute,
        endMinute: startMinute + 120,
      });
    await publish(w);
    await drainAll();
    const firsts = (await week(w)).filter((v) => v.date === MONDAY);
    expect(firsts).toHaveLength(2);
    for (const v of firsts) {
      const edit = { scope: 'all', caregiverId: null, changeReason: 'Office change' };
      const impact = await previewEdit(w, v.id, edit);
      await put(w, v.id, { ...edit, confirmedTimes: impact.token });
    }
    const check = async () => {
      await drainAll();
      await drainAll();
      const reminders: Json[] = (await ok(w.owner, 'GET', '/notifications')).filter(
        (n: Json) => n.title === 'Please phone Asha',
      );
      expect(reminders).toHaveLength(2);
      for (const range of ['9:00 AM–11:00 AM', '2:00 PM–4:00 PM']) {
        const matches = reminders.filter((n) => String(n.body).includes(range));
        expect(matches).toHaveLength(1);
        expect(matches[0]?.body).toMatch(/not sent.*3 removed/);
        for (const day of ['02', '04', '06'] as const)
          expect(matches[0]?.body).toContain(FEB_DAY[day] + ', ' + range);
      }
    };
    return { w, actor, person, other, check };
  };

  it('RR7 permanent failures keep two distinct calls across a later success and manual retries', async () => {
    const { w, person } = await removedSeries();
    const url = '/notifications/follow-ups';
    const calls = async (): Promise<Json[]> => ok(w.owner, 'GET', url);
    const alerts = async (): Promise<Json[]> =>
      (await ok(w.owner, 'GET', '/notifications')).filter(
        (n: Json) => n.title === 'Please phone Asha',
      );
    await failAllAttempts();
    const failed = await calls();
    expect(failed).toHaveLength(2);
    const reminders = await alerts();
    expect(reminders).toHaveLength(2);
    for (const range of ['9:00 AM–11:00 AM', '2:00 PM–4:00 PM']) {
      const call = failed.find((item) => String(item.scheduleDetails).includes(range));
      expect(call).toMatchObject({ kind: 'notifications.scheduleChange', attempts: 5 });
      const notice = reminders.find((item) => String(item.body).includes(range));
      expect(notice?.body).toMatch(/delivery failed.*Asha.*3 removed/);
      for (const day of ['02', '04', '06'] as const) {
        const when = FEB_DAY[day] + ', ' + range;
        expect(call?.scheduleDetails).toContain(when);
        expect(notice?.body).toContain(when);
      }
    }
    const extra = await visit(w, { caregiverId: person.id, date: '2026-02-10' });
    await publish(w, '2026-02-10');
    await drainAll();
    h.mailer.sent.length = 0;
    await put(w, extra.id, { service: 'Meals', changeReason: 'New service' });
    await drainAll();
    expect(h.mailer.sent.some((mail) => mail.text.includes('Tue 10 Feb'))).toBe(true);
    expect(await calls()).toEqual(failed);
    const retry = () => ok(w.owner, 'POST', url + '/' + failed[0]?.id + '/retry');
    await retry();
    await failAllAttempts();
    expect(await alerts()).toEqual(reminders);
    expect(await calls()).toHaveLength(2);
    await retry();
    await drainAll();
    await drainAll();
    expect(await calls()).toEqual([failed[1]]);
    expect(await alerts()).toEqual(reminders);
  });

  it('RR7 account replacement before dispatch routes both notices to the office', async () => {
    const { w, person, other, check } = await removedSeries(true);
    expect(other).toBeTruthy();
    h.mailer.sent.length = 0;
    await relink(w, person, other);
    await check();
    expect(h.mailer.sent.filter((m) => m.subject === 'Your schedule changed')).toEqual([]);
    expect(
      await h.count(
        `email_deliveries WHERE tenant_id='${w.owner.tenantId}' AND kind='notifications.scheduleChange' AND status='cancelled'`,
      ),
    ).toBe(2);
  });

  it('RR7 distinguishes morning and afternoon removals on the same dates after retry', async () => {
    const { w, actor, check } = await removedSeries();
    h.mailer.failing = true;
    try {
      await drainAll();
    } finally {
      h.mailer.failing = false;
    }
    await deactivate(w, actor);
    h.clock.advance(61000);
    await check();
  });

  it('R4 excludes a contractor who loses access after suggestions and preserves escalation', async () => {
    const w = await setup();
    const a = await contractor(w, 'Ben');
    const b = await contractor(w, 'Sam');
    const made = await visit(w);
    expect((await offer(w, made.id, a.person)).code).toBe('OK');
    await ok(
      w.owner,
      'POST',
      '/coverage/offers/' + (await offers(w, made.id))[0]?.id + '/withdraw',
    );
    expect((await suggestion(w, made.id, a.person)).canSignIn).toBe(true);
    await deactivate(w, a.actor);
    expect(await suggestion(w, made.id, a.person)).toBeUndefined();
    expect((await offer(w, made.id, a.person)).message).toMatch(/active sign-in/);
    expect(await offers(w, made.id)).toMatchObject([{ status: 'withdrawn' }]);
    expect((await get(w, made.id)).escalated).toBe(true);
    expect((await place(w, made.id, b)).code).toBe('OK');
  });

  it('R4 withdraws a pending offer and escalates if the contractor loses access afterwards', async () => {
    const w = await setup();
    const a = await contractor(w, 'Ben');
    const made = await visit(w);
    expect((await offer(w, made.id, a.person)).code).toBe('OK');
    await deactivate(w, a.actor);
    expect(await offers(w, made.id)).toMatchObject([{ status: 'pending', canAnswer: false }]);
    expect(await queue(w)).toMatchObject([{ pendingOffers: 0 }]);
    await drainAll();
    expect(await offers(w, made.id)).toMatchObject([{ status: 'withdrawn' }]);
    expect((await get(w, made.id)).escalated).toBe(true);
  });

  it.each([{ date: '2026-02-14' }, { service: 'Meals' }])(
    'R7 requires a fresh review after %o',
    async (change) => {
      const w = await setup();
      const a = await contractor(w, 'Ben');
      const employee = await carer(w, 'Asha');
      const made = await visit(w, { date: '2026-02-12' });
      await put(w, made.id, change);
      const path = '/coverage/visits/' + made.id;
      expect(
        await code(w.owner, 'POST', path + '/assign', {
          version: made.version,
          caregiverId: employee.id,
          overrideReason: null,
        }),
      ).toBe('CONFLICT');
      expect(
        await code(w.owner, 'POST', path + '/offers', {
          version: made.version,
          caregiverId: a.person.id,
          message: null,
          deadlineMinutes: 60,
        }),
      ).toBe('CONFLICT');
      expect(await offers(w, made.id)).toEqual([]);
      expect((await get(w, made.id)).caregiverId).toBeNull();
      expect((await assign(w, made.id, employee)).code).toBe('OK');
    },
  );

  describe('a save that changes nothing', () => {
    it('leaves the visit as it is, so that its series still reaches it', async () => {
      const w = await setup();
      await series(w);
      await publish(w);
      const first = await on(w, MONDAY);
      const same = await put(w, first.id);
      expect(same).toMatchObject({ changed: 0, visit: { version: first.version } });
      expect(
        await put(w, (await on(w, '2026-02-13')).id, {
          service: 'Meals',
          scope: 'all',
          changeReason: 'New care plan',
        }),
      ).toMatchObject({ changed: 12 });
      expect((await get(w, first.id)).service).toBe('Meals');
    });
  });

  // Two changes that lock the same rows in different orders can wait for each other for ever.
  describe.runIf(concurrent)('the order in which records are locked', () => {
    /** Holds one row in another transaction until `release`, and tells who waits for it. */
    const holding = async (
      table: string,
      id: string,
      change?: () => Promise<void>,
      strength: 'UPDATE' | 'NO KEY UPDATE' = 'UPDATE',
    ) => holdingQuery(`SELECT id FROM ${table} WHERE id = '${id}' FOR ${strength}`, change);

    const holdingQuery = async (statement: string, change?: () => Promise<void>) => {
      const { context: database } = h;
      let release = () => {};
      const released = new Promise<void>((resolve) => (release = resolve));
      let started = (_pid: number) => {};
      const holder = new Promise<number>((resolve) => (started = resolve));
      const done = database.run(async () => {
        await rowsOf(statement);
        const rows = await rowsOf('SELECT pg_backend_pid() AS pid');
        await change?.();
        started(Number(rows[0]?.pid));
        await released;
      });
      const pid = await Promise.race([
        holder,
        done.then((): never => {
          throw new Error('Lock was released early');
        }),
      ]);
      const waiting = async (count: number) => {
        // Those waiting for someone who waits for the holder count as well.
        for (let tries = 0; tries < 200; tries += 1) {
          const [found] = await rowsOf(`WITH RECURSIVE queue AS (
              SELECT ${pid} AS pid
              UNION SELECT a.pid FROM pg_stat_activity a JOIN queue q
                ON q.pid = ANY(pg_blocking_pids(a.pid))
            ) SELECT count(*)::int - 1 AS total FROM queue`);
          if (Number(found?.total) >= count) {
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        throw new Error('Nothing waited for the held row');
      };
      return {
        waiting,
        release: async () => {
          release();
          await done;
        },
      };
    };
    const rowsOf = async (statement: string): Promise<Array<Record<string, unknown>>> =>
      (await h.context.current().execute(sql.raw(statement))) as unknown as Array<
        Record<string, unknown>
      >;
    it.each([
      { pairs: 1, rounds: 1 },
      { pairs: 1, rounds: 15 },
      { pairs: 6, rounds: 3 },
    ])(
      'published caregiver swaps: $pairs pair(s) for $rounds round(s)',
      async ({ pairs, rounds }) => {
        const w = await setup();
        const other = await replacement(w);
        const asha = await carer(w, 'Asha');
        const rina = await carer(w, 'Rina');
        const a = await login(w, asha);
        const b = await login(w, rina);
        const visits: Json[] = [];
        for (let i = 0; i < pairs; i++) {
          const date = '2026-02-0' + (2 + i);
          visits.push(await visit(w, { date, caregiverId: asha.id }));
          visits.push(
            await visit(w, { date, caregiverId: rina.id, startMinute: 840, endMinute: 960 }),
          );
        }
        expect((await publish(w)).ready).toBe(visits.length);
        await drainAll();
        h.mailer.sent.length = 0;

        for (let round = 0; round < rounds; round++) {
          const edits = await Promise.all(
            visits.map(async ({ id }, index) => ({
              path: '/schedule/visits/' + id,
              body: await editBody(w, id, {
                caregiverId: (index + round) % 2 === 0 ? rina.id : asha.id,
                changeReason: 'Swap shifts',
              }),
            })),
          );
          // Stop the first two saves after eligibility and before the outgoing
          // recipient FK. Remaining pairs queue on the same two caregivers.
          const gate = await holdingQuery('LOCK TABLE notifications IN SHARE MODE');
          const save = ({ path, body }: (typeof edits)[number]) =>
            refusal(w.owner, 'PUT', path, body);
          const saves = edits.slice(0, 2).map(save);
          let compatible: boolean;
          try {
            await gate.waiting(2);
            saves.push(...edits.slice(2).map(save));
            if (pairs > 1) await gate.waiting(edits.length);
            // Both FK checks must be possible before either transaction commits.
            // An HTTP success after a deadlock retry alone would miss the regression.
            const available =
              await rowsOf(`SELECT id FROM caregivers WHERE tenant_id='${w.owner.tenantId}'
            AND id IN ('${asha.id}', '${rina.id}') FOR KEY SHARE SKIP LOCKED`);
            compatible = available.length === 2;
          } finally {
            await gate.release();
          }
          const results = await Promise.all(saves);
          expect(results.map((result) => result.code)).toEqual(edits.map(() => 'OK'));
          expect(compatible).toBe(true);
          const saved = await week(w);
          for (const { path, body } of edits) {
            expect(saved.find((v) => path.endsWith(v.id))).toMatchObject({
              caregiverId: body.caregiverId,
              published: true,
              version: body.version + 1,
            });
          }
        }

        const deliveries = `email_deliveries d JOIN notifications n ON n.id=d.notification_id
        AND n.tenant_id=d.tenant_id AND n.user_id=d.user_id
        WHERE d.tenant_id='${w.owner.tenantId}' AND d.kind='notifications.scheduleChange'`;
        const count = pairs * rounds;
        expect(await h.count(deliveries)).toBe(4 * count);
        for (const [person, actor] of [
          [asha, a],
          [rina, b],
        ] as const) {
          for (const title of ['A visit was removed', 'You have a new visit']) {
            expect(
              await h.count(
                deliveries +
                  ` AND d.schedule_caregiver_id='${person.id}'
            AND d.user_id='${actor.id}' AND n.title='${title}'`,
              ),
            ).toBe(count);
          }
        }
        if (count === 1) {
          await relink(w, asha, other);
          await relink(w, rina, null);
          await drainAll();
          await drainAll();
          expect(await h.count(deliveries + " AND d.status='cancelled'")).toBe(4);
          expect(h.mailer.sent.filter((m) => /visit/.test(m.subject))).toEqual([]);
          const warnings = (await titles(w.owner)).filter((title) =>
            title.startsWith('Please phone'),
          );
          expect(warnings.sort()).toEqual([
            'Please phone Asha',
            'Please phone Asha',
            'Please phone Rina',
            'Please phone Rina',
          ]);
        } else {
          await drainAll();
          expect(await h.count(deliveries + " AND d.status='sent'")).toBe(4 * count);
        }
      },
    );

    it('R1 reads the new contractor engagement after waiting to extend a series', async () => {
      const w = await setup();
      const person = await carer(w, 'Asha');
      const made = await series(w, { weekdays: [1], endsOn: null, caregiverId: person.id });
      h.clock.advance(7 * DAY + 1000);
      const url = '/caregivers/' + person.id + '/engagements';
      const [old] = await ok(w.owner, 'GET', url);
      const held = await holding('caregivers', person.id, async () => {
        await ok(w.owner, 'PATCH', url + '/' + old.id, {
          type: 'employee',
          startsOn: old.startsOn,
          endsOn: '2026-04-25',
          version: old.version,
        });
        await ok(w.owner, 'POST', url, {
          type: 'contractor',
          startsOn: '2026-04-26',
          endsOn: null,
        });
      });
      const extending = h.context.run(() =>
        h.operations.scheduling.scheduling.extendSeries(w.owner.tenantId, made.id),
      );
      try {
        await held.waiting(1);
      } finally {
        await held.release();
      }
      await extending;
      const [next] = await week(w, '2026-04-27');
      expect(next).toMatchObject({ date: '2026-04-27', caregiverId: null, assignedAs: null });
      expect(await offers(w, next!.id)).toEqual([]);
      expect((await week(w))[0]).toMatchObject({ caregiverId: person.id, assignedAs: 'employee' });
    });

    const afterWait = async <T>(
      held: Awaited<ReturnType<typeof holding>>,
      work: Promise<T>,
      onWait?: () => Promise<void>,
    ) => {
      try {
        await held.waiting(1);
        await onWait?.();
      } finally {
        await held.release();
      }
      return work;
    };

    it.each([false, true])(
      'RR1A validates a published edit in the timezone committed while it waited (assigned %s)',
      async (assigned) => {
        const w = await setup();
        expect((await setZone(w, 'UTC')).code).toBe('OK');
        const date = '2026-03-08';
        const caregiverId = assigned ? (await carer(w, 'Asha')).id : null;
        const made = await visit(w, { date, caregiverId });
        await publish(w, date);
        const before = await get(w, made.id);
        const edit = await editBody(w, made.id, {
          startMinute: 150,
          endMinute: 195,
          changeReason: 'Family request',
        });
        // The refresh can check the booking's foreign key while the editor
        // still waits for the visit row. An open visit has no booking row.
        const held = await holding(
          'visits',
          made.id,
          undefined,
          assigned ? 'NO KEY UPDATE' : 'UPDATE',
        );
        const result = await afterWait(
          held,
          refusal(w.owner, 'PUT', '/schedule/visits/' + made.id, edit),
          async () => {
            expect((await setZone(w, 'America/Vancouver')).code).toBe('OK');
          },
        );
        expect(result).toMatchObject({
          status: 422,
          message: expect.stringMatching(/end must be after/),
        });
        expect(await get(w, made.id)).toMatchObject({
          startMinute: 540,
          endMinute: 660,
          version: before.version,
          published: true,
          caregiverId,
        });
        await expect(
          h.exec(`UPDATE visits SET start_minute=150,end_minute=195 WHERE id='${made.id}'`),
        ).rejects.toThrow(/end after/);
        await put(w, made.id, { startMinute: 195, endMinute: 240, changeReason: 'New request' });
      },
    );

    it('RR1 rejects a timezone refresh while a booking is committing', async () => {
      const w = await setup();
      const person = await carer(w, 'Asha');
      const held = await holding('caregivers', (await carer(w, 'Other')).id, async () => {
        await visit(w, { caregiverId: person.id });
      });
      try {
        expect((await setZone(w, 'UTC')).code).toBe('BUSY');
      } finally {
        await held.release();
      }
      expect((await setZone(w, 'UTC')).code).toBe('OK');
    });

    it.each([false, true])(
      'RR5 rejects a waiting acceptance after account change (replacement %s)',
      async (replace) => {
        const w = await setup();
        const a = await contractor(w, 'Priya');
        const target = replace ? await replacement(w) : null;
        const made = await visit(w);
        expect((await offer(w, made.id, a.person)).code).toBe('OK');
        const id = (await offers(w, made.id))[0]?.id;
        const held = await holding('visits', made.id);
        const result = await afterWait(
          held,
          refusal(a.actor, 'POST', '/me/offers/' + id + '/accept'),
          () => relink(w, a.person, target),
        );
        expect(result.status).toBe(404);
        expect(await offers(w, made.id)).toMatchObject([{ status: 'withdrawn' }]);
      },
    );

    it.each([
      ['in', false],
      ['out', false],
      ['in', true],
      ['out', true],
    ] as const)(
      'RR6 rejects a waiting clock-%s after account change (replacement %s)',
      async (type, replace) => {
        const w = await setup();
        const person = await carer(w, 'Asha');
        const actor = await login(w, person);
        const target = replace ? await replacement(w) : null;
        const made = await visit(w, { caregiverId: person.id, date: '2026-01-31' });
        await publish(w, '2026-01-31');
        const path = '/me/visits/' + made.id + '/clock-';
        if (type === 'out') {
          await ok(actor, 'POST', path + 'in');
          h.clock.advance(60000);
        }
        const before = await get(w, made.id);
        const held = await holding('visits', made.id);
        const result = await afterWait(held, refusal(actor, 'POST', path + type), () =>
          relink(w, person, target),
        );
        expect(result.code).toBe('NO_CAREGIVER_RECORD');
        expect(await h.count(`clock_events WHERE visit_id='${made.id}' AND type='${type}'`)).toBe(
          0,
        );
        expect(await get(w, made.id)).toMatchObject({
          version: before.version,
          status: before.status,
        });
      },
    );

    it('RR7 rechecks the original profile when dispatch waits for replacement', async () => {
      const { w, person, other, check } = await removedSeries(true);
      h.mailer.sent.length = 0;
      const held = await holding('caregivers', person.id, () => relink(w, person, other));
      await afterWait(held, drainAll());
      await check();
      expect(h.mailer.sent.filter((m) => m.subject === 'Your schedule changed')).toEqual([]);
    });

    it('RR7 retains both distinct series when dispatch waits for deactivation', async () => {
      const { w, actor, check } = await removedSeries();
      const held = await holding('users', actor.id, () => deactivate(w, actor));
      await afterWait(held, drainAll());
      await check();
    });

    it('R4 cannot create an actionable offer during account deactivation', async () => {
      const w = await setup();
      const a = await contractor(w, 'Priya');
      const made = await visit(w);
      await offer(w, made.id, a.person);
      await ok(
        w.owner,
        'POST',
        '/coverage/offers/' + (await offers(w, made.id))[0]?.id + '/withdraw',
      );
      const held = await holding('users', a.actor.id, () => deactivate(w, a.actor));
      const result = await afterWait(held, offer(w, made.id, a.person));
      expect(result.message).toMatch(/active sign-in/);
      expect((await get(w, made.id)).escalated).toBe(true);
      expect(await offers(w, made.id)).toMatchObject([{ status: 'withdrawn' }]);
    });
    it('R2 rolls back a booking during a timezone refresh and accepts a fresh attempt', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const made = await visit(w);
      const held = await holding('caregivers', (await carer(w, 'Priya')).id, async () => {
        await rowsOf(`UPDATE agencies SET timezone='UTC' WHERE id='${w.owner.tenantId}'`);
      });
      try {
        expect((await assign(w, made.id, asha)).code).toBe('BUSY');
      } finally {
        await held.release();
      }
      expect(await get(w, made.id)).toMatchObject({ caregiverId: null, version: made.version });
      expect((await assign(w, made.id, asha)).code).toBe('OK');
    });

    it('R5 checks the end again after waiting on the caregiver', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const made = await visit(w, { date: '2026-01-31' });
      h.clock.set(new Date('2026-01-31T18:59:59Z'));
      const held = await holding('caregivers', asha.id);
      const reply = await afterWait(held, assign(w, made.id, asha), async () => {
        h.clock.advance(1000);
      });
      expect(reply.message).toMatch(/over/);
      expect(await get(w, made.id)).toMatchObject({
        ended: true,
        caregiverId: null,
        version: made.version,
      });
    });

    it('R6 concurrent repair by an edit and access event tells each colleague once', async () => {
      const { w, colleague, made } = await lostOwner();
      const held = await holding('visits', made.id, async () => {
        await put(w, made.id, { service: 'Meals', changeReason: 'Correction' });
      });
      await afterWait(held, drainAll());
      expect(await queue(w)).toMatchObject([{ owner: { id: w.owner.id } }]);
      expect(
        (await titles(colleague)).filter((title) => title === 'Someone else is finding cover now'),
      ).toHaveLength(1);
    });

    it('R7 validates the reviewed version after waiting for a changed visit', async () => {
      const w = await setup();
      const a = await contractor(w, 'Priya');
      const employee = await carer(w, 'Asha');
      const made = await visit(w);
      const held = await holding('visits', made.id, async () => {
        await put(w, made.id, { service: 'Meals' });
      });
      const attempts = Promise.all([assign(w, made.id, employee), offer(w, made.id, a.person)]);
      try {
        await held.waiting(2);
      } finally {
        await held.release();
      }
      expect((await attempts).map((r) => r.code)).toEqual(['CONFLICT', 'CONFLICT']);
      expect(await offers(w, made.id)).toEqual([]);
      expect((await get(w, made.id)).caregiverId).toBeNull();
    });

    it('R8 reports only locked publications and flags a concurrent new draft until retry', async () => {
      const w = await setup();
      const a = await carer(w, 'Asha');
      const b = await carer(w, 'Noah');
      const first = await login(w, a);
      const later = await login(w, b);
      const made = await visit(w, { caregiverId: a.id });
      const held = await holding('visits', made.id);
      const result = await afterWait(held, publish(w), async () => {
        await visit(w, { caregiverId: b.id, date: '2026-02-03' });
      });
      expect(result).toMatchObject({
        ready: 1,
        remainingDrafts: 1,
        notified: ['Asha'],
        caregivers: 1,
        unreachable: [],
      });
      expect((await week(w)).map((item) => item.published)).toEqual([true, false]);
      expect(await titles(later)).not.toContain('Your schedule was published');
      expect(await publish(w)).toMatchObject({
        ready: 1,
        remainingDrafts: 0,
        notified: ['Noah'],
        publishedEarlier: ['Asha'],
      });
      expect(await publish(w)).toMatchObject({
        ready: 0,
        remainingDrafts: 0,
        notified: [],
        publishedEarlier: ['Asha', 'Noah'],
      });
      for (const actor of [first, later])
        expect(
          (await titles(actor)).filter((t) => t === 'Your schedule was published'),
        ).toHaveLength(1);
    });

    it('R9 concurrent deactivation and dispatch leave one office reminder for a removed caregiver', async () => {
      const { w, actor, reminders } = await queuedChange(true);
      const held = await holding('users', actor.id, () => deactivate(w, actor));
      await afterWait(held, drainAll());
      await drainAll();
      expect(await reminders()).toMatchObject([
        { body: expect.stringMatching(/not sent.*removed.*Asha.*Mon 2 Feb, 9:00 AM/) },
      ]);
    });

    /** The ids nobody holds. */
    const free = async (table: string, where: string): Promise<string[]> =>
      h.context.run(async () =>
        (await rowsOf(`SELECT id FROM ${table} WHERE ${where} FOR UPDATE SKIP LOCKED`)).map((row) =>
          String(row.id),
        ),
      );
    /**
     * One week of visits in two parts. The visit with the lowest id is stored last, so a query
     * that doesn't sort would reach it after all the others.
     */
    const arranged = async () => {
      const w = await setup();
      const everyDay = [0, 1, 2, 3, 4, 5, 6];
      await series(w, { weekdays: everyDay, endsOn: '2026-02-08' });
      await put(w, (await on(w, '2026-02-05')).id, { service: 'Meals', scope: 'future' });
      const visits = await week(w);
      const ids = visits.map((item) => item.id).sort();
      const lowest = ids[0] as string;
      await h.exec(`UPDATE visits SET updated_at = updated_at WHERE id = '${lowest}'`);
      const parts = await rowsOf(
        `SELECT id, root_id FROM visit_series WHERE client_id = '${w.client.id}'`,
      );
      const root = String(parts.find((part) => part.root_id === null)?.id);
      const later = String(parts.find((part) => part.root_id !== null)?.id);
      const mine = `client_id = '${w.client.id}'`;
      return { w, visits, ids, lowest, root, later, mine };
    };
    type Arranged = Awaited<ReturnType<typeof arranged>>;
    const changes = {
      publishing: ({ w }: Arranged) =>
        code(w.owner, 'POST', '/schedule/publication', { date: MONDAY }),
      'changing the series': async ({ w, visits }: Arranged) => {
        const id = (visits[5] as Json).id;
        const body = await editBody(w, id, {
          instructions: 'Ring',
          scope: 'all',
          changeReason: 'x',
        });
        return () => code(w.owner, 'PUT', `/schedule/visits/${id}`, body);
      },
      'cancelling the series': ({ w, visits }: Arranged) => {
        const { id, version } = visits[5] as Json;
        const body = { reason: 'x', scope: 'all', version };
        return code(w.owner, 'POST', `/schedule/visits/${id}/cancel`, body);
      },
    };
    const start = async (what: keyof typeof changes, on: Arranged): Promise<Promise<string>[]> => {
      const begun = what === 'changing the series' ? await changes[what](on) : null;
      return [begun ? begun() : (changes[what](on) as Promise<string>)];
    };

    it.each(Object.keys(changes) as Array<keyof typeof changes>)(
      'takes visits from the lowest id up when %s',
      async (what) => {
        const world = await arranged();
        const held = await holding('visits', world.lowest);
        const [result] = await start(what, world);
        try {
          await held.waiting(1);
          // It waits for the first, so it can hold none of the others yet.
          expect((await free('visits', world.mine)).sort()).toEqual(world.ids.slice(1));
        } finally {
          await held.release();
        }
        expect(await result).toBe('OK');
      },
    );

    it.each(['changing the series', 'cancelling the series'] as const)(
      'takes the first part, then the others, then visits when %s',
      async (what) => {
        const world = await arranged();
        const first = await holding('visit_series', world.root);
        const [result] = await start(what, world);
        try {
          await first.waiting(1);
          expect(await free('visit_series', world.mine)).toEqual([world.later]);
          expect((await free('visits', world.mine)).sort()).toEqual(world.ids);
        } finally {
          await first.release();
        }
        expect(await result).toBe('OK');

        const again = await arranged();
        const second = await holding('visit_series', again.later);
        const [next] = await start(what, again);
        try {
          await second.waiting(1);
          expect(await free('visit_series', again.mine)).toEqual([]);
          expect((await free('visits', again.mine)).sort()).toEqual(again.ids);
        } finally {
          await second.release();
        }
        expect(await next).toBe('OK');
      },
    );

    it('lets publishing and a series change queue at the same visit, and both finish', async () => {
      const world = await arranged();
      const held = await holding('visits', world.lowest);
      const running = [
        ...(await start('publishing', world)),
        ...(await start('changing the series', world)),
      ];
      try {
        await held.waiting(2);
        expect((await free('visits', world.mine)).sort()).toEqual(world.ids.slice(1));
      } finally {
        await held.release();
      }
      const [published, changed] = await Promise.all(running);
      expect(published).toBe('OK');
      // The visit can have been published just before, and is then not as they saw it any more.
      expect(['OK', 'CONFLICT']).toContain(changed);
      const after = await week(world.w);
      expect(after.map((item) => item.published)).toEqual(world.ids.map(() => true));
      expect(after.map((item) => item.instructions)).toEqual(
        world.ids.map(() => (changed === 'OK' ? 'Ring' : null)),
      );
    });
  });
});
