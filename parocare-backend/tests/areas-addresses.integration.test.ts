import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { auditLogTable } from '../src/database/platform.tables.js';
import { serviceAreasTable } from '../src/modules/areas/infrastructure/tables.js';
import { createHarness, engines, type Harness, type SignedIn } from './harness.js';
import { CONTACT } from './samples.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe.each(engines)('areas, addresses and credentials on $engine', ({ open, concurrent }) => {
  let h: Harness;
  let n = 0;
  let w: Awaited<ReturnType<typeof setup>>;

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
    return response.json().data as Json;
  };
  const failure = async (actor: SignedIn, method: Method, url: string, payload?: object) => {
    const response = await call(actor, method, url, payload);
    return { status: response.statusCode, ...(response.json().error as Json) } as Json;
  };
  const address = (postalCode: string, over: object = {}) => ({
    label: 'Home',
    addressLine1: '1 Sample Street',
    addressLine2: null,
    city: 'Vancouver',
    province: 'BC',
    postalCode,
    accessNotes: null,
    isPrimary: false,
    areaId: null,
    ...over,
  });
  const profile = (name: string, areaIds: string[] = []) => ({
    name,
    email: null,
    phone: '604-555-0110',
    status: 'active',
    skills: [],
    preferredWeeklyMinutes: null,
    areaIds,
  });

  /** West holds V6K, East holds V5L, and 30 minutes lie between them. */
  const setup = async () => {
    n += 1;
    h.clock.set(new Date('2026-01-05T17:00:00Z'));
    const owner = await h.agency(`aa${n}${concurrent ? 'p' : 'l'}`);
    const add = (name: string, postalPrefixes: string[]) =>
      ok(owner, 'POST', '/agency/areas', { name, postalPrefixes });
    const west = await add('West', ['V6K']);
    const east = await add('East', ['V5L']);
    const drive = { fromAreaId: west.id, toAreaId: east.id };
    await ok(owner, 'PUT', '/agency/travel', { ...drive, minutes: 30 });
    const { isPrimary: _, ...home } = address('V6K 1A1');
    const client = await ok(owner, 'POST', '/clients', {
      name: 'Margaret Chen',
      preferredName: null,
      dateOfBirth: null,
      serviceNotes: null,
      status: 'active',
      contact: CONTACT,
      location: home,
    });
    const places = `/clients/${client.id}/locations`;
    const [place] = (await ok(owner, 'GET', places)) as [Json];
    const ben = await ok(owner, 'POST', '/caregivers', profile('Ben', [west.id]));
    await ok(owner, 'POST', `/caregivers/${ben.id}/engagements`, {
      type: 'employee',
      startsOn: '2025-12-01',
      endsOn: null,
    });
    const visit = (date: string, locationId = place.id as string) =>
      ok(owner, 'POST', '/schedule/visits', {
        clientId: client.id,
        locationId,
        date,
        startMinute: 540,
        endMinute: 600,
        service: 'Personal care',
        instructions: null,
        caregiverId: null,
        overrideReason: null,
      });
    const impact = (id: string) => ok(owner, 'GET', `/agency/areas/${id}/impact`);
    const remove = async (id: string) =>
      ok(owner, 'DELETE', `/agency/areas/${id}?confirmed=${(await impact(id)).token}`);
    const placeNow = async (id: string) => {
      const all = (await ok(owner, 'GET', places)) as unknown as Json[];
      return all.find((item) => item.id === id) as Json;
    };
    const audits = async (action: string) =>
      (await h.context
        .current()
        .select()
        .from(auditLogTable)
        .where(and(eq(auditLogTable.tenantId, owner.tenantId), eq(auditLogTable.action, action)))
        .orderBy(asc(auditLogTable.occurredAt), asc(auditLogTable.id))) as unknown as Array<{
        actorId: string;
        entityId: string;
        details: Json;
      }>;
    return {
      owner,
      west,
      east,
      drive,
      client,
      places,
      place,
      ben,
      visit,
      impact,
      remove,
      placeNow,
      audits,
    };
  };

  beforeAll(async () => {
    h = await createHarness(open);
  });
  beforeEach(async () => {
    w = await setup();
  }, 30_000);
  afterAll(async () => {
    await h.close();
  });

  describe('removing an area', () => {
    it('counts what it would touch, in this agency only', async () => {
      await w.visit('2026-01-06');
      await w.visit('2026-01-07');
      const elsewhere = await ok(w.owner, 'POST', w.places, address('V5L 1A1'));
      await w.visit('2026-01-08', elsewhere.id);
      expect(await w.impact(w.west.id)).toMatchObject({
        name: 'West',
        addresses: 1,
        caregivers: 1,
        driveTimes: 1,
        upcomingVisits: 2,
        unsettledVisits: 0,
      });
      const path = `/agency/areas/${w.west.id}/impact`;
      const other = await setup();
      expect((await failure(other.owner, 'GET', path)).status).toBe(404);
      expect(
        (await failure(other.owner, 'DELETE', `/agency/areas/${w.west.id}?confirmed=x`)).status,
      ).toBe(404);
      const scheduler = await h.join(w.owner, `s${n}@area.test`, ['scheduler']);
      expect((await failure(scheduler, 'GET', path)).status).toBe(403);
    });

    it('asks again when the impact changed, and removes nothing', async () => {
      const { token } = await w.impact(w.west.id);
      await ok(w.owner, 'POST', w.places, address('V6K 2B2'));
      const path = `/agency/areas/${w.west.id}?confirmed=${token}`;
      expect(await failure(w.owner, 'DELETE', path)).toMatchObject({
        status: 409,
        code: 'AREA_IMPACT_CHANGED',
      });
      expect((await call(w.owner, 'DELETE', `/agency/areas/${w.west.id}`)).statusCode).toBe(422);
      expect((await w.placeNow(w.place.id)).areaId).toBe(w.west.id);
      expect((await w.impact(w.west.id)).addresses).toBe(2);
      await w.remove(w.west.id);
    });

    it('asks again when one address took the place of another', async () => {
      const { token, addresses } = await w.impact(w.west.id);
      await ok(w.owner, 'POST', w.places, address('V6K 2B2'));
      const { version } = await w.placeNow(w.place.id);
      const moved = address('V6K 1A1', { isPrimary: true, areaId: w.east.id, version });
      await ok(w.owner, 'PATCH', `${w.places}/${w.place.id}`, moved);
      expect((await w.impact(w.west.id)).addresses).toBe(addresses);
      const path = `/agency/areas/${w.west.id}?confirmed=${token}`;
      expect(await failure(w.owner, 'DELETE', path)).toMatchObject({
        status: 409,
        code: 'AREA_IMPACT_CHANGED',
      });
    });

    it('takes it off addresses and caregivers; the same name later does not bring it back', async () => {
      await w.remove(w.west.id);
      expect((await w.placeNow(w.place.id)).areaId).toBeNull();
      expect((await ok(w.owner, 'GET', `/caregivers/${w.ben.id}`)).areaIds).toEqual([]);
      expect(await h.count(`client_locations WHERE area_id = '${w.west.id}'`)).toBe(0);
      expect(await h.count(`caregivers WHERE '${w.west.id}' = ANY (area_ids)`)).toBe(0);
      const again = await ok(w.owner, 'POST', '/agency/areas', {
        name: 'West',
        postalPrefixes: ['V6K'],
      });
      expect((await w.placeNow(w.place.id)).areaId).toBeNull();
      expect(await w.impact(again.id)).toMatchObject({
        addresses: 0,
        caregivers: 0,
        driveTimes: 0,
      });
    });

    it('leaves a caregiver’s other areas alone', async () => {
      const amy = await ok(w.owner, 'POST', '/caregivers', profile('Amy', [w.west.id, w.east.id]));
      await w.remove(w.west.id);
      expect((await ok(w.owner, 'GET', `/caregivers/${amy.id}`)).areaIds).toEqual([w.east.id]);
    });

    it.runIf(concurrent)(
      'leaves nothing pointing to it when an address is saved meanwhile',
      async () => {
        for (let round = 0; round < 5; round += 1) {
          const area = await ok(w.owner, 'POST', '/agency/areas', { name: `Round ${round}` });
          const { token } = await w.impact(area.id);
          const answers = await Promise.all([
            call(w.owner, 'DELETE', `/agency/areas/${area.id}?confirmed=${token}`),
            call(w.owner, 'POST', w.places, address('V7L 1A1', { areaId: area.id })),
            call(w.owner, 'POST', '/caregivers', profile(`New ${round}`, [area.id])),
          ]);
          expect(answers.map((answer) => answer.statusCode).every((code) => code < 500)).toBe(true);
          const live = await h.count(
            `service_areas WHERE id = '${area.id}' AND deleted_at IS NULL`,
          );
          const users =
            (await h.count(`client_locations WHERE area_id = '${area.id}'`)) +
            (await h.count(`caregivers WHERE '${area.id}' = ANY (area_ids)`));
          if (live === 0) {
            expect(users).toBe(0);
          }
        }
      },
    );

    it.runIf(concurrent)(
      'makes a save that arrives during a removal wait, then refuses the area',
      async () => {
        let removed!: () => void;
        let commit!: () => void;
        const reached = new Promise<void>((resolve) => (removed = resolve));
        const release = new Promise<void>((resolve) => (commit = resolve));
        const removal = h.context.run(async () => {
          await h.context
            .current()
            .update(serviceAreasTable)
            .set({ deletedAt: new Date() })
            .where(eq(serviceAreasTable.id, w.west.id));
          removed();
          await release;
        });
        await reached;
        const saves = [
          call(w.owner, 'POST', w.places, address('V7L 1A1', { areaId: w.west.id })),
          call(w.owner, 'POST', '/caregivers', profile('Late', [w.west.id])),
        ];
        for (let tries = 0; tries < 40; tries += 1) {
          const waiting = await h.count(
            "pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
          );
          if (waiting >= saves.length) break;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        commit();
        await removal;
        expect((await Promise.all(saves)).map((answer) => answer.statusCode)).toEqual([422, 422]);
      },
    );
  });

  describe('a caregiver’s usual areas', () => {
    const warnings = async (caregiverId: string, locationId: string) => {
      const result = await ok(w.owner, 'POST', '/schedule/check', {
        clientId: w.client.id,
        locationId,
        date: '2026-01-06',
        startMinute: 540,
        endMinute: 600,
        visitId: null,
        caregiverId,
      });
      return result.findings.map((item: { code: string }) => item.code) as string[];
    };

    it('warns outside them, but not when none of them exist any more', async () => {
      const east = await ok(w.owner, 'POST', w.places, address('V5L 1A1'));
      expect(await warnings(w.ben.id, east.id)).toContain('outsideArea');
      expect(await warnings(w.ben.id, w.place.id)).not.toContain('outsideArea');
      // As left by a removal made before removing an area cleaned up after itself.
      await h.exec(`UPDATE service_areas SET deleted_at = now() WHERE id = '${w.west.id}'`);
      expect(await warnings(w.ben.id, east.id)).not.toContain('outsideArea');
      const amy = await ok(w.owner, 'POST', '/caregivers', profile('Amy'));
      await h.exec(
        `UPDATE caregivers SET area_ids = ARRAY['${w.west.id}','${w.east.id}']::uuid[] WHERE id = '${amy.id}'`,
      );
      const north = await ok(w.owner, 'POST', '/agency/areas', { name: 'North' });
      const far = await ok(w.owner, 'POST', w.places, address('V7L 1A1', { areaId: north.id }));
      expect(await warnings(amy.id, far.id)).toContain('outsideArea');
      expect(await warnings(amy.id, east.id)).not.toContain('outsideArea');
    });
  });

  describe('a changed postal code', () => {
    const save = (postalCode: string, over: object = {}) => ({
      ...address(postalCode, { isPrimary: true, areaId: w.west.id, version: w.place.version }),
      ...over,
    });
    const path = () => `${w.places}/${w.place.id}`;

    it.each([
      ['points to another area', 'V5L 1A1', 'V5L 1A1 is in East'],
      ['points to no area', 'V3L 1A1', 'V3L 1A1 isn’t in the area saved'],
    ])('needs a choice when it %s', async (_, code, message) => {
      const refused = await failure(w.owner, 'PATCH', path(), save(code));
      expect(refused).toMatchObject({ status: 409, code: 'AREA_CHOICE_NEEDED' });
      expect(refused.message).toContain(message);
      expect(await w.placeNow(w.place.id)).toMatchObject({
        postalCode: 'V6K 1A1',
        areaId: w.west.id,
      });
      const kept = await ok(w.owner, 'PATCH', path(), save(code, { keepArea: true }));
      expect(kept).toMatchObject({ postalCode: code, areaId: w.west.id });
    });

    it('takes the area chosen instead, or that of the postal code when none is', async () => {
      const chosen = await ok(w.owner, 'PATCH', path(), save('V3L 1A1', { areaId: w.east.id }));
      expect(chosen.areaId).toBe(w.east.id);
      const next = { areaId: null, version: chosen.version };
      expect((await ok(w.owner, 'PATCH', path(), save('V6K 9Z9', next))).areaId).toBe(w.west.id);
      // Both happen at the same test time, so in either order.
      const recorded = await w.audits('clients.location.updated');
      expect(recorded.map((entry) => entry.details)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ previousAreaId: w.west.id, areaId: w.east.id }),
          expect.objectContaining({ previousAreaId: w.east.id, areaId: w.west.id }),
        ]),
      );
    });

    it('keeps an area picked by hand for a code outside its prefixes, and one that still fits', async () => {
      const cabin = await ok(w.owner, 'POST', w.places, address('V3L 1A1', { areaId: w.east.id }));
      const edit = { areaId: w.east.id, version: cabin.version };
      const moved = await ok(w.owner, 'PATCH', `${w.places}/${cabin.id}`, address('V3M 1A1', edit));
      expect(moved.areaId).toBe(w.east.id);
      expect((await ok(w.owner, 'PATCH', path(), save('V6K 2B2'))).areaId).toBe(w.west.id);
    });

    it('does not count different spacing or case as a change', async () => {
      const cleared = await ok(w.owner, 'PATCH', path(), save('V6K 1A1', { areaId: null }));
      const again = { areaId: null, version: cleared.version };
      expect(await ok(w.owner, 'PATCH', path(), save('v6k1a1', again))).toMatchObject({
        postalCode: 'V6K 1A1',
        areaId: null,
      });
    });
  });

  describe('postal code checks', () => {
    it.each([
      ['ABC', 'isn’t a Canadian postal code'],
      ['V6K', 'isn’t a Canadian postal code'],
      ['M5V 2T6', 'is a postal code in ON'],
    ])('refuses %s in BC when added, edited or imported', async (code, message) => {
      const added = await failure(w.owner, 'POST', w.places, address(code));
      expect(added).toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
      expect(added.message).toContain(message);
      const edit = address(code, { version: w.place.version });
      const edited = await failure(w.owner, 'PATCH', `${w.places}/${w.place.id}`, edit);
      expect(edited.message).toContain(message);
      const csv = `name,address_line1,city,postal_code\nDoris,1 Elm,Vancouver,${code}`;
      const preview = await ok(w.owner, 'POST', '/imports/clients', { csv, commit: false });
      expect(preview.rows).toMatchObject([{ status: 'error' }]);
      expect(preview.rows[0].problems.join()).toContain(message);
    });

    it('saves and imports the usual form', async () => {
      expect(await ok(w.owner, 'POST', w.places, address('v5l1a1'))).toMatchObject({
        postalCode: 'V5L 1A1',
        areaId: w.east.id,
      });
      const csv = 'name,address_line1,city,postal_code\nDoris,1 Elm,Vancouver,v5l 1a1';
      await ok(w.owner, 'POST', '/imports/clients', { csv, commit: true });
      expect(
        await h.count(`client_locations WHERE tenant_id = '${w.owner.tenantId}'
        AND postal_code = 'V5L 1A1' AND area_id = '${w.east.id}'`),
      ).toBe(2);
    });

    it('lets an address saved before the check be edited, but not to another wrong code', async () => {
      await h.exec(`UPDATE client_locations SET postal_code = 'V6K' WHERE id = '${w.place.id}'`);
      const edit = { areaId: w.west.id, accessNotes: 'Side door', version: w.place.version };
      const saved = await ok(w.owner, 'PATCH', `${w.places}/${w.place.id}`, address('V6K', edit));
      expect(saved).toMatchObject({ postalCode: 'V6K', accessNotes: 'Side door' });
      const wrong = address('V6', { ...edit, version: saved.version });
      expect((await failure(w.owner, 'PATCH', `${w.places}/${w.place.id}`, wrong)).status).toBe(
        422,
      );
    });
  });

  it('records area and settings changes with their values, and undoes them together', async () => {
    const renamed = { name: 'Kits', postalPrefixes: ['V6K', 'V6R'], version: 1 };
    await ok(w.owner, 'PATCH', `/agency/areas/${w.west.id}`, renamed);
    await ok(w.owner, 'PUT', '/agency/travel', { ...w.drive, minutes: 20 });
    await w.visit('2026-01-06');
    await w.remove(w.west.id);
    expect(await w.audits('agency.area.updated')).toMatchObject([
      {
        actorId: w.owner.id,
        entityId: w.west.id,
        details: {
          before: { name: 'West', postalPrefixes: ['V6K'] },
          after: { name: 'Kits', postalPrefixes: ['V6K', 'V6R'] },
        },
      },
    ]);
    const [drive] = await w.audits('agency.areaTravel.updated');
    expect(drive?.details).toMatchObject({ before: 30, after: 20 });
    expect([...(drive?.details.areas as string[])].sort()).toEqual(['East', 'Kits']);
    expect((await w.audits('agency.areaTravel.deleted'))[0]?.details).toMatchObject({
      before: 20,
      after: null,
    });
    expect((await w.audits('agency.area.deleted'))[0]?.details).toEqual({
      name: 'Kits',
      postalPrefixes: ['V6K', 'V6R'],
      affected: {
        addresses: 1,
        caregivers: 1,
        driveTimes: 1,
        upcomingVisits: 1,
        unsettledVisits: 0,
      },
    });
    expect(await w.audits('clients.location.areaRemoved')).toMatchObject([
      { entityId: w.place.id, details: { previousAreaId: w.west.id, areaId: null } },
    ]);
    expect(await w.audits('caregivers.profile.areaRemoved')).toHaveLength(1);

    const settings = await ok(w.owner, 'GET', '/agency/settings');
    const change = { ...settings, normalTravelMinutes: 25, opsEmail: 'private@person.test' };
    await ok(w.owner, 'PUT', '/agency/settings', change);
    const [entry] = await w.audits('agency.settings.updated');
    expect(entry?.details).toEqual({
      changed: ['opsEmail', 'normalTravelMinutes'],
      before: { normalTravelMinutes: 15 },
      after: { normalTravelMinutes: 25 },
    });
    // Nothing is recorded for a change that was refused.
    expect((await failure(w.owner, 'PUT', '/agency/settings', change)).status).toBe(409);
    expect(await w.audits('agency.settings.updated')).toHaveLength(1);
  });

  it('lets only an Owner or Admin stop requiring a credential of everyone', async () => {
    const scheduler = await h.join(w.owner, `sc${n}@area.test`, ['scheduler']);
    const admin = await h.join(w.owner, `ad${n}@area.test`, ['admin']);
    const type = await ok(scheduler, 'POST', '/credential-types', { name: 'CPR', mandatory: true });
    const path = `/credential-types/${type.id}`;
    expect(
      await failure(scheduler, 'PATCH', path, { name: 'CPR', mandatory: false, version: 1 }),
    ).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    // Everything else a Scheduler does with credentials stays.
    const named = { name: 'CPR-C', mandatory: true, version: 1 };
    expect(await ok(scheduler, 'PATCH', path, named)).toMatchObject({ name: 'CPR-C' });
    const off = { name: 'CPR-C', mandatory: false, version: 2 };
    expect(await ok(admin, 'PATCH', path, off)).toMatchObject({ mandatory: false });
    const on = { name: 'CPR-C', mandatory: true, version: 3 };
    expect(await ok(scheduler, 'PATCH', path, on)).toMatchObject({ mandatory: true });
  });
});
