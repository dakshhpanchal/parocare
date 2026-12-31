import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { sql } from 'drizzle-orm';

import { createHarness, engines, type Harness, type SignedIn } from './harness.js';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
type Json = Record<string, unknown> & { id: string; version: number };

// The harness clock is 2026-01-31 14:30 UTC, which is the same day in Vancouver.
const MONDAY = '2026-02-02';

const profile = {
  name: 'Margaret Chen',
  preferredName: null,
  dateOfBirth: '1942-03-12',
  serviceNotes: null,
};
const contact = {
  name: 'David Chen',
  relationship: 'Son',
  phone: '604-555-0100',
  email: null,
  canAuthorize: true,
  authorityNote: null,
};
const location = {
  label: 'Home',
  addressLine1: '1412 Oak Street',
  addressLine2: null,
  city: 'Vancouver',
  province: 'BC',
  postalCode: 'V6H 1C1',
  accessNotes: null,
};
const active = { ...profile, status: 'active', contact, location };

describe.each(engines)('client records on $engine', ({ open, concurrent }) => {
  let h: Harness;
  let n = 0;
  beforeAll(async () => {
    h = await createHarness(open);
  }, 30_000);
  afterAll(async () => {
    await h.close();
  });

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
    return response.statusCode < 300 ? 'OK' : response.json().error.code;
  };
  const agency = () => h.agency(`clients${(n += 1)}${concurrent ? 'p' : 'l'}`);
  const add = (owner: SignedIn, body: object = active): Promise<Json> =>
    ok(owner, 'POST', '/clients', body);
  const get = (owner: SignedIn, id: string) => ok(owner, 'GET', `/clients/${id}`);
  const setStatus = async (owner: SignedIn, id: string, status: string, over: object = {}) =>
    ok(owner, 'POST', `/clients/${id}/status`, {
      status,
      reason: 'Family called',
      version: (await get(owner, id)).version,
      ...over,
    });
  const audit = async (tenantId: string, action: string) => {
    const result: unknown = await h.context
      .current()
      .execute(
        sql`select details from audit_log where tenant_id = ${tenantId} and action = ${action} order by occurred_at, id`,
      );
    const rows = Array.isArray(result) ? result : (result as { rows: unknown[] }).rows;
    return (rows as Array<{ details: unknown }>).map((row) => row.details);
  };
  const auditText = async (tenantId: string) => {
    const result: unknown = await h.context
      .current()
      .execute(sql`select details from audit_log where tenant_id = ${tenantId}`);
    return JSON.stringify(Array.isArray(result) ? result : (result as { rows: unknown[] }).rows);
  };

  describe('health history', () => {
    it('keeps each old text with its author, and only the field name in the audit log', async () => {
      const owner = await agency();
      const { id } = await add(owner, { ...active, allergies: 'Penicillin' });
      const body = { ...profile, allergies: 'Penicillin, latex', medicalNotes: null };
      await ok(owner, 'PATCH', `/clients/${id}`, { ...body, version: 1 });
      await ok(owner, 'PATCH', `/clients/${id}`, { ...body, preferredName: 'Maggie', version: 2 });

      const history = await ok(owner, 'GET', `/clients/${id}/health-history`);
      expect(history).toMatchObject([
        { field: 'allergies', before: 'Penicillin', after: 'Penicillin, latex' },
        { field: 'allergies', before: null, after: 'Penicillin' },
      ]);
      expect(history[0]).toMatchObject({
        changedBy: 'Alex Owner',
        changedAt: '2026-01-31T14:30:00.000Z',
      });
      const updates = await audit(owner.tenantId, 'clients.record.updated');
      expect(updates).toHaveLength(2);
      expect(updates).toContainEqual({ changed: ['allergies'] });
      expect(updates).toContainEqual({ changed: ['preferredName'] });
      expect(await auditText(owner.tenantId)).not.toMatch(/enicillin|latex|Maggie|Chen|604/);
    });

    it('can’t be changed, and stays in its agency', async () => {
      const owner = await agency();
      const { id } = await add(owner, { ...active, allergies: 'Penicillin' });
      for (const table of ['client_health_history', 'client_status_history']) {
        for (const change of [`UPDATE ${table} SET version = 2`, `DELETE FROM ${table}`]) {
          await expect(h.exec(change)).rejects.toThrow(/append-only/);
        }
        await expect(h.exec(`TRUNCATE ${table}`)).rejects.toThrow(/append-only/);
      }
      const other = await agency();
      const caregiver = await h.join(owner, `carer${n}${concurrent}@clients.test`, ['caregiver']);
      expect(await refusal(other, 'GET', `/clients/${id}/health-history`)).toBe('NOT_FOUND');
      expect(await refusal(caregiver, 'GET', `/clients/${id}/health-history`)).toBe('FORBIDDEN');
    });
  });

  describe('duplicate clients', () => {
    it('warns, and records who went on', async () => {
      const owner = await agency();
      const first = await add(owner);
      const again = { ...profile, name: 'margaret  chen', status: 'inquiry' };
      const warned = await call(owner, 'POST', '/clients', again);
      expect(warned.statusCode).toBe(409);
      expect(warned.json().error).toMatchObject({
        code: 'POSSIBLE_DUPLICATE',
        message: expect.stringContaining('Margaret Chen, born 1942-03-12'),
      });
      await add(owner, { ...again, confirmDuplicate: true });
      expect(await audit(owner.tenantId, 'clients.record.created')).toContainEqual({
        duplicateConfirmed: true,
        matches: [first.id],
      });
      expect((await ok(owner, 'GET', `/clients`)).length).toBe(2);
    });

    it('never mentions another agency’s client', async () => {
      await add(await agency());
      expect(await refusal(await agency(), 'POST', '/clients', active)).toBe('OK');
    });

    it('asks when a later edit makes two alike, but not again for the same pair', async () => {
      const owner = await agency();
      await add(owner);
      const son = { ...profile, dateOfBirth: '1970-05-05', status: 'inquiry' };
      const { id } = await add(owner, son);
      const phone = { ...contact, isPrimary: true };
      const contacts = `/clients/${id}/contacts`;
      expect(await refusal(owner, 'POST', contacts, phone)).toBe('POSSIBLE_DUPLICATE');
      await ok(owner, 'POST', contacts, { ...phone, confirmDuplicate: true });
      expect(await audit(owner.tenantId, 'clients.contact.created')).toContainEqual(
        expect.objectContaining({ duplicateConfirmed: true }),
      );
      const { status: _, ...body } = son;
      const change = { ...body, dateOfBirth: null, version: 1 };
      expect(await refusal(owner, 'PATCH', `/clients/${id}`, change)).toBe('OK');

      const third = await add(owner, { ...son, name: 'Henry Lee' });
      const renamed = { ...profile, version: 1 };
      expect(await refusal(owner, 'PATCH', `/clients/${third.id}`, renamed)).toBe(
        'POSSIBLE_DUPLICATE',
      );
    });

    it.runIf(concurrent)('lets one of two people adding the same client through', async () => {
      const owner = await agency();
      const results = await Promise.all(
        Array.from({ length: 4 }, () => refusal(owner, 'POST', '/clients', active)),
      );
      expect(results.filter((result) => result === 'OK')).toHaveLength(1);
      expect(new Set(results)).toEqual(new Set(['OK', 'POSSIBLE_DUPLICATE']));
    });
  });

  describe('becoming active', () => {
    it('needs an address and a contact who can be reached', async () => {
      const owner = await agency();
      const bare = { ...profile, status: 'active' };
      expect(await refusal(owner, 'POST', '/clients', bare)).toBe('VALIDATION_ERROR');
      const unreachable = { ...active, contact: { ...contact, phone: 'n/a' } };
      expect(await refusal(owner, 'POST', '/clients', unreachable)).toBe('VALIDATION_ERROR');

      const { id } = await add(owner, { ...profile, status: 'inquiry' });
      const activate = { status: 'active', reason: 'Agreement signed', version: 1 };
      const refused = await call(owner, 'POST', `/clients/${id}/status`, activate);
      expect(refused.json().error.message).toBe(
        'Before the client can be active, add an address and a contact with a phone number or email.',
      );
      await ok(owner, 'POST', `/clients/${id}/locations`, { ...location, isPrimary: true });
      expect(await refusal(owner, 'POST', `/clients/${id}/status`, activate)).toBe(
        'VALIDATION_ERROR',
      );
      await ok(owner, 'POST', `/clients/${id}/contacts`, { ...contact, isPrimary: false });
      await ok(owner, 'POST', `/clients/${id}/status`, activate);
      expect(await get(owner, id)).toMatchObject({ status: 'active', missing: [] });
    });

    it('creates the contact and address with the client, or nothing', async () => {
      const owner = await agency();
      const { id } = await add(owner);
      expect(await ok(owner, 'GET', `/clients/${id}/contacts`)).toMatchObject([
        { name: 'David Chen', isPrimary: true },
      ]);
      expect(await ok(owner, 'GET', `/clients/${id}/locations`)).toMatchObject([
        { postalCode: 'V6H 1C1', isPrimary: true },
      ]);
      const wrongCode = { ...active, name: 'Ann Roy', location: { ...location, postalCode: 'X' } };
      expect(await refusal(owner, 'POST', '/clients', wrongCode)).toBe('VALIDATION_ERROR');
      expect((await ok(owner, 'GET', '/clients?q=Ann')).length).toBe(0);
    });

    it('leaves an older active client editable, and says what is missing', async () => {
      const owner = await agency();
      const { id } = await add(owner, { ...profile, status: 'inquiry' });
      await h.exec(`UPDATE clients SET status = 'active' WHERE id = '${id}'`);
      expect((await get(owner, id)).missing).toEqual(['address', 'contact']);
      const edit = { ...profile, serviceNotes: 'Mornings', version: 1 };
      expect(await refusal(owner, 'PATCH', `/clients/${id}`, edit)).toBe('OK');
      await setStatus(owner, id, 'on_hold');
      expect((await get(owner, id)).missing).toEqual([]);
      const back = { status: 'active', reason: 'Back', version: 3 };
      expect(await refusal(owner, 'POST', `/clients/${id}/status`, back)).toBe('VALIDATION_ERROR');
    });
  });

  describe('contacts', () => {
    const setup = async () => {
      const owner = await agency();
      const { id } = await add(owner, { ...profile, status: 'inquiry' });
      const path = `/clients/${id}/contacts`;
      const person = (name: string, phone: string, isPrimary = false) =>
        ok(owner, 'POST', path, { ...contact, name, phone, isPrimary }) as Promise<Json>;
      const primaries = async () =>
        (await ok(owner, 'GET', path))
          .filter((item: Json) => item.isPrimary)
          .map((item: Json) => item.name);
      return { owner, path, person, primaries };
    };

    it('makes the first one primary and refuses the same person twice', async () => {
      const { owner, path, person, primaries } = await setup();
      const david = await person('David Chen', '604-555-0100');
      await person('Amy Chen', '604-555-0101');
      expect(await primaries()).toEqual(['David Chen']);
      const same = { ...contact, name: 'david chen', phone: '(604) 555 0100', isPrimary: false };
      expect(await refusal(owner, 'POST', path, same)).toBe('DUPLICATE_CONTACT');
      const edit = { ...contact, isPrimary: false, version: david.version };
      expect(await refusal(owner, 'PATCH', `${path}/${david.id}`, edit)).toBe('VALIDATION_ERROR');
      const kept = { ...edit, isPrimary: true, relationship: 'Nephew' };
      expect(await refusal(owner, 'PATCH', `${path}/${david.id}`, kept)).toBe('OK');
    });

    it('never leaves contacts without a primary one', async () => {
      const { owner, path, person, primaries } = await setup();
      const david = await person('David Chen', '604-555-0100');
      const amy = await person('Amy Chen', '604-555-0101');
      const ben = await person('Ben Chen', '604-555-0102');
      const remove = (id: string, primaryId?: string) =>
        refusal(owner, 'DELETE', `${path}/${id}${primaryId ? `?primaryId=${primaryId}` : ''}`);
      expect(await remove(david.id)).toBe('PRIMARY_CONTACT_NEEDED');
      expect(await remove(david.id, david.id)).toBe('NOT_FOUND');
      expect(await primaries()).toEqual(['David Chen']);
      expect(await remove(david.id, ben.id)).toBe('OK');
      expect(await primaries()).toEqual(['Ben Chen']);
      expect(await remove(ben.id)).toBe('OK');
      expect(await primaries()).toEqual(['Amy Chen']);
      expect(await remove(amy.id)).toBe('OK');
    });
  });

  describe('a hospital stay', () => {
    const world = async () => {
      const owner = await agency();
      const { id } = await add(owner);
      const [home] = await ok(owner, 'GET', `/clients/${id}/locations`);
      const visit = (date: string, over: object = {}): Promise<Json> =>
        ok(owner, 'POST', '/schedule/visits', {
          clientId: id,
          locationId: home.id,
          date,
          startMinute: 540,
          endMinute: 660,
          service: 'Personal care',
          instructions: null,
          caregiverId: null,
          overrideReason: null,
          ...over,
        });
      const carer = async (name: string, areaIds: string[] = []): Promise<Json> => {
        const person = await ok(owner, 'POST', '/caregivers', {
          name,
          email: null,
          phone: '604-555-0110',
          status: 'active',
          skills: [],
          preferredWeeklyMinutes: null,
          areaIds,
        });
        await ok(owner, 'POST', `/caregivers/${person.id}/engagements`, {
          type: 'employee',
          startsOn: '2026-01-01',
          endsOn: null,
        });
        return person;
      };
      return { owner, id, home: home as Json, visit, carer };
    };

    it('keeps the expected return and its corrections in the status history', async () => {
      const { owner, id, visit } = await world();
      const planned = await visit(MONDAY);
      const past = { expectedReturnOn: '2026-01-30' };
      await expect(setStatus(owner, id, 'hospitalized', past)).rejects.toThrow(/already passed/);
      const wrong = { expectedReturnOn: '2026-02-10' };
      await expect(setStatus(owner, id, 'on_hold', wrong)).rejects.toThrow(/Only a hospitalized/);
      await setStatus(owner, id, 'hospitalized', wrong);
      const later = { expectedReturnOn: '2026-02-20', reason: 'Longer stay' };
      const url = `/clients/${id}/expected-return`;
      await ok(owner, 'PATCH', url, { ...later, version: 2 });
      expect(await get(owner, id)).toMatchObject({
        status: 'hospitalized',
        expectedReturnOn: '2026-02-20',
      });
      expect(await refusal(owner, 'PATCH', url, { ...later, version: 3 })).toBe('VALIDATION_ERROR');
      expect(await ok(owner, 'GET', `/schedule/visits/${planned.id}`)).toMatchObject({
        date: MONDAY,
        status: 'scheduled',
        version: planned.version,
      });
      await setStatus(owner, id, 'active');
      expect((await get(owner, id)).expectedReturnOn).toBeNull();
      expect(await refusal(owner, 'PATCH', url, { ...later, version: 4 })).toBe('VALIDATION_ERROR');

      const history = await ok(owner, 'GET', `/clients/${id}/status-history`);
      expect(history).toHaveLength(4);
      expect(history).toContainEqual(
        expect.objectContaining({
          fromStatus: 'hospitalized',
          toStatus: 'hospitalized',
          expectedReturnOn: '2026-02-20',
          reason: 'Longer stay',
          changedBy: 'Alex Owner',
        }),
      );
      expect(await auditText(owner.tenantId)).not.toMatch(/Longer stay|Family called/);
    });

    it('shows on upcoming visits everywhere, and nobody can be assigned', async () => {
      const { owner, id, visit, carer } = await world();
      const asha = await carer('Asha');
      const planned = await visit(MONDAY);
      const cancelled = await visit('2026-02-03');
      await ok(owner, 'POST', `/schedule/visits/${cancelled.id}/cancel`, {
        reason: 'Family away',
        scope: 'this',
        version: cancelled.version,
      });
      const old = await visit('2026-02-04');
      await h.exec(`UPDATE visits SET date = '2026-01-20' WHERE id = '${old.id}'`);
      const suggestions = () =>
        ok(owner, 'GET', `/coverage/visits/${planned.id}/suggestions`) as Promise<{
          visit: { version: number; problems: object[] };
          suggestions: object[];
        }>;
      expect((await suggestions()).suggestions).toHaveLength(1);

      await setStatus(owner, id, 'hospitalized');
      const problem = { code: 'clientNotActive', message: 'Client is hospitalized' };
      const rows = await ok(owner, 'GET', `/clients/${id}/visits?pageSize=20`);
      const problems = (visitId: string) =>
        rows.find((row: Json) => row.id === visitId).problems as object[];
      expect(problems(planned.id)).toEqual([problem]);
      expect(problems(old.id)).toEqual([]);
      expect(rows.find((row: Json) => row.id === cancelled.id)).toMatchObject({
        cancelReason: 'Family away',
        problems: [],
      });
      const covering = await suggestions();
      expect(covering.visit.problems).toEqual([problem]);
      expect(covering.suggestions).toEqual([]);
      const queue = await ok(owner, 'GET', '/coverage');
      expect(queue[0].reason).toContain('Client is hospitalized');
      const assign = {
        version: covering.visit.version,
        caregiverId: asha.id,
        overrideReason: null,
      };
      const url = `/coverage/visits/${planned.id}/assign`;
      expect(await refusal(owner, 'POST', url, assign)).toBe('VALIDATION_ERROR');

      await setStatus(owner, id, 'active');
      expect((await suggestions()).suggestions).toHaveLength(1);
    });

    it('matches by the address the visit is at, not the client’s first one', async () => {
      const { owner, id, home, visit, carer } = await world();
      const area = (name: string) =>
        ok(owner, 'POST', '/agency/areas', { name, postalPrefixes: [] }) as Promise<Json>;
      const [west, east] = [await area('West'), await area('East')];
      await ok(owner, 'PATCH', `/clients/${id}/locations/${home.id}`, {
        ...location,
        isPrimary: true,
        areaId: west.id,
        version: home.version,
      });
      const daughter = await ok(owner, 'POST', `/clients/${id}/locations`, {
        ...location,
        label: 'Daughter’s house',
        isPrimary: false,
        areaId: east.id,
      });
      await carer('Wendy', [west.id]);
      await carer('Esther', [east.id]);
      const planned = await visit(MONDAY);
      const nearby = async () => {
        const url = `/coverage/visits/${planned.id}/suggestions`;
        return (await ok(owner, 'GET', url)).suggestions
          .filter((item: { reasons: string[] }) => item.reasons.includes('In their area'))
          .map((item: Json) => item.name);
      };
      expect(await nearby()).toEqual(['Wendy']);
      await ok(owner, 'PUT', `/schedule/visits/${planned.id}`, {
        locationId: daughter.id,
        date: MONDAY,
        startMinute: 540,
        endMinute: 660,
        service: 'Personal care',
        instructions: null,
        caregiverId: null,
        overrideReason: null,
        scope: 'this',
        version: planned.version,
      });
      expect(await nearby()).toEqual(['Esther']);
    });
  });
});
