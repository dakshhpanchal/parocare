import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createHarness, engines, type Harness, type SignedIn } from './harness.js';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT';
type Row = Record<string, unknown> & { id: string; version: number };

// The harness clock is 2026-01-31 14:30 UTC, which is the same day in Vancouver.
const MONDAY = '2026-02-02';

describe.each(engines)('caregivers on $engine', ({ open, concurrent }) => {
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
  const refused = async (actor: SignedIn, method: Method, url: string, payload?: object) => {
    const response = await call(actor, method, url, payload);
    const { code, message } = response.json().error ?? {};
    return { status: response.statusCode, code, message };
  };
  const profile = (name: string, over: object = {}) => ({
    name,
    email: null,
    phone: '604-555-0100',
    status: 'active',
    skills: [],
    preferredWeeklyMinutes: null,
    ...over,
  });
  const add = (owner: SignedIn, name: string, over: object = {}): Promise<Row> =>
    ok(owner, 'POST', '/caregivers', profile(name, over));
  const agency = () => h.agency(`crew${(n += 1)}${concurrent ? 'p' : 'l'}`);
  const type = (owner: SignedIn, name: string, mandatory = false): Promise<Row> =>
    ok(owner, 'POST', '/credential-types', { name, mandatory });
  const audits = (entityId: string) =>
    h.context
      .current()
      .query.auditLog.findMany({ where: (row, { eq }) => eq(row.entityId, entityId) });

  beforeAll(async () => {
    h = await createHarness(open);
  }, 30_000);
  afterAll(async () => {
    await h.close();
  });

  describe('credentials', () => {
    const setup = async () => {
      const owner = await agency();
      const aid = await type(owner, 'First Aid', true);
      const asha = await add(owner, 'Asha');
      const url = `/caregivers/${asha.id}/credentials`;
      const body = {
        credentialTypeId: aid.id,
        reference: 'SECRET-1',
        issuedOn: '2024-01-01',
        expiresOn: '2026-03-01',
      };
      const saved: Row = await ok(owner, 'POST', url, body);
      return { owner, aid, asha, url, body, saved };
    };

    it('records who verified a credential and when, and clears that when it changes', async () => {
      const { owner, url, body, saved } = await setup();
      expect(saved).toMatchObject({ verified: false, verifiedBy: null, verifiedAt: null });
      const verify = `${url}/${saved.id}/verification`;
      const verified = await ok(owner, 'POST', verify, { verified: true, version: 1 });
      expect(verified).toMatchObject({
        verified: true,
        verifiedBy: 'Alex Owner',
        verifiedAt: h.clock.now().toISOString(),
        status: 'expiring',
      });
      expect((await refused(owner, 'POST', verify, { verified: true, version: 2 })).status).toBe(
        422,
      );
      expect((await refused(owner, 'POST', verify, { verified: false, version: 1 })).status).toBe(
        409,
      );
      // Saved again as it was: nothing to check again, and no history.
      const same = await ok(owner, 'PATCH', `${url}/${saved.id}`, { ...body, version: 2 });
      expect(same.verified).toBe(true);

      const renewal = { ...body, issuedOn: '2026-01-15', expiresOn: '2028-01-15' };
      const renewed = await ok(owner, 'PATCH', `${url}/${saved.id}`, { ...renewal, version: 3 });
      expect(renewed).toMatchObject({ verified: false, verifiedBy: null, verifiedAt: null });

      const history = await ok(owner, 'GET', `${url}/history`);
      expect(history.map((item: { event: string }) => item.event)).toEqual([
        'changed',
        'verified',
        'added',
      ]);
      expect(history[0]).toMatchObject({
        credentialId: saved.id,
        typeName: 'First Aid',
        changedBy: 'Alex Owner',
        changedAt: h.clock.now().toISOString(),
        before: {
          issuedOn: '2024-01-01',
          expiresOn: '2026-03-01',
          reference: 'SECRET-1',
          verifiedBy: 'Alex Owner',
        },
        after: { issuedOn: '2026-01-15', expiresOn: '2028-01-15', verifiedBy: null },
      });
      expect(history[2]).toMatchObject({ before: null, after: { expiresOn: '2026-03-01' } });

      const entries = await audits(saved.id);
      expect(JSON.stringify(entries)).not.toContain('SECRET-1');
      expect(entries.map((entry) => entry.action)).toContain('caregivers.credential.verified');
    });

    it('takes a verification back, keeping both in the history', async () => {
      const { owner, url, saved } = await setup();
      const verify = `${url}/${saved.id}/verification`;
      await ok(owner, 'POST', verify, { verified: true, version: 1 });
      expect(await ok(owner, 'POST', verify, { verified: false, version: 2 })).toMatchObject({
        verified: false,
        verifiedBy: null,
      });
      expect((await ok(owner, 'GET', `${url}/history`))[0]).toMatchObject({
        event: 'unverified',
        before: { verifiedBy: 'Alex Owner' },
        after: { verifiedBy: null },
      });
    });

    it('only ever adds to the history', async () => {
      await setup();
      for (const statement of [
        "UPDATE caregiver_credential_history SET event = 'verified'",
        'DELETE FROM caregiver_credential_history',
        'TRUNCATE caregiver_credential_history',
      ]) {
        await expect(h.exec(statement), statement).rejects.toThrow(/append-only/);
      }
    });

    it('keeps the history inside the agency and behind credential permissions', async () => {
      const { owner, url, saved } = await setup();
      const stranger = await agency();
      expect((await refused(stranger, 'GET', `${url}/history`)).status).toBe(404);
      const verification = { verified: true, version: 1 };
      expect(
        (await refused(stranger, 'POST', `${url}/${saved.id}/verification`, verification)).status,
      ).toBe(404);
      const other = await add(owner, 'Ben');
      expect(
        (
          await refused(
            owner,
            'POST',
            `/caregivers/${other.id}/credentials/${saved.id}/verification`,
            verification,
          )
        ).status,
      ).toBe(404);
      const person = await h.join(owner, `carer${n}@crew.test`, ['caregiver']);
      expect((await refused(person, 'GET', `${url}/history`)).status).toBe(403);
      expect(
        (await refused(person, 'POST', `${url}/${saved.id}/verification`, verification)).status,
      ).toBe(403);
      expect((await ok(owner, 'GET', url))[0].verified).toBe(false);
    });

    it('leaves eligibility alone: verified or not makes no difference', async () => {
      const { owner, asha, url, saved } = await setup();
      const facts = async () =>
        h.operations.caregivers.lookup.facts(owner.tenantId, [String(asha.id)]);
      const before = await facts();
      await ok(owner, 'POST', `${url}/${saved.id}/verification`, { verified: true, version: 1 });
      expect(await facts()).toEqual(before);
    });

    it.runIf(concurrent)('verifies once when two people do it together', async () => {
      const { owner, url, saved } = await setup();
      const verify = () =>
        call(owner, 'POST', `${url}/${saved.id}/verification`, { verified: true, version: 1 });
      const results = await Promise.all([verify(), verify()]);
      expect(results.map((response) => response.statusCode).sort()).toEqual([200, 409]);
      expect(
        (await ok(owner, 'GET', `${url}/history`)).filter(
          (item: { event: string }) => item.event === 'verified',
        ),
      ).toHaveLength(1);
    });
  });

  describe('the list', () => {
    /** Eleven people whose names sort by number, with every kind of credential and engagement. */
    const crowd = async () => {
      const owner = await agency();
      const aid = await type(owner, 'First Aid', true);
      const cpr = await type(owner, 'CPR');
      const ids: string[] = [];
      for (let index = 0; index < 11; index += 1) {
        const status = index === 10 ? 'inactive' : 'active';
        const person = await add(owner, `Person ${String(index).padStart(2, '0')}`, { status });
        ids.push(person.id);
        const credential = (credentialTypeId: string, issuedOn: string | null, expiresOn: string) =>
          ok(owner, 'POST', `/caregivers/${person.id}/credentials`, {
            credentialTypeId,
            reference: null,
            issuedOn,
            expiresOn,
          });
        if (index % 2 === 0) {
          // Not valid until March; the old one has run out.
          await credential(aid.id, '2026-03-01', '2028-03-01');
          await credential(aid.id, '2020-01-01', '2025-01-01');
        } else if (index < 9) {
          await credential(aid.id, null, index === 7 ? '2026-02-10' : '2027-01-01');
        }
        if (index === 3) await credential(cpr.id, null, '2025-06-01');
        await ok(owner, 'POST', `/caregivers/${person.id}/engagements`, {
          type: index < 6 ? 'contractor' : 'employee',
          startsOn: '2025-01-01',
          endsOn: index === 5 ? '2025-12-31' : null,
        });
      }
      return { owner, ids };
    };

    it('filters by engagement and credentials across pages, with search and status', async () => {
      const { owner, ids } = await crowd();
      const list = async (query: string, direction = 'asc') => {
        const found: number[] = [];
        let total = 0;
        for (let page = 1; page === 1 || found.length < total; page += 1) {
          const body = (
            await call(
              owner,
              'GET',
              `/caregivers?pageSize=2&page=${page}&direction=${direction}&${query}`,
            )
          ).json();
          total = body.pagination.totalItems;
          expect(body.data.length).toBe(Math.min(2, total - found.length));
          found.push(...body.data.map((item: Row) => ids.indexOf(item.id)));
        }
        return found;
      };
      // The engagement that has ended does not count.
      expect(await list('engagement=contractor')).toEqual([0, 1, 2, 3, 4]);
      expect(await list('engagement=employee')).toEqual([6, 7, 8, 9, 10]);
      expect(await list('credentials=notYetValid')).toEqual([0, 2, 4, 6, 8, 10]);
      expect(await list('credentials=notYetValid&status=active')).toEqual([0, 2, 4, 6, 8]);
      expect(await list('credentials=notYetValid&engagement=contractor')).toEqual([0, 2, 4]);
      expect(await list('credentials=notYetValid&engagement=contractor&q=02')).toEqual([2]);
      expect(await list('credentials=expired')).toEqual([3]);
      expect(await list('credentials=expiring')).toEqual([7]);
      expect(await list('credentials=missing')).toEqual([9]);
      expect(await list('credentials=missing&engagement=contractor')).toEqual([]);
      expect(await list('credentials=notYetValid&status=active', 'desc')).toEqual([8, 6, 4, 2, 0]);
      expect((await refused(owner, 'GET', '/caregivers?credentials=odd')).status).toBe(422);
    });

    it('agrees with the profile and the report about a credential that is not valid yet', async () => {
      const owner = await agency();
      const aid = await type(owner, 'First Aid', true);
      const asha = await add(owner, 'Asha');
      await ok(owner, 'POST', `/caregivers/${asha.id}/credentials`, {
        credentialTypeId: aid.id,
        reference: null,
        issuedOn: '2026-03-01',
        expiresOn: null,
      });
      const [listed] = await ok(owner, 'GET', '/caregivers');
      expect(listed.credentials).toEqual({
        expired: 0,
        expiring: 0,
        notYetValid: 1,
        missingMandatory: 0,
      });
      const [held] = await ok(owner, 'GET', `/caregivers/${asha.id}/credentials`);
      expect(held.status).toBe('notYetValid');
      const today = '2026-01-31';
      const report = await call(
        owner,
        'GET',
        `/reporting/reports/credential-status?from=${today}&to=${today}`,
      );
      expect(report.json().data).toMatchObject([{ status: 'notYetValid' }]);
    });

    it('refuses a filter to someone who may not read what it tells', async () => {
      const owner = await agency();
      await add(owner, 'Asha');
      const viewer = await h.join(owner, `viewer${n}@crew.test`, ['caregiver']);
      const account = `/identity/accounts/${viewer.id}`;
      await ok(owner, 'PUT', `${account}/grants`, {
        roles: ['caregiver'],
        extraPermissions: ['caregivers.profiles.read'],
        version: (await ok(owner, 'GET', account)).version,
      });
      const listed = await call(viewer, 'GET', '/caregivers');
      expect(listed.statusCode).toBe(200);
      expect(listed.json().data[0]).toMatchObject({ credentials: null, engagement: null });
      for (const filter of ['credentials=expired', 'engagement=employee']) {
        expect((await refused(viewer, 'GET', `/caregivers?${filter}`)).status, filter).toBe(403);
      }
    });
  });

  describe('contact details', () => {
    it('needs a phone number on new and edited caregivers', async () => {
      const owner = await agency();
      for (const phone of [null, 'n/a']) {
        expect(
          await refused(owner, 'POST', '/caregivers', profile('Asha', { phone })),
        ).toMatchObject({ status: 422, message: expect.stringContaining('phone number') });
      }
      const asha = await add(owner, 'Asha');
      // As one saved before a phone number was needed.
      await h.exec(`UPDATE caregivers SET phone = NULL WHERE id = '${asha.id}'`);
      const url = `/caregivers/${asha.id}`;
      expect((await ok(owner, 'GET', url)).phone).toBeNull();
      expect(
        await refused(owner, 'PATCH', url, { ...profile('Asha', { phone: null }), version: 1 }),
      ).toMatchObject({ status: 422, message: expect.stringContaining('phone number') });
      expect((await ok(owner, 'PATCH', url, { ...profile('Asha'), version: 1 })).phone).toBe(
        '604-555-0100',
      );
    });

    it('makes someone inactive without the contact details their record lacks', async () => {
      const owner = await agency();
      const asha = await add(owner, 'Asha');
      const account = await h.join(owner, `left${n}@crew.test`, ['caregiver']);
      // As a linked caregiver saved before these were needed.
      await h.exec(
        `UPDATE caregivers SET phone = NULL, user_id = '${account.id}' WHERE id = '${asha.id}'`,
      );
      const url = `/caregivers/${asha.id}`;
      const bare = profile('Asha', { phone: null });
      const leaves = { ...bare, status: 'inactive', version: 1 };
      for (const status of ['active', 'onboarding', 'on_leave']) {
        expect(
          await refused(owner, 'PATCH', url, { ...bare, status, version: 1 }),
          status,
        ).toMatchObject({ status: 422, message: expect.stringContaining('phone number') });
      }
      const stranger = await agency();
      expect((await refused(account, 'PATCH', url, leaves)).status).toBe(403);
      expect((await refused(stranger, 'PATCH', url, leaves)).status).toBe(404);

      expect(await ok(owner, 'PATCH', url, leaves)).toMatchObject({
        status: 'inactive',
        phone: null,
        email: null,
        userId: account.id,
      });
      const updates = (await audits(asha.id)).filter(({ action }) => action.endsWith('.updated'));
      expect(updates).toMatchObject([{ actorId: owner.id, details: { changed: ['status'] } }]);
      // Coming back, or any other edit, needs them again.
      for (const over of [{ status: 'active' }, { status: 'inactive', name: 'Asha P' }]) {
        expect((await refused(owner, 'PATCH', url, { ...bare, ...over, version: 2 })).status).toBe(
          422,
        );
      }
    });

    it('does not let someone made inactive lose the contact details they had', async () => {
      const owner = await agency();
      const asha = await add(owner, 'Asha');
      const url = `/caregivers/${asha.id}`;
      const blank = profile('Asha', { phone: null, status: 'inactive' });
      expect((await refused(owner, 'PATCH', url, { ...blank, version: 1 })).status).toBe(422);
      expect(
        (await refused(owner, 'POST', '/caregivers', blank)).status,
        'a new record is never exempt',
      ).toBe(422);
    });

    it('needs an email once the caregiver signs in', async () => {
      const owner = await agency();
      const asha = await add(owner, 'Asha');
      const url = `/caregivers/${asha.id}`;
      const account = await h.join(owner, `asha${n}@crew.test`, ['caregiver']);
      const link = (version: number) => ({ userId: account.id, version });
      expect(await refused(owner, 'PUT', `${url}/account`, link(1))).toMatchObject({
        status: 422,
        message: expect.stringContaining('email address'),
      });
      const withEmail = profile('Asha', { email: `asha${n}@crew.test` });
      await ok(owner, 'PATCH', url, { ...withEmail, version: 1 });
      await ok(owner, 'PUT', `${url}/account`, link(2));
      expect(await refused(owner, 'PATCH', url, { ...profile('Asha'), version: 3 })).toMatchObject({
        status: 422,
        message: expect.stringContaining('sign-in account'),
      });
      await ok(owner, 'PUT', `${url}/account`, { userId: null, version: 3 });
      await ok(owner, 'PATCH', url, { ...profile('Asha'), version: 4 });
    });
  });

  it('refuses skills outside the list, also those of another agency', async () => {
    const owner = await agency();
    const other = await agency();
    await ok(other, 'POST', '/skills', { name: 'Lifting' });
    const lifting = profile('Asha', { skills: ['Lifting'] });
    expect(await refused(owner, 'POST', '/caregivers', lifting)).toMatchObject({ status: 422 });
    await ok(owner, 'POST', '/skills', { name: 'Lifting' });
    const spelled = profile('Asha', { skills: [' lifting', 'LIFTING'] });
    expect((await ok(owner, 'POST', '/caregivers', spelled)).skills).toEqual(['Lifting']);
  });

  it('names the day of an availability row that cannot be saved', async () => {
    const owner = await agency();
    const asha = await add(owner, 'Asha');
    const url = `/caregivers/${asha.id}/availability`;
    const allDay = { weekday: 1, startMinute: 0, endMinute: 1440 };
    const wrong = { weekly: [allDay, { weekday: 5, startMinute: 1320, endMinute: 360 }] };
    expect(
      await refused(owner, 'PUT', url, { ...wrong, exceptions: [], version: 0 }),
    ).toMatchObject({
      status: 422,
      message: expect.stringMatching(
        /row 2 \(Friday\): it ends at 06:00, before it starts at 22:00/,
      ),
    });
    expect(
      await ok(owner, 'PUT', url, { weekly: [allDay], exceptions: [], version: 0 }),
    ).toMatchObject({ weekly: [allDay] });
  });

  describe('time off', () => {
    const setup = async () => {
      const owner = await agency();
      const client: Row = await ok(owner, 'POST', '/clients', {
        name: 'Margaret Chen',
        preferredName: null,
        dateOfBirth: null,
        serviceNotes: null,
        status: 'inquiry',
      });
      const place: Row = await ok(owner, 'POST', `/clients/${client.id}/locations`, {
        label: 'Home',
        addressLine1: '1412 Oak Street',
        addressLine2: null,
        city: 'Vancouver',
        province: 'BC',
        postalCode: 'V6H 1C1',
        accessNotes: null,
        isPrimary: true,
      });
      await ok(owner, 'POST', `/clients/${client.id}/contacts`, {
        name: 'David Chen',
        relationship: null,
        phone: '604-555-0101',
        email: null,
        isPrimary: true,
        canAuthorize: true,
        authorityNote: null,
      });
      await ok(owner, 'POST', `/clients/${client.id}/status`, {
        status: 'active',
        reason: 'Agreement signed',
        version: 1,
      });
      const asha = await add(owner, 'Asha');
      await ok(owner, 'POST', `/caregivers/${asha.id}/engagements`, {
        type: 'employee',
        startsOn: '2026-01-01',
        endsOn: null,
      });
      const off: Row = await ok(owner, 'POST', `/caregivers/${asha.id}/time-off`, {
        startsOn: MONDAY,
        endsOn: MONDAY,
        reason: 'PRIVATE',
      });
      const visit = (startMinute: number) => ({
        clientId: client.id,
        locationId: place.id,
        date: MONDAY,
        startMinute,
        endMinute: startMinute + 60,
        service: 'Care',
        instructions: null,
        caregiverId: asha.id,
        overrideReason: null,
      });
      return { owner, asha, off, visit, url: `/time-off/${off.id}` };
    };

    it('approves only the visits that were shown, and says who decided', async () => {
      const { owner, off, visit, url } = await setup();
      const empty = await ok(owner, 'GET', `${url}/impact`);
      expect(empty.visits).toEqual([]);
      const decide = (confirmed?: string) =>
        refused(owner, 'POST', `${url}/decision`, {
          decision: 'approved',
          version: 1,
          ...(confirmed ? { confirmed } : {}),
        });
      expect(await decide()).toMatchObject({ status: 422 });

      const added: Row = await ok(owner, 'POST', '/schedule/visits', visit(540));
      expect(await decide(empty.token)).toMatchObject({
        status: 409,
        code: 'TIME_OFF_IMPACT_CHANGED',
      });
      expect(await ok(owner, 'GET', '/time-off?status=pending')).toHaveLength(1);

      const shown = await ok(owner, 'GET', `${url}/impact`);
      expect(shown.visits).toMatchObject([{ visitId: added.id, startMinute: 540 }]);
      const approved = await ok(owner, 'POST', `${url}/decision`, {
        decision: 'approved',
        confirmed: shown.token,
        version: 1,
      });
      expect(approved).toMatchObject({
        status: 'approved',
        decidedBy: 'Alex Owner',
        decidedAt: h.clock.now().toISOString(),
      });
      expect(await ok(owner, 'GET', '/time-off?status=approved')).toMatchObject([
        { decidedBy: 'Alex Owner' },
      ]);
      // Still assigned and flagged, as before.
      expect(await ok(owner, 'GET', `/schedule/visits/${added.id}`)).toMatchObject({
        caregiverId: approved.caregiverId,
        problems: [{ code: 'timeOff' }],
      });
      expect(JSON.stringify(await audits(off.id))).not.toContain('PRIVATE');
    });

    it('declines without a confirmation, and says who decided', async () => {
      const { owner, url } = await setup();
      expect(
        await ok(owner, 'POST', `${url}/decision`, {
          decision: 'declined',
          reason: 'Short staffed',
          version: 1,
        }),
      ).toMatchObject({ status: 'declined', decidedBy: 'Alex Owner' });
    });

    it.runIf(concurrent)('never approves past a visit assigned at the same moment', async () => {
      const { owner, visit, url } = await setup();
      const { token } = await ok(owner, 'GET', `${url}/impact`);
      const [decision, assigned] = await Promise.all([
        call(owner, 'POST', `${url}/decision`, {
          decision: 'approved',
          confirmed: token,
          version: 1,
        }),
        call(owner, 'POST', '/schedule/visits', visit(540)),
      ]);
      // One of them comes first, and the other is refused.
      expect([decision.statusCode, assigned.statusCode].map((code) => code < 300).sort()).toEqual([
        false,
        true,
      ]);
    });
  });
});
