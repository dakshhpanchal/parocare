import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createHarness, engines, type Harness, type SignedIn } from './harness.js';

const contract = JSON.parse(readFileSync(new URL('../openapi.json', import.meta.url), 'utf8')) as {
  paths: Record<string, Record<string, unknown>>;
};
const reads = Object.entries(contract.paths)
  .filter(([, methods]) => 'get' in methods)
  .map(([path]) => path.replace(/\{[^}]+\}/g, '00000000-0000-4000-8000-000000000000'));

describe.each(engines)('responses are never stored on $engine', ({ open }) => {
  let h: Harness;
  let owner: SignedIn;
  beforeAll(async () => {
    h = await createHarness(open);
    owner = await h.agency('cache');
  });
  afterAll(() => h.close());

  const get = (url: string, headers = owner.headers) =>
    h.app.inject({ method: 'GET', url, headers });

  it('on the client list, with a client in it, and on the client itself', async () => {
    const created = await h.post(
      '/api/v1/clients',
      {
        name: 'Jordan Private',
        preferredName: null,
        dateOfBirth: null,
        serviceNotes: null,
        status: 'inquiry',
      },
      {
        headers: { ...owner.headers, 'idempotency-key': 'cache-client-1' },
      },
    );
    expect(created.statusCode).toBe(201);
    expect(created.headers['cache-control']).toBe('no-store');
    const { id } = created.json().data as { id: string };
    for (const url of ['/api/v1/clients', `/api/v1/clients/${id}`]) {
      const response = await get(url);
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain('Jordan Private');
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });

  it('on every read in the contract, whatever it answers', async () => {
    expect(reads.length).toBeGreaterThan(40);
    const stored: string[] = [];
    const succeeded: string[] = [];
    for (const url of reads) {
      const response = await get(url);
      if (response.headers['cache-control'] !== 'no-store') stored.push(url);
      if (response.statusCode === 200) succeeded.push(url);
    }
    expect(stored).toEqual([]);
    expect(succeeded.length).toBeGreaterThan(15);
    expect(succeeded.some((url) => url.includes('/exports/'))).toBe(true);
  });

  it('on refusals, unknown routes and sign-in', async () => {
    const answers = [
      [401, await get('/api/v1/clients', {} as typeof owner.headers)],
      [422, await get('/api/v1/clients?page=none')],
      [404, await get('/api/v1/nowhere')],
      [401, await h.post('/api/v1/auth/login', { email: 'no@cache.test', password: 'not-right' })],
    ] as const;
    for (const [status, response] of answers) {
      expect(response.statusCode).toBe(status);
      expect(response.headers['cache-control']).toBe('no-store');
    }
  });
});
