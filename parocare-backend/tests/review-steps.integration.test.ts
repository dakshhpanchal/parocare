import { eq } from 'drizzle-orm';
import { clockEventsTable } from '../src/modules/verification/infrastructure/tables.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createHarness, engines, type Harness, type SignedIn } from './harness.js';
import { CONTACT } from './samples.js';

/** Regression tests for steps 8 to 12 of Meri's review. Numbers are those of the review list. */

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Json = Record<string, unknown> & { id: string; version: number };

// The harness clock starts on Saturday 2026-01-31, 06:30 in Vancouver.
const MONDAY = '2026-02-02';

describe.each(engines)('review steps 8 to 12 on $engine', ({ open }) => {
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
  const drainAll = async () => {
    while ((await h.worker.drain()) > 0);
  };

  const setup = async () => {
    n += 1;
    const label = `rv${n}`;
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

  const carer = async (w: World, name: string, type: 'employee' | 'contractor' = 'employee') => {
    const person: Json = await ok(w.owner, 'POST', '/caregivers', {
      name,
      email: `${name.toLowerCase()}@${w.label}.test`,
      phone: '604-555-0100',
      status: 'active',
      skills: [],
      preferredWeeklyMinutes: null,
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
  const visit = (w: World, over: object = {}): Promise<Json> =>
    ok(w.owner, 'POST', '/schedule/visits', {
      clientId: w.client.id,
      locationId: w.place.id,
      date: MONDAY,
      startMinute: 540,
      endMinute: 660,
      service: 'Personal care',
      instructions: null,
      caregiverId: null,
      overrideReason: null,
      ...over,
    });
  const publish = (w: World, date = MONDAY) =>
    ok(w.owner, 'POST', '/schedule/publication', { date });
  /** Vancouver wall time on a February 2026 day. */
  const feb = (day: number, hour: number, minute = 0) =>
    new Date(Date.UTC(2026, 1, day, hour + 8, minute));
  const press = (actor: SignedIn, id: string, which: 'in' | 'out', time: Date, body?: object) => {
    h.clock.set(time);
    return ok(actor, 'POST', `/me/visits/${id}/clock-${which}`, body);
  };
  const agreement = (over: object = {}) => ({
    basis: 'actual',
    rateCents: 3600,
    minimumMinutes: null,
    roundingMinutes: null,
    roundingMethod: 'up',
    taxBasisPoints: null,
    startsOn: '2026-01-01',
    endsOn: null,
    notes: null,
    ...over,
  });
  /** Asha works Monday 9:00 to 11:00 and Tuesday 9:00 to 11:00, both clocked cleanly. */
  const workedTwoDays = async () => {
    const w = await setup();
    const asha = await carer(w, 'Asha');
    const me = await login(w, asha);
    const monday = await visit(w, { caregiverId: asha.id });
    const tuesday = await visit(w, { caregiverId: asha.id, date: '2026-02-03' });
    await publish(w);
    await press(me, monday.id, 'in', feb(2, 9));
    await press(me, monday.id, 'out', feb(2, 11));
    await press(me, tuesday.id, 'in', feb(3, 9));
    await press(me, tuesday.id, 'out', feb(3, 11));
    h.clock.set(feb(5, 12));
    return { w, asha, me, monday, tuesday };
  };

  beforeAll(async () => {
    h = await createHarness(() => open(6));
  });
  beforeEach(async () => {
    await drainAll();
    h.mailer.sent.length = 0;
    h.clock.set(new Date('2026-01-31T14:30:00.000Z'));
  });
  afterAll(async () => {
    await h.close();
  });

  describe('step 8: caregiver app', () => {
    it('8.2 shows a visit during approved time off as waiting for cover', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const me = await login(w, asha);
      const during = await visit(w, { caregiverId: asha.id });
      const after = await visit(w, { caregiverId: asha.id, date: '2026-02-03' });
      await publish(w);
      const off: Json = await ok(w.owner, 'POST', `/caregivers/${asha.id}/time-off`, {
        startsOn: MONDAY,
        endsOn: MONDAY,
        reason: null,
      });
      const impact = await ok(w.owner, 'GET', `/time-off/${off.id}/impact`);
      await ok(w.owner, 'POST', `/time-off/${off.id}/decision`, {
        decision: 'approved',
        confirmed: impact.token,
        version: off.version,
      });
      const schedule = await ok(me, 'GET', '/me/schedule');
      const flags = Object.fromEntries(
        schedule.visits.map((item: Json) => [item.id, item.timeOff]),
      );
      expect(flags).toEqual({ [during.id]: true, [after.id]: false });
    });

    it('8.4 names the client and a readable date in the app, but never in email', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const me = await login(w, asha);
      await visit(w, { caregiverId: asha.id });
      await publish(w);
      await drainAll();
      const [notice] = await ok(me, 'GET', '/notifications');
      expect(notice).toMatchObject({
        title: 'Your schedule was published',
        body: 'You have 1 new visit. The first is Mon 2 Feb, 9:00 AM–11:00 AM with Margaret Chen.',
      });
      const mail = h.mailer.sent.filter((item) => item.to === asha.email).at(-1);
      expect(mail?.text).toContain('Mon 2 Feb, 9:00 AM–11:00 AM');
      expect(mail?.text).not.toContain('Margaret');
    });
  });

  describe('step 9: verification, timesheets and billing', () => {
    it('9.1 corrects a wrong clock-in and keeps the clock record as it was', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const me = await login(w, asha);
      const made = await visit(w, { caregiverId: asha.id, startMinute: 900, endMinute: 1020 });
      await publish(w);
      await press(me, made.id, 'in', feb(2, 3, 47));
      await press(me, made.id, 'out', feb(2, 3, 48), { reason: 'Pressed by mistake' });
      const url = `/verification/visits/${made.id}`;
      const before = await ok(w.owner, 'GET', url);
      expect(before.outcome.exceptions.map((item: Json) => item.code)).toEqual([
        'earlyStart',
        'earlyFinish',
      ]);
      h.clock.set(feb(2, 18));
      const fixed = await ok(w.owner, 'POST', `${url}/review`, {
        action: 'corrected',
        reason: 'Called the client: 3 PM to 5 PM',
        start: { date: MONDAY, minute: 900 },
        end: { date: MONDAY, minute: 1020 },
        version: before.visit.version,
      });
      expect(fixed.outcome).toMatchObject({ state: 'reviewed', actualMinutes: 120 });
      const evidence = await ok(w.owner, 'GET', `/schedule/visits/${made.id}/evidence`);
      expect(evidence.clock.map((item: Json) => item.at)).toEqual([
        '2026-02-02 03:47',
        '2026-02-02 03:48',
      ]);
      expect(evidence.notes.map((item: Json) => item.body)).toEqual([
        'Left early: Pressed by mistake',
      ]);
    });

    it('9.1 marks a visit not worked though someone clocked in by mistake', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const me = await login(w, asha);
      const made = await visit(w, { caregiverId: asha.id });
      await publish(w);
      await press(me, made.id, 'in', feb(2, 9));
      await press(me, made.id, 'out', feb(2, 9, 1));
      const url = `/verification/visits/${made.id}`;
      const { visit: current } = await ok(w.owner, 'GET', url);
      const result = await ok(w.owner, 'POST', `${url}/review`, {
        action: 'notWorked',
        reason: 'Wrong client, did not happen',
        version: current.version,
      });
      expect(result.outcome).toMatchObject({ state: 'reviewed', actualMinutes: 0 });
    });

    it('9.2 bills each visit at the rate of its own date', async () => {
      const { w, tuesday } = await workedTwoDays();
      const first: Json = await ok(
        w.owner,
        'POST',
        `/clients/${w.client.id}/agreements`,
        agreement(),
      );
      // The rate of an agreement that covers past visits is not changed in place.
      const inPlace = await refusal(w.owner, 'PATCH', `/billing/agreements/${first.id}`, {
        ...agreement({ rateCents: 4000 }),
        version: first.version,
      });
      expect(inPlace.message).toMatch(/Change from a date/);
      await ok(w.owner, 'POST', `/billing/agreements/${first.id}/change`, {
        basis: 'actual',
        rateCents: 4000,
        minimumMinutes: null,
        roundingMinutes: null,
        roundingMethod: 'up',
        taxBasisPoints: null,
        notes: null,
        effectiveFrom: '2026-02-03',
        version: first.version,
      });
      const history = await ok(w.owner, 'GET', `/billing/agreements?clientId=${w.client.id}`);
      expect(history.map((item: Json) => [item.startsOn, item.endsOn, item.rateCents])).toEqual([
        ['2026-02-03', null, 4000],
        ['2026-01-01', '2026-02-02', 3600],
      ]);
      const { draft } = await ok(w.owner, 'POST', '/billing/drafts', {
        clientId: w.client.id,
        startsOn: MONDAY,
        endsOn: '2026-02-04',
      });
      const detail = await ok(w.owner, 'GET', `/billing/drafts/${draft.id}`);
      expect(
        detail.lines.map((line: Json) => [line.date, line.rateCents, line.amountCents]),
      ).toEqual([
        [MONDAY, 3600, 7200],
        ['2026-02-03', 4000, 8000],
      ]);
      expect(detail.lines[1]).toMatchObject({
        visitId: tuesday.id,
        startMinute: 540,
        endMinute: 660,
        service: 'Personal care',
        caregiverName: 'Asha',
      });
      expect(detail.leftOut).toEqual([]);
    });

    it('9.14 lists the visits a draft left out, and exports the draft with its dates', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const me = await login(w, asha);
      const done = await visit(w, { caregiverId: asha.id });
      const open = await visit(w, { caregiverId: asha.id, date: '2026-02-03' });
      await publish(w);
      await press(me, done.id, 'in', feb(2, 9));
      await press(me, done.id, 'out', feb(2, 11));
      h.clock.set(feb(5, 12));
      await ok(w.owner, 'POST', `/clients/${w.client.id}/agreements`, agreement());
      const { draft } = await ok(w.owner, 'POST', '/billing/drafts', {
        clientId: w.client.id,
        startsOn: MONDAY,
        endsOn: '2026-02-04',
      });
      const detail = await ok(w.owner, 'GET', `/billing/drafts/${draft.id}`);
      expect(detail.leftOut).toEqual([
        {
          visitId: open.id,
          date: '2026-02-03',
          reason: 'Still needs a decision on the Visits page',
        },
      ]);
      const file = await call(w.owner, 'GET', `/billing/drafts/${draft.id}/export`);
      expect(file.headers['content-type']).toContain('text/csv');
      expect(file.body).toContain('Margaret Chen, 2 Feb 2026 to 4 Feb 2026');
      expect(file.body).toContain('9:00 AM,11:00 AM,Personal care,Asha,120,120,0,36.00,72.00');
      expect(file.body).toContain('Not included: Still needs a decision on the Visits page');
    });

    it('9.11 shows what stops a pay period, with payable hours, and exports it', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const me = await login(w, asha);
      const done = await visit(w, { caregiverId: asha.id });
      const missed = await visit(w, { caregiverId: asha.id, date: '2026-02-03' });
      await publish(w);
      await press(me, done.id, 'in', feb(2, 9));
      await press(me, done.id, 'out', feb(2, 11));
      h.clock.set(feb(5, 12));
      const periods = await ok(w.owner, 'GET', '/timesheets');
      const period = periods.find(
        (item: { startsOn: string; endsOn: string }) =>
          item.startsOn <= MONDAY && MONDAY <= item.endsOn,
      );
      expect(period).toMatchObject({ visits: 2, payableMinutes: 120, needsReview: 1 });
      const span = `startsOn=${period.startsOn}&endsOn=${period.endsOn}`;
      const detail = await ok(w.owner, 'GET', `/timesheets/period?${span}`);
      expect(detail.toDecide).toEqual([
        {
          visitId: missed.id,
          date: '2026-02-03',
          startMinute: 540,
          endMinute: 660,
          clientName: 'Margaret Chen',
          caregiverName: 'Asha',
          state: 'needsReview',
        },
      ]);
      const file = await call(w.owner, 'GET', `/timesheets/period/export?${span}`);
      expect(file.body).toContain('Overtime hours (estimate)');
      expect(file.body).toContain('Asha,Employee,2,4.00,2.00,2.00,0.00,0.00');
    });
  });

  describe('step 10: incidents and reports', () => {
    const incident = (over: object = {}) => ({
      kind: 'complaint',
      occurredAt: { date: MONDAY, minute: 600 },
      officeKnewAt: { date: MONDAY, minute: 660 },
      summary: 'Family says the caregiver was rude',
      description: null,
      severity: 'medium',
      ownerId: null,
      clientId: null,
      caregiverId: null,
      visitId: null,
      ...over,
    });

    it('10.1 keeps the type, when it happened and when the office heard', async () => {
      const w = await setup();
      h.clock.set(feb(3, 9));
      const made = await ok(w.owner, 'POST', '/incidents', incident({ clientId: w.client.id }));
      expect(made).toMatchObject({
        kind: 'complaint',
        occurredAt: '2026-02-02 10:00',
        officeKnewAt: '2026-02-02 11:00',
        clientName: 'Margaret Chen',
      });
      expect(made.timeline[0].body).toBe('Recorded as a complaint with medium severity');
      const backwards = await refusal(
        w.owner,
        'POST',
        '/incidents',
        incident({ officeKnewAt: { date: MONDAY, minute: 540 } }),
      );
      expect(backwards.message).toMatch(/before it happened/);
    });

    it('10.2 lists the client’s visits that day so one can be linked', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const made = await visit(w, { caregiverId: asha.id });
      const found = await ok(
        w.owner,
        'GET',
        `/incidents/visits?clientId=${w.client.id}&date=${MONDAY}`,
      );
      expect(found).toMatchObject([{ id: made.id, startMinute: 540, caregiverName: 'Asha' }]);
    });

    it('10.3 filters incidents by type and words', async () => {
      const w = await setup();
      h.clock.set(feb(3, 9));
      await ok(w.owner, 'POST', '/incidents', incident());
      await ok(
        w.owner,
        'POST',
        '/incidents',
        incident({
          kind: 'medication',
          summary: 'Missed the morning pills',
          occurredAt: null,
          officeKnewAt: null,
        }),
      );
      const pills = await ok(w.owner, 'GET', '/incidents?search=pills');
      expect(pills.map((item: Json) => item.summary)).toEqual(['Missed the morning pills']);
      const complaints = await ok(w.owner, 'GET', '/incidents?kind=complaint');
      expect(complaints.map((item: Json) => item.kind)).toEqual(['complaint']);
    });

    it('10.4 needs an owner before an incident is resolved', async () => {
      const w = await setup();
      h.clock.set(feb(3, 9));
      const made = await ok(w.owner, 'POST', '/incidents', incident());
      const refused = await refusal(w.owner, 'POST', `/incidents/${made.id}/resolve`, {
        resolution: 'Spoke to the family',
        version: made.version,
      });
      expect(refused.message).toMatch(/owner first/);
    });

    it('10.6 counts offers waiting for an answer on the dashboard', async () => {
      const w = await setup();
      const sam = await carer(w, 'Sam', 'contractor');
      await login(w, sam);
      const made = await visit(w);
      await ok(w.owner, 'POST', `/coverage/visits/${made.id}/offers`, {
        version: made.version,
        caregiverId: sam.id,
        deadlineMinutes: 240,
        message: null,
      });
      const board = await ok(w.owner, 'GET', '/reporting/dashboard');
      expect(board.pendingOffers).toBe(1);
    });

    it('10.10 exports a report in plain words, with its period', async () => {
      const w = await setup();
      await visit(w);
      const file = await call(
        w.owner,
        'GET',
        `/reporting/reports/visit-counts/export?from=${MONDAY}&to=${MONDAY}`,
      );
      expect(file.headers['content-disposition']).toContain(
        `visit-counts-${MONDAY}-to-${MONDAY}.csv`,
      );
      expect(file.body).toContain('Visits by status, 2 Feb 2026 to 2 Feb 2026');
      expect(file.body).toContain('Scheduled');
      expect(file.body).not.toContain('in_progress');
    });
  });

  describe('earlier decisions', () => {
    it('FD-7 lets an employee be offered a visit, not only assigned', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const actor = await login(w, asha);
      const made = await visit(w);
      await publish(w);
      await ok(w.owner, 'POST', `/coverage/visits/${made.id}/offers`, {
        version: (await ok(w.owner, 'GET', `/schedule/visits/${made.id}`)).version,
        caregiverId: asha.id,
        deadlineMinutes: 240,
        message: null,
      });
      const own = await ok(actor, 'GET', '/me/offers');
      expect(own[0].status).toBe('pending');
      await ok(actor, 'POST', `/me/offers/${own[0].id}/accept`);
      await ok(w.owner, 'POST', `/coverage/offers/${own[0].id}/confirm`);
      expect((await ok(w.owner, 'GET', `/schedule/visits/${made.id}`)).caregiverId).toBe(asha.id);
    });
  });

  describe('employee location check (founder 6.3)', () => {
    /** Turns the check on and pins Margaret's home at 1412 Oak Street. */
    const turnOn = async (w: World) => {
      const settings = await ok(w.owner, 'GET', '/agency/settings');
      await ok(w.owner, 'PUT', '/agency/settings', {
        name: settings.name,
        timezone: settings.timezone,
        opsEmail: settings.opsEmail,
        offerDeadlineMinutes: settings.offerDeadlineMinutes,
        visitToleranceMinutes: settings.visitToleranceMinutes,
        timesheetPeriod: settings.timesheetPeriod,
        timesheetAnchor: settings.timesheetAnchor,
        normalTravelMinutes: settings.normalTravelMinutes,
        locationCheck: true,
        locationRadiusMeters: 150,
        version: settings.version,
      });
      const place = w.place;
      await ok(w.owner, 'PATCH', `/clients/${w.client.id}/locations/${place.id}`, {
        label: place.label,
        addressLine1: place.addressLine1,
        addressLine2: place.addressLine2,
        city: place.city,
        province: place.province,
        postalCode: place.postalCode,
        accessNotes: place.accessNotes,
        isPrimary: place.isPrimary,
        areaId: place.areaId,
        keepArea: true,
        latitude: 49.2569,
        longitude: -123.1465,
        version: place.version,
      });
    };
    const near = { latitude: 49.2571, longitude: -123.1466, accuracyMeters: 20 };
    const far = { latitude: 49.2827, longitude: -123.1207, accuracyMeters: 15 };

    it('is off unless the agency turns it on', async () => {
      const w = await setup();
      const asha = await carer(w, 'Asha');
      const me = await login(w, asha);
      const made = await visit(w, { caregiverId: asha.id });
      await publish(w);
      expect((await ok(me, 'GET', `/me/visits/${made.id}`)).askLocation).toBe(false);
      await press(me, made.id, 'in', feb(2, 9), { position: far });
      const evidence = await ok(w.owner, 'GET', `/schedule/visits/${made.id}/evidence`);
      expect(evidence.clock[0].location).toBeNull();
    });

    it('flags an employee who clocks in away from the client, or without a location', async () => {
      const w = await setup();
      await turnOn(w);
      const asha = await carer(w, 'Asha');
      const me = await login(w, asha);
      const made = await visit(w, { caregiverId: asha.id });
      await publish(w);
      expect((await ok(me, 'GET', `/me/visits/${made.id}`)).askLocation).toBe(true);
      await press(me, made.id, 'in', feb(2, 9), { position: far });
      await press(me, made.id, 'out', feb(2, 11));
      const evidence = await ok(w.owner, 'GET', `/schedule/visits/${made.id}/evidence`);
      expect(evidence.clock[0].location).toMatchObject({ status: 'outside' });
      expect(evidence.clock[0].location.distanceMeters).toBeGreaterThan(2000);
      const review = await ok(w.owner, 'GET', `/verification/visits/${made.id}`);
      const messages = review.outcome.exceptions.map((item: Json) => item.message);
      expect(messages).toContain('Clocked out without sharing a location');
      expect(
        messages.some((text: string) =>
          /^Clocked in 3\.\d km from the client's address$/.test(text),
        ),
      ).toBe(true);
    });

    it('passes an employee at the address, and never keeps a contractor’s position', async () => {
      const w = await setup();
      await turnOn(w);
      const asha = await carer(w, 'Asha');
      const sam = await carer(w, 'Sam', 'contractor');
      const ashaIn = await login(w, asha);
      const samIn = await login(w, sam);
      const first = await visit(w, { caregiverId: asha.id });
      const second = await visit(w, { startMinute: 720, endMinute: 840 });
      await publish(w);
      await ok(w.owner, 'POST', `/coverage/visits/${second.id}/offers`, {
        version: (await ok(w.owner, 'GET', `/schedule/visits/${second.id}`)).version,
        caregiverId: sam.id,
        deadlineMinutes: 240,
        message: null,
      });
      const [offered] = await ok(samIn, 'GET', '/me/offers');
      await ok(samIn, 'POST', `/me/offers/${offered.id}/accept`);
      await ok(w.owner, 'POST', `/coverage/offers/${offered.id}/confirm`);
      await press(ashaIn, first.id, 'in', feb(2, 9), { position: near });
      await press(ashaIn, first.id, 'out', feb(2, 11), { position: near });
      const clean = await ok(w.owner, 'GET', `/verification/visits/${first.id}`);
      expect(clean.outcome.exceptions).toEqual([]);
      expect((await ok(samIn, 'GET', `/me/visits/${second.id}`)).askLocation).toBe(false);
      await press(samIn, second.id, 'in', feb(2, 12), { position: far });
      const evidence = await ok(w.owner, 'GET', `/schedule/visits/${second.id}/evidence`);
      expect(evidence.clock[0].location).toBeNull();
      const rows = await h.context
        .current()
        .select()
        .from(clockEventsTable)
        .where(eq(clockEventsTable.visitId, second.id));
      expect(rows[0]?.latitude).toBeNull();
    });
  });

  describe('step 12: whole app', () => {
    it('12.1 shows the owner who did what, by name, and keeps other agencies out', async () => {
      const w = await setup();
      const other = await setup();
      const log = await ok(w.owner, 'GET', '/agency/audit-log');
      expect(log.length).toBeGreaterThan(0);
      expect(log[0]).toMatchObject({ actorName: expect.any(String), action: expect.any(String) });
      expect(log.some((entry: Json) => entry.what === 'Client' && entry.action === 'Added')).toBe(
        true,
      );
      const theirs = await ok(other.owner, 'GET', '/agency/audit-log');
      const mine = new Set(log.map((entry: Json) => entry.entityId));
      expect(theirs.some((entry: Json) => mine.has(entry.entityId))).toBe(false);
      const kinds = await ok(w.owner, 'GET', '/agency/audit-log/kinds');
      expect(kinds.map((kind: Json) => kind.label)).toContain('Client');
    });
  });
});
