import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { normalizePrefixes, prefixOf } from '../src/modules/areas/domain/area.js';
import { createHarness, engines, type Harness, type SignedIn } from './harness.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('postal prefixes', () => {
  it('reads the prefix of a Canadian postal code', () => {
    expect(prefixOf(' v6k 2a1 ')).toBe('V6K');
    expect(prefixOf('V6K2A1')).toBe('V6K');
    expect(prefixOf('98101')).toBeNull();
    expect(prefixOf('')).toBeNull();
  });

  it('cleans a list of prefixes and refuses anything else', () => {
    expect(normalizePrefixes(['v6k', 'V6K ', 'v6j', ''])).toEqual(['V6J', 'V6K']);
    expect(() => normalizePrefixes(['V6'])).toThrow(
      '“V6” isn’t a postal prefix. Use the first three characters, like V6K.',
    );
  });
});

describe.each(engines)('location helpers on $engine', ({ open }) => {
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
    return response.json().data as Json;
  };
  const failure = async (actor: SignedIn, method: Method, url: string, payload?: object) =>
    (await call(actor, method, url, payload)).json().error as { code: string; message: string };

  const address = (postalCode: string, areaId: string | null = null) => ({
    label: 'Home',
    addressLine1: '1412 Oak Street',
    addressLine2: null,
    city: 'Vancouver',
    province: 'BC',
    postalCode,
    accessNotes: null,
    isPrimary: false,
    areaId,
  });

  /** West holds V6K; East holds nothing yet. */
  const setup = async () => {
    n += 1;
    const owner = await h.agency(`loc${n}`);
    const west = await ok(owner, 'POST', '/agency/areas', {
      name: 'West',
      postalPrefixes: ['v6k'],
    });
    const east = await ok(owner, 'POST', '/agency/areas', { name: 'East' });
    const client = await ok(owner, 'POST', '/clients', {
      name: 'Margaret Chen',
      preferredName: null,
      dateOfBirth: null,
      serviceNotes: null,
      status: 'inquiry',
    });
    return { owner, west, east, client };
  };

  beforeAll(async () => {
    h = await createHarness(open);
  });
  afterAll(async () => {
    await h.close();
  });

  it('fills an address’s area from its postal prefix; a chosen area wins', async () => {
    const { owner, west, east, client } = await setup();
    expect(west.postalPrefixes).toEqual(['V6K']);
    const path = `/clients/${client.id}/locations`;
    expect((await ok(owner, 'POST', path, address('v6k 2a1'))).areaId).toBe(west.id);
    expect((await ok(owner, 'POST', path, address('V6K 2A1', east.id))).areaId).toBe(east.id);
    expect((await ok(owner, 'POST', path, address('V5L 1A1'))).areaId).toBeNull();
    expect((await failure(owner, 'POST', path, address('98101'))).code).toBe('VALIDATION_ERROR');
  });

  it('on update fills only when the postal code changed and no area is chosen', async () => {
    const { owner, east, client } = await setup();
    const path = `/clients/${client.id}/locations`;
    const place = await ok(owner, 'POST', path, address('V5L 1A1'));
    expect(place.areaId).toBeNull();
    await ok(owner, 'PATCH', `/agency/areas/${east.id}`, {
      name: 'East',
      postalPrefixes: ['V5L'],
      version: east.version,
    });
    const same = await ok(owner, 'PATCH', `${path}/${place.id}`, {
      ...address('V5L 1A1'),
      version: place.version,
    });
    expect(same.areaId).toBeNull();
    const moved = await ok(owner, 'PATCH', `${path}/${place.id}`, {
      ...address('V5L 2B2'),
      version: same.version,
    });
    expect(moved.areaId).toBe(east.id);
  });

  it('keeps a prefix in one area only', async () => {
    const { owner, east } = await setup();
    const refused = await failure(owner, 'PATCH', `/agency/areas/${east.id}`, {
      name: 'East',
      postalPrefixes: ['V6K'],
      version: east.version,
    });
    expect(refused.code).toBe('VALIDATION_ERROR');
    expect(refused.message).toContain('V6K is already in West');
    const bad = await failure(owner, 'POST', '/agency/areas', {
      name: 'North',
      postalPrefixes: ['V6'],
    });
    expect(bad.message).toContain('isn’t a postal prefix');
    // A rename without prefixes keeps them.
    const renamed = await ok(owner, 'PATCH', `/agency/areas/${east.id}`, {
      name: 'East Side',
      version: east.version,
    });
    expect(renamed.postalPrefixes).toEqual([]);
  });

  it('stops matching a removed area’s prefixes', async () => {
    const { owner, west, client } = await setup();
    const { token } = await ok(owner, 'GET', `/agency/areas/${west.id}/impact`);
    await ok(owner, 'DELETE', `/agency/areas/${west.id}?confirmed=${token}`);
    const place = await ok(owner, 'POST', `/clients/${client.id}/locations`, address('V6K 1A1'));
    expect(place.areaId).toBeNull();
  });

  it('fills the area of imported addresses', async () => {
    const { owner, west } = await setup();
    const csv = [
      'name,address_line1,city,province,postal_code',
      'Doris Campbell,4105 Dunbar Street,Vancouver,BC,V6K 3B3',
    ].join('\n');
    const result = await ok(owner, 'POST', '/imports/clients', { csv, commit: true });
    expect(result.created).toBe(1);
    const response = await call(owner, 'GET', '/clients?q=Doris');
    const [doris] = response.json().data as Json[];
    const [place] = (await ok(
      owner,
      'GET',
      `/clients/${doris?.id}/locations`,
    )) as unknown as Json[];
    expect(place?.areaId).toBe(west.id);
  });
});
