import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createHarness, engines, type Harness, type SignedIn } from './harness.js';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
type Skill = { id: string; name: string; version: number; caregivers: number; clients: number };

const NEEDS = {
  serviceType: null,
  careNotes: null,
  requiredCredentialTypeIds: [],
  excludedCaregiverIds: [],
};

describe.each(engines)('skills on $engine', ({ open, concurrent }) => {
  let h: Harness;
  let owner: SignedIn;
  let scheduler: SignedIn;
  let caregiver: SignedIn;
  let other: SignedIn;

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
  const list = async (actor = owner): Promise<Skill[]> => ok(actor, 'GET', '/skills');
  const add = (name: string, actor = owner): Promise<Skill> =>
    ok(actor, 'POST', '/skills', { name });
  let people = 0;
  const person = (skills: string[], actor = owner) => {
    people += 1;
    return ok(actor, 'POST', '/caregivers', {
      name: `Person ${people}`,
      email: null,
      phone: `604-555-0${100 + people}`,
      status: 'active',
      skills,
      preferredWeeklyMinutes: null,
    });
  };
  const client = async (skills: string[], actor = owner) => {
    people += 1;
    const added = await ok(actor, 'POST', '/clients', {
      name: `Client ${people}`,
      preferredName: null,
      dateOfBirth: null,
      serviceNotes: null,
      status: 'inquiry',
    });
    await need(added.id, skills, 0, actor);
    return added;
  };
  const need = (id: string, skills: string[], version: number, actor = owner) =>
    ok(actor, 'PUT', `/clients/${id}/requirements`, { ...NEEDS, requiredSkills: skills, version });
  const skillsOf = async (id: string) => (await ok(owner, 'GET', `/caregivers/${id}`)).skills;
  const needsOf = async (id: string) =>
    (await ok(owner, 'GET', `/clients/${id}/requirements`)).requiredSkills;

  beforeAll(async () => {
    h = await createHarness(open);
    owner = await h.agency('skilled');
    other = await h.agency('elsewhere');
    scheduler = await h.join(owner, 'sched@skilled.test', ['scheduler']);
    caregiver = await h.join(owner, 'carer@skilled.test', ['caregiver']);
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  it('adds a skill once, whatever the capitals and spacing', async () => {
    expect((await add('  Wound   care ')).name).toBe('Wound care');
    const again = await call(owner, 'POST', '/skills', { name: 'WOUND CARE' });
    expect(again.statusCode).toBe(422);
    expect(again.json().error.message).toBe('“Wound care” is already in the list.');
    // A different agency has its own list.
    expect(await list(other)).toEqual([]);
    expect((await add('Wound care', other)).name).toBe('Wound care');
  });

  it('refuses a skill outside the agency’s list, and one of another agency', async () => {
    await add('Only elsewhere', other);
    for (const name of ['Wond care', 'Only elsewhere']) {
      await expect(person([name])).rejects.toThrow(/isn’t in your agency’s skill list/);
      await expect(client([name])).rejects.toThrow(/isn’t in your agency’s skill list/);
    }
    const saved = await person(['wound  CARE', 'Wound care']);
    expect(saved.skills).toEqual(['Wound care']);
  });

  it('keeps a skill the record already had, but does not spread it', async () => {
    const amy = await person([]);
    // As the version before the list would have saved it.
    await h.exec(`UPDATE caregivers SET skills = '{"Old label"}' WHERE id = '${amy.id}'`);
    const body = {
      name: amy.name,
      email: null,
      phone: amy.phone,
      status: 'active',
      preferredWeeklyMinutes: null,
      skills: ['Old label', 'Wound care'],
    };
    const kept = await ok(owner, 'PATCH', `/caregivers/${amy.id}`, { ...body, version: 1 });
    expect(kept.skills).toEqual(['Old label', 'Wound care']);
    await expect(person(['Old label'])).rejects.toThrow(/skill list/);
  });

  it('lets schedulers add skills, but only an owner or admin change what others rely on', async () => {
    const skill = await add('Scheduler skill', scheduler);
    const into = (await list()).find((item) => item.name === 'Wound care') as Skill;
    for (const [method, url, payload] of [
      ['PATCH', `/skills/${skill.id}`, { name: 'X', version: 1 }],
      ['DELETE', `/skills/${skill.id}`, undefined],
      ['GET', `/skills/${skill.id}/merge-impact?into=${into.id}`, undefined],
      ['POST', `/skills/${skill.id}/merge`, { intoId: into.id, confirmed: 'x' }],
    ] as const) {
      expect((await call(scheduler, method, url, payload)).statusCode, url).toBe(403);
      expect((await call(other, method, url, payload)).statusCode, url).toBe(404);
    }
    expect((await call(caregiver, 'GET', '/skills')).statusCode).toBe(403);
    expect((await call(caregiver, 'POST', '/skills', { name: 'Mine' })).statusCode).toBe(403);
  });

  it('renames a skill everywhere it is used, and records the change', async () => {
    const skill = await add('Hoist');
    const amy = await person(['Wound care', 'Hoist']);
    const ruth = await client(['Hoist']);
    await ok(owner, 'PATCH', `/skills/${skill.id}`, { name: 'Lifting', version: 1 });
    expect(await skillsOf(amy.id)).toEqual(['Wound care', 'Lifting']);
    expect(await needsOf(ruth.id)).toEqual(['Lifting']);
    expect(
      await h.count(
        `audit_log WHERE action = 'agency.skill.updated' AND entity_id = '${skill.id}'
           AND details->>'before' = 'Hoist' AND details->>'after' = 'Lifting'`,
      ),
    ).toBe(1);
    const stale = await call(owner, 'PATCH', `/skills/${skill.id}`, { name: 'Y', version: 1 });
    expect(stale.statusCode).toBe(409);
    const taken = await call(owner, 'PATCH', `/skills/${skill.id}`, {
      name: 'wound care',
      version: 2,
    });
    expect(taken.json().error.message).toContain('Merge the two instead');
  });

  it('merges only what was reviewed, and loses nothing', async () => {
    const from = await add('Dementia');
    const into = await add('Dementia care');
    const amy = await person(['Dementia']);
    const ben = await person(['Dementia care', 'Dementia']);
    const ruth = await client(['Dementia']);
    const review = () =>
      ok(owner, 'GET', `/skills/${from.id}/merge-impact?into=${into.id}`) as Promise<{
        token: string;
      }>;
    const first = await review();
    expect(first).toMatchObject({
      from: 'Dementia',
      into: 'Dementia care',
      caregivers: [amy.name, ben.name].sort(),
      clients: [ruth.name],
    });
    const merge = (confirmed: string) =>
      call(owner, 'POST', `/skills/${from.id}/merge`, { intoId: into.id, confirmed });

    // Someone new has the skill: what was reviewed no longer holds, and nothing changes.
    const late = await person(['Dementia']);
    expect((await merge(first.token)).json().error.code).toBe('SKILL_IMPACT_CHANGED');
    expect(await skillsOf(amy.id)).toEqual(['Dementia']);

    expect((await merge((await review()).token)).statusCode).toBe(200);
    for (const { id } of [amy, ben, late]) {
      expect(await skillsOf(id)).toEqual(['Dementia care']);
    }
    expect(await needsOf(ruth.id)).toEqual(['Dementia care']);
    expect((await list()).map((skill) => skill.name)).not.toContain('Dementia');
    await expect(person(['Dementia'])).rejects.toThrow(/skill list/);
    const same = await call(owner, 'GET', `/skills/${into.id}/merge-impact?into=${into.id}`);
    expect(same.statusCode).toBe(422);
  });

  it('removes only a skill nobody uses', async () => {
    const skill = await add('Cooking');
    const amy = await person(['Cooking']);
    const refused = await call(owner, 'DELETE', `/skills/${skill.id}`);
    expect(refused.json().error).toMatchObject({ code: 'SKILL_IN_USE' });
    expect(refused.json().error.message).toContain('1 caregiver and 0 clients');
    await ok(owner, 'PATCH', `/caregivers/${amy.id}`, {
      name: amy.name,
      email: null,
      phone: amy.phone,
      status: 'active',
      preferredWeeklyMinutes: null,
      skills: [],
      version: 1,
    });
    expect((await call(owner, 'DELETE', `/skills/${skill.id}`)).statusCode).toBe(200);
  });

  it.runIf(concurrent)(
    'never leaves a merged skill on a record saved meanwhile',
    async () => {
      for (let round = 0; round < 8; round += 1) {
        const from = await add(`Old ${round}`);
        const into = await add(`New ${round}`);
        const ruth = await client([]);
        const { token } = await ok(owner, 'GET', `/skills/${from.id}/merge-impact?into=${into.id}`);
        const [merged] = await Promise.all([
          call(owner, 'POST', `/skills/${from.id}/merge`, { intoId: into.id, confirmed: token }),
          call(owner, 'POST', '/caregivers', {
            name: `Racing ${round}`,
            email: null,
            phone: '604-555-0999',
            status: 'active',
            skills: [from.name],
            preferredWeeklyMinutes: null,
          }),
          call(owner, 'PUT', `/clients/${ruth.id}/requirements`, {
            ...NEEDS,
            requiredSkills: [from.name],
            version: 1,
          }),
        ]);
        const left =
          (await h.count(`caregivers WHERE '${from.name}' = ANY (skills)`)) +
          (await h.count(`client_requirements WHERE '${from.name}' = ANY (required_skills)`));
        if (merged.statusCode === 200) {
          expect(left).toBe(0);
        } else {
          // The other two came first, so the review was out of date.
          expect(merged.json().error.code).toBe('SKILL_IMPACT_CHANGED');
        }
      }
    },
    60_000,
  );
});
