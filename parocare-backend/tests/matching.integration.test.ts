import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createHarness, engines, type Harness, type SignedIn } from './harness.js';
import { CONTACT } from './samples.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

// Visits on Monday 12 January are checked from Saturday 31 January, when the two-week
// period 5 to 18 January is over.
const PAST = '2026-01-12';
const PERIOD = { startsOn: '2026-01-05', endsOn: '2026-01-18' };

describe.each(engines)('areas, matching and priority on $engine', ({ open, concurrent }) => {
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
  const message = async (actor: SignedIn, method: Method, url: string, payload?: object) =>
    (await call(actor, method, url, payload)).json().error?.message as string | undefined;

  const requirements = (over: object = {}) => ({
    serviceType: null,
    careNotes: null,
    requiredCredentialTypeIds: [],
    requiredSkills: [],
    excludedCaregiverIds: [],
    version: 0,
    ...over,
  });

  /**
   * West and East, 30 minutes apart. Margaret lives in the West, James in the East.
   * Asha covers the West and can sign in; Ben is allergic to pets.
   */
  const setup = async () => {
    n += 1;
    const label = `mt${n}${concurrent ? 'p' : 'l'}`;
    h.clock.set(new Date('2026-01-01T17:00:00Z'));
    const owner = await h.agency(label);
    const west = await ok(owner, 'POST', '/agency/areas', { name: 'West' });
    const east = await ok(owner, 'POST', '/agency/areas', { name: 'East' });
    await ok(owner, 'PUT', '/agency/travel', {
      fromAreaId: east.id,
      toAreaId: west.id,
      minutes: 30,
    });
    const addClient = async (name: string, areaId: string, needs: object) => {
      const client = await ok(owner, 'POST', '/clients', {
        name,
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
          areaId,
        },
      });
      const [place] = await ok(owner, 'GET', `/clients/${client.id}/locations`);
      await ok(owner, 'PUT', `/clients/${client.id}/requirements`, requirements(needs));
      return { ...client, locationId: place.id };
    };
    const margaret = await addClient('Margaret Chen', west.id, { priority: 'EP0' });
    const james = await addClient('James Wong', east.id, { hasPets: true });
    const people: Record<string, { id: string; actor: SignedIn | null }> = {};
    for (const [name, details, login] of [
      ['Asha', { gender: 'female', areaIds: [west.id] }, true],
      ['Ben', { gender: 'male', petAllergy: true }, false],
    ] as const) {
      const email = `${name.toLowerCase()}@${label}.test`;
      const person = await ok(owner, 'POST', '/caregivers', {
        name,
        email,
        phone: '604-555-0110',
        status: 'active',
        skills: [],
        preferredWeeklyMinutes: null,
        ...details,
      });
      await ok(owner, 'POST', `/caregivers/${person.id}/engagements`, {
        type: 'employee',
        startsOn: '2025-12-01',
        endsOn: null,
        payRateCents: 3000,
      });
      let actor: SignedIn | null = null;
      if (login) {
        await ok(owner, 'POST', `/caregivers/${person.id}/invitation`, { version: person.version });
        await h.worker.drain();
        actor = h.signedIn(
          await h.post('/api/v1/auth/invitations/accept', {
            token: h.mailer.tokenFor(email),
            name,
            password: 'correct-horse-battery',
          }),
        );
      }
      people[name] = { id: person.id, actor };
    }
    const visit = (
      client: { id: string; locationId: string },
      date: string,
      start: number,
      end: number,
      caregiverId: string | null,
    ) =>
      ok(owner, 'POST', '/schedule/visits', {
        clientId: client.id,
        locationId: client.locationId,
        date,
        startMinute: start,
        endMinute: end,
        service: 'Personal care',
        instructions: null,
        caregiverId,
        overrideReason: null,
      });
    return { owner, label, west, east, margaret, james, people, visit };
  };
  const instant = (date: string, minute: number) =>
    new Date(Date.parse(`${date}T08:00:00Z`) + minute * 60_000);

  beforeAll(async () => {
    h = await createHarness(open);
  });

  afterAll(async () => {
    await h.close();
  });

  it('keeps areas and travel times per agency, and only office staff change them', async () => {
    const w = await setup();
    const other = await setup();
    expect(await message(w.owner, 'POST', '/agency/areas', { name: 'west' })).toMatch(
      /already an area/,
    );
    expect(
      await code(w.owner, 'PUT', '/agency/travel', {
        fromAreaId: w.west.id,
        toAreaId: w.west.id,
        minutes: 5,
      }),
    ).toBe('VALIDATION_ERROR');
    // Another agency's area can't be used anywhere.
    expect(
      await code(w.owner, 'PUT', '/agency/travel', {
        fromAreaId: w.west.id,
        toAreaId: other.east.id,
        minutes: 5,
      }),
    ).toBe('NOT_FOUND');
    expect(
      await message(w.owner, 'PATCH', `/caregivers/${w.people.Ben!.id}`, {
        name: 'Ben',
        email: `ben@${w.label}.test`,
        phone: '604-555-0110',
        status: 'active',
        skills: [],
        preferredWeeklyMinutes: null,
        areaIds: [other.west.id],
        version: 1,
      }),
    ).toMatch(/isn’t in your agency/);
    expect(
      await code(w.owner, 'POST', `/clients/${w.james.id}/locations`, {
        label: 'Cabin',
        addressLine1: '2 Elm',
        addressLine2: null,
        city: 'Vancouver',
        province: 'BC',
        postalCode: 'V6H 1C1',
        accessNotes: null,
        isPrimary: false,
        areaId: other.west.id,
      }),
    ).toBe('VALIDATION_ERROR');

    const scheduler = await h.join(w.owner, `s@${w.label}.test`, ['scheduler']);
    const list = await ok(scheduler, 'GET', '/agency/areas');
    expect(list.areas.map((area: { name: string }) => area.name)).toEqual(['East', 'West']);
    expect(list.travel).toHaveLength(1);
    expect(await code(scheduler, 'POST', '/agency/areas', { name: 'North' })).toBe('FORBIDDEN');
    expect(await ok(other.owner, 'GET', '/agency/areas')).toMatchObject({ travel: [{}] });

    const profile = (areaIds: string[], version: number) => ({
      name: 'Asha',
      email: `asha@${w.label}.test`,
      phone: '604-555-0110',
      status: 'active',
      skills: [],
      preferredWeeklyMinutes: null,
      gender: 'female',
      areaIds,
      version,
    });
    const both = await ok(
      w.owner,
      'PATCH',
      `/caregivers/${w.people.Asha!.id}`,
      profile(
        [w.west.id, w.east.id],
        (await ok(w.owner, 'GET', `/caregivers/${w.people.Asha!.id}`)).version,
      ),
    );

    // Removing an area clears its travel times.
    const { token } = await ok(w.owner, 'GET', `/agency/areas/${w.east.id}/impact`);
    await ok(w.owner, 'DELETE', `/agency/areas/${w.east.id}?confirmed=${token}`);
    expect(await ok(w.owner, 'GET', '/agency/areas')).toMatchObject({
      areas: [{ name: 'West' }],
      travel: [],
    });

    // Nothing is left in the removed area.
    const [home] = await ok(w.owner, 'GET', `/clients/${w.james.id}/locations`);
    expect(home.areaId).toBeNull();
    const asha = await ok(w.owner, 'GET', `/caregivers/${w.people.Asha!.id}`);
    expect(asha.areaIds).toEqual([w.west.id]);
    // A form opened before the removal is out of date.
    const stale = profile([w.west.id, w.east.id], both.version);
    expect(await code(w.owner, 'PATCH', `/caregivers/${asha.id}`, stale)).toBe('CONFLICT');
  });

  it('blocks a missing skill or a strict gender rule, and warns about the rest', async () => {
    const w = await setup();
    h.clock.set(new Date('2026-01-01T17:00:00Z'));
    const check = (clientId: string, locationId: string, caregiverId: string) =>
      ok(w.owner, 'POST', '/schedule/check', {
        visitId: null,
        clientId,
        locationId,
        date: '2026-01-14',
        startMinute: 600,
        endMinute: 660,
        caregiverId,
      });
    const codes = async (who: string, client = w.james) =>
      (await check(client.id, client.locationId, w.people[who]!.id)).findings.map(
        (finding: { code: string }) => finding.code,
      );
    expect(await codes('Ben')).toEqual(expect.arrayContaining(['petAllergy']));
    expect(await codes('Asha')).toEqual(expect.arrayContaining(['outsideArea']));
    expect(await codes('Asha', w.margaret)).not.toContain('outsideArea');

    await ok(w.owner, 'POST', '/skills', { name: 'Lifting' });
    await ok(
      w.owner,
      'PUT',
      `/clients/${w.margaret.id}/requirements`,
      requirements({
        priority: 'EP0',
        requiredSkills: ['Lifting'],
        genderPreference: 'female',
        genderStrict: true,
        version: 1,
      }),
    );
    const ben = await check(w.margaret.id, w.margaret.locationId, w.people.Ben!.id);
    expect(ben).toMatchObject({ outcome: 'blocked', overridable: false });
    expect(ben.findings.map((finding: { code: string }) => finding.code)).toEqual(
      expect.arrayContaining(['genderMismatch', 'skillMissing']),
    );
    // Nobody can push the assignment through with a reason.
    expect(
      await code(w.owner, 'POST', '/schedule/visits', {
        clientId: w.margaret.id,
        locationId: w.margaret.locationId,
        date: '2026-01-14',
        startMinute: 600,
        endMinute: 660,
        service: 'Personal care',
        instructions: null,
        caregiverId: w.people.Asha!.id,
        overrideReason: 'Short-staffed',
      }),
    ).toBe('ASSIGNMENT_BLOCKED');
    expect(
      await message(
        w.owner,
        'PUT',
        `/clients/${w.margaret.id}/requirements`,
        requirements({ genderStrict: true, version: 2 }),
      ),
    ).toMatch(/Choose the caregiver gender/);
  });

  it('shows tight and unknown drives on the schedule as warnings and lists missing drive times', async () => {
    const w = await setup();
    h.clock.set(new Date('2026-01-01T17:00:00Z'));
    const asha = w.people.Asha!.id;
    // West until 10:00, then East at 10:05: the drive takes 30 minutes.
    await w.visit(w.margaret, '2026-01-14', 540, 600, asha);
    const tight = await w.visit(w.james, '2026-01-14', 605, 665, asha);
    // Then North, with no drive time recorded from the East.
    const north = await ok(w.owner, 'POST', '/agency/areas', { name: 'North' });
    const cabin = await ok(w.owner, 'POST', `/clients/${w.james.id}/locations`, {
      label: 'Cabin',
      addressLine1: '9 Pine',
      addressLine2: null,
      city: 'North Vancouver',
      province: 'BC',
      postalCode: 'V7L 1A1',
      accessNotes: null,
      isPrimary: false,
      areaId: north.id,
    });
    const unknown = await w.visit(
      { id: w.james.id, locationId: cabin.id },
      '2026-01-14',
      780,
      840,
      asha,
    );

    const week = await ok(w.owner, 'GET', '/schedule/week?date=2026-01-14');
    const shown = (id: string) => week.visits.find((item: { id: string }) => item.id === id);
    const codes = (items: Array<{ code: string }>) => items.map((item) => item.code);
    // The drive on to North is unknown too.
    expect(codes(shown(tight.id).warnings)).toEqual(['travelTight', 'travelUnknown']);
    expect(shown(tight.id).problems).toEqual([]);
    expect(codes(shown(unknown.id).warnings)).toEqual(['travelUnknown']);
    // Warnings don't send a visit to Coverage.
    const queue = await ok(w.owner, 'GET', '/coverage');
    expect(queue.some((item: { visit: { id: string } }) => item.visit.id === tight.id)).toBe(false);

    const { pairs } = await ok(w.owner, 'GET', '/agency/travel/missing');
    expect(pairs).toEqual([
      expect.objectContaining({ firstAreaName: expect.any(String), uses: 1 }),
    ]);
    expect([pairs[0].firstAreaName, pairs[0].secondAreaName].sort()).toEqual(['East', 'North']);
    expect(await code(w.people.Asha!.actor as SignedIn, 'GET', '/agency/travel/missing')).toBe(
      'FORBIDDEN',
    );

    // Once the time is set the pair is no longer missing, and the warning goes.
    await ok(w.owner, 'PUT', '/agency/travel', {
      fromAreaId: w.east.id,
      toAreaId: north.id,
      minutes: 20,
    });
    expect((await ok(w.owner, 'GET', '/agency/travel/missing')).pairs).toEqual([]);
    const after = await ok(w.owner, 'GET', '/schedule/week?date=2026-01-14');
    expect(after.visits.find((item: { id: string }) => item.id === unknown.id).warnings).toEqual(
      [],
    );
  });

  it('puts EP0 first, shows areas and travel, and moves an EP1 visit only with the family’s agreement', async () => {
    const w = await setup();
    h.clock.set(new Date('2026-01-01T17:00:00Z'));
    const asha = w.people.Asha!.id;
    // Asha is in the West until 10:00; James in the East at 10:15 is a 30-minute drive away.
    await w.visit(w.margaret, '2026-01-14', 540, 600, asha);
    const jamesVisit = await w.visit(w.james, '2026-01-14', 615, 675, null);
    const margaretVisit = await w.visit(w.margaret, '2026-01-15', 600, 660, null);

    const queue = await ok(w.owner, 'GET', '/coverage');
    expect(queue.map((item: { priority: string }) => item.priority)).toEqual(['EP0', 'EP1']);
    expect(queue[0].visit.id).toBe(margaretVisit.id);

    const { suggestions } = await ok(
      w.owner,
      'GET',
      `/coverage/visits/${jamesVisit.id}/suggestions`,
    );
    const ashaRow = suggestions.find((row: { name: string }) => row.name === 'Asha');
    expect(ashaRow).toMatchObject({
      areas: ['West'],
      travelMinutes: 30,
      travelFrom: 'previousVisit',
    });
    expect(ashaRow.concerns.map((item: { code: string }) => item.code)).toEqual(
      expect.arrayContaining(['travelTight', 'longTravel']),
    );

    const move = (id: string, version: number, familyAgreement = 'Daughter agreed by phone') =>
      call(w.owner, 'POST', `/coverage/visits/${id}/move`, {
        date: '2026-01-21',
        startMinute: 615,
        endMinute: 675,
        familyAgreement,
        version,
      });
    expect((await move(margaretVisit.id, margaretVisit.version)).json().error.message).toMatch(
      /EP0 client/,
    );
    expect((await move(jamesVisit.id, jamesVisit.version, ' ')).json().error.code).toBe(
      'VALIDATION_ERROR',
    );
    const moved = (await move(jamesVisit.id, jamesVisit.version)).json().data;
    expect(moved).toMatchObject({ date: '2026-01-21', caregiverId: null });
    expect(moved.moveNote).toMatch(
      /^Moved from Wed 14 Jan, 10:15 AM–[0-9:]+ [AP]M\. Daughter agreed by phone$/,
    );

    const carer = w.people.Asha!.actor as SignedIn;
    expect(
      await code(carer, 'POST', `/coverage/visits/${jamesVisit.id}/move`, {
        date: '2026-01-22',
        startMinute: 615,
        endMinute: 675,
        familyAgreement: 'x',
        version: moved.version,
      }),
    ).toBe('FORBIDDEN');
  });

  it('pays travel between visits and bills the extra only when the client was told', async () => {
    const w = await setup();
    h.clock.set(new Date('2026-01-01T17:00:00Z'));
    const asha = w.people.Asha!;
    const first = await w.visit(w.margaret, PAST, 540, 600, asha.id);
    const second = await w.visit(w.james, PAST, 660, 720, asha.id);
    await ok(w.owner, 'POST', '/schedule/publication', { date: PAST });
    for (const visit of [first, second]) {
      h.clock.set(instant(PAST, visit.startMinute));
      await ok(asha.actor as SignedIn, 'POST', `/me/visits/${visit.id}/clock-in`);
      h.clock.set(instant(PAST, visit.endMinute));
      await ok(asha.actor as SignedIn, 'POST', `/me/visits/${visit.id}/clock-out`);
    }
    h.clock.set(new Date('2026-01-31T14:30:00Z'));

    // 120 minutes of visits and a 30-minute drive between them, all at $30 an hour.
    const query = `/timesheets/period?startsOn=${PERIOD.startsOn}&endsOn=${PERIOD.endsOn}`;
    const [row] = (await ok(w.owner, 'GET', query)).rows;
    expect(row).toMatchObject({ employeePayableMinutes: 120, travelMinutes: 30, payCents: 7500 });

    await ok(w.owner, 'POST', `/clients/${w.james.id}/agreements`, {
      basis: 'actual',
      rateCents: 6000,
      minimumMinutes: null,
      roundingMinutes: null,
      taxBasisPoints: null,
      startsOn: '2026-01-01',
      endsOn: null,
      notes: null,
    });
    const range = { clientId: w.james.id, startsOn: '2026-01-01', endsOn: '2026-01-30' };
    const untold = await ok(w.owner, 'POST', '/billing/drafts', range);
    expect(untold.draft).toMatchObject({ billableMinutes: 60, subtotalCents: 6000 });
    await ok(w.owner, 'POST', `/billing/drafts/${untold.draft.id}/void`, {
      reason: 'Travel was agreed',
      version: untold.draft.version,
    });

    // The client was told: the 15 minutes above the normal 15 are billed.
    const { visit } = await ok(w.owner, 'GET', `/verification/visits/${second.id}`);
    await ok(w.owner, 'POST', `/schedule/visits/${second.id}/extra-travel`, {
      agreed: true,
      version: visit.version,
    });
    const told = await ok(w.owner, 'POST', '/billing/drafts', range);
    expect(told.draft).toMatchObject({ billableMinutes: 75, subtotalCents: 7500 });
    const detail = await ok(w.owner, 'GET', `/billing/drafts/${told.draft.id}`);
    expect(detail.lines).toMatchObject([
      { billedMinutes: 60, travelMinutes: 15, amountCents: 7500 },
    ]);

    // Approval keeps the travel with the pay.
    await ok(w.owner, 'POST', '/timesheets/submit', PERIOD);
    const { version } = await ok(w.owner, 'GET', query);
    await ok(w.owner, 'POST', '/timesheets/approve', { ...PERIOD, version });
    expect((await ok(w.owner, 'GET', query)).rows[0]).toMatchObject({
      travelMinutes: 30,
      payCents: 7500,
    });
  }, 30_000);
});
