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
});
