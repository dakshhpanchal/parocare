import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createHarness, engines, PASSWORD, type Harness, type SignedIn } from './harness.js';

const CLIENTS =
  'Name,Date of birth,Status,Contact name,Contact phone,Address line1,City,Postal code,Service frequency\n' +
  'Margaret Chen,1942-03-12,active,David Chen,604-555-0100,1412 Oak St,Vancouver,V6H 1C1,Weekdays\n' +
  'Bad Date,1942-02-30,,,,,,,\n' +
  'Margaret Chen,1942-03-12,,,,,,,\n';

const CAREGIVERS =
  'name,email,phone,status,skills,service_areas,preferred_weekly_hours,engagement_type,engagement_start\n' +
  'Asha Patel,asha@example.com,604-555-0110,active,lifting,Vancouver;Burnaby,30,employee,2026-01-01\n' +
  'Sam Lee,sam@example.com,604-555-0111,,,,,,\n';

describe.each(engines)('import and export on $engine', ({ open, concurrent }) => {
  let h: Harness;
  let owner: SignedIn;
  let other: SignedIn;
  let caregiver: SignedIn;

  const post = (actor: SignedIn, url: string, payload: object) =>
    h.app.inject({ method: 'POST', url, headers: actor.headers, payload });
  const get = (actor: SignedIn, url: string) =>
    h.app.inject({ method: 'GET', url, headers: actor.headers });

  beforeAll(async () => {
    h = await createHarness(open);
    owner = await h.agency('portable');
    other = await h.agency('elsewhere');
    caregiver = await h.join(owner, 'carer@portable.test', ['caregiver']);
  });

  afterAll(async () => {
    await h.close();
  });

  it('previews a client file without saving anything', async () => {
    const response = await post(owner, '/api/v1/imports/clients', { csv: CLIENTS });
    expect(response.statusCode).toBe(200);
    const report = response.json().data;
    expect(report).toMatchObject({ ready: 1, duplicates: 1, errors: 1, created: 0 });
    expect(report.rows[1]).toMatchObject({ line: 3, status: 'error', label: 'Bad Date' });
    expect(report.rows[2].problems).toEqual(['Repeats line 2 of this file']);
    expect((await get(owner, '/api/v1/clients')).json().pagination.totalItems).toBe(0);
  });

  it('imports ready rows with their contact, location and requirements', async () => {
    const response = await post(owner, '/api/v1/imports/clients', { csv: CLIENTS, commit: true });
    expect(response.json().data.created).toBe(1);
    const [client] = (await get(owner, '/api/v1/clients')).json().data;
    expect(client).toMatchObject({ name: 'Margaret Chen', status: 'active', locationCount: 1 });
    const needs = (await get(owner, `/api/v1/clients/${client.id}/requirements`)).json().data;
    expect(needs.serviceFrequency).toBe('Weekdays');
    const again = await post(owner, '/api/v1/imports/clients', { csv: CLIENTS });
    expect(again.json().data.rows[0].problems).toEqual(['Matches a record already in Parocare']);
  });

  it('refuses a skill outside the agency’s own list', async () => {
    await post(other, '/api/v1/skills', { name: 'Lifting' });
    const response = await post(owner, '/api/v1/imports/caregivers', {
      csv: CAREGIVERS,
      commit: true,
    });
    // Another agency's list does not count. The rows without a problem are still imported.
    expect(response.json().data).toMatchObject({ created: 1, errors: 1 });
    expect(response.json().data.rows[0].problems).toEqual(['not in your skill list: lifting']);
    expect((await post(owner, '/api/v1/skills', { name: 'Lifting' })).statusCode).toBe(201);
  });

  it('imports caregivers with an engagement, and keeps agencies apart', async () => {
    const response = await post(owner, '/api/v1/imports/caregivers', {
      csv: CAREGIVERS,
      commit: true,
    });
    expect(response.json().data).toMatchObject({ created: 1, duplicates: 1 });
    const people = (await get(owner, '/api/v1/caregivers?direction=asc')).json().data;
    expect(people.map((person: { name: string }) => person.name)).toEqual([
      'Asha Patel',
      'Sam Lee',
    ]);
    expect(people[0]).toMatchObject({
      status: 'active',
      serviceAreas: ['Vancouver', 'Burnaby'],
      engagement: 'employee',
    });
    expect(people[1].status).toBe('onboarding');
    // The same file is new to another agency.
    const elsewhere = await post(other, '/api/v1/imports/caregivers', { csv: CAREGIVERS });
    expect(elsewhere.json().data.ready).toBe(2);
  });

  it.runIf(concurrent)(
    'creates each row once when the same file is sent twice at once',
    async () => {
      const csv = 'name,date_of_birth\nTwice Sent,1950-01-01\n';
      const both = await Promise.all(
        [1, 2].map(() => post(owner, '/api/v1/imports/clients', { csv, commit: true })),
      );
      expect(both.map((response) => response.json().data.created).sort()).toEqual([0, 1]);
    },
  );

  it('refuses a file it cannot read as a whole', async () => {
    const response = await post(owner, '/api/v1/imports/clients', {
      csv: 'who,what\nA,B\n',
      commit: true,
    });
    expect(response.json().data).toMatchObject({
      problems: ['Unknown columns: who, what', 'Missing columns: name'],
      created: 0,
    });
  });

  it('exports records as CSV, only the agency’s own', async () => {
    const clients = await get(owner, '/api/v1/exports/clients');
    expect(clients.statusCode).toBe(200);
    expect(clients.headers['content-type']).toContain('text/csv');
    expect(clients.body).toContain('Margaret Chen,,1942-03-12,active,,David Chen');
    const people = await get(owner, '/api/v1/exports/caregivers');
    expect(people.body).toContain(
      'Asha Patel,asha@example.com,604-555-0110,active,Lifting,Vancouver; Burnaby,30',
    );
    expect((await get(other, '/api/v1/exports/clients')).body).not.toContain('Margaret');
    const visits = await get(owner, '/api/v1/exports/visits?from=2026-01-01&to=2026-01-31');
    expect(visits.body.split('\r\n')[0]).toContain('date,start,end');
    const tooLong = await get(owner, '/api/v1/exports/visits?from=2025-01-01&to=2026-06-01');
    expect(tooLong.statusCode).toBe(422);
  });

  it('keeps import and export from a caregiver', async () => {
    expect((await post(caregiver, '/api/v1/imports/clients', { csv: CLIENTS })).statusCode).toBe(
      403,
    );
    expect((await get(caregiver, '/api/v1/exports/clients')).statusCode).toBe(403);
  });
});

describe.each(engines)('demo requests on $engine', ({ open }) => {
  let h: Harness;
  let operator: { authorization: string };

  beforeAll(async () => {
    h = await createHarness(open);
    await h.identity.provisioning.createOperator({
      email: 'ops@parocare.test',
      name: 'Ops',
      password: PASSWORD,
    });
    const login = await h.operatorLogin('ops@parocare.test');
    operator = { authorization: `Bearer ${login.json().data.accessToken as string}` };
  });

  afterAll(async () => {
    await h.close();
  });

  const request = {
    name: 'Priya Singh',
    email: 'Priya@CareAgency.ca',
    organization: 'Care Agency',
    caregiverCount: '10-30',
    message: 'We schedule 25 caregivers in spreadsheets.',
  };

  it('takes a request without signing in and lists it for operators', async () => {
    const sent = await h.post('/api/public/v1/demo-requests', request);
    expect(sent.statusCode).toBe(201);
    // A form-filling robot is told the same, and nothing is kept.
    const robot = await h.post('/api/public/v1/demo-requests', { ...request, website: 'x.com' });
    expect(robot.statusCode).toBe(201);
    const list = await h.app.inject({
      method: 'GET',
      url: '/api/platform/v1/demo-requests',
      headers: operator,
    });
    const items = list.json().data;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ email: 'priya@careagency.ca', status: 'new', phone: null });

    const update = (version: number) =>
      h.app.inject({
        method: 'POST',
        url: `/api/platform/v1/demo-requests/${items[0].id}/status`,
        headers: operator,
        payload: { status: 'contacted', expectedVersion: version },
      });
    const done = await update(1);
    expect(done.json().data).toMatchObject({ status: 'contacted', version: 2 });
    expect((await update(1)).statusCode).toBe(409);
  });

  it('rejects incomplete requests and keeps the list from agency users', async () => {
    const missing = await h.post('/api/public/v1/demo-requests', { name: 'A' });
    expect(missing.statusCode).toBe(422);
    const owner = await h.agency('curious');
    const list = await h.app.inject({
      method: 'GET',
      url: '/api/platform/v1/demo-requests',
      headers: owner.headers,
    });
    expect(list.statusCode).toBe(401);
  });
});
