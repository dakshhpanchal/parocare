import { describe, expect, it } from 'vitest';

import { loadEnv, loginLockPolicy } from '../src/config/env.js';

const base = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  JWT_SECRET: 'test-secret-test-secret-test-secret',
};

describe('sign-in codes on screen', () => {
  const demo = { ...base, LOGIN_CODE_DEMO: 'true' };

  it('works in development and tests', () => {
    expect(loadEnv({ ...demo, NODE_ENV: 'development' }).LOGIN_CODE_DEMO).toBe('true');
    expect(loadEnv({ ...demo, NODE_ENV: 'test' }).LOGIN_CODE_DEMO).toBe('true');
  });

  it('stops the server in production', () => {
    expect(() => loadEnv({ ...demo, NODE_ENV: 'production' })).toThrow(/LOGIN_CODE_DEMO/);
  });

  it('stops a server where NODE_ENV was forgotten or misspelled', () => {
    expect(() => loadEnv(demo)).toThrow(/LOGIN_CODE_DEMO/);
    for (const NODE_ENV of ['', 'prod', 'Production']) {
      expect(() => loadEnv({ ...demo, NODE_ENV })).toThrow(/NODE_ENV/);
    }
  });

  it('is off by default', () => {
    expect(loadEnv(base)).toMatchObject({ LOGIN_CODE_DEMO: 'false', NODE_ENV: 'development' });
    expect(loadEnv({ ...base, NODE_ENV: 'production' }).LOGIN_CODE_DEMO).toBe('false');
  });
});

describe('sign-in lock settings', () => {
  const policyFor = (extra: Record<string, string>) =>
    loginLockPolicy(loadEnv({ ...base, ...extra }));

  it('uses the approved policy when unset or blank', () => {
    const approved = { failures: 5, minutes: 15 };
    expect(policyFor({})).toEqual(approved);
    expect(policyFor({ NODE_ENV: 'production' })).toEqual(approved);
    expect(policyFor({ LOGIN_LOCK_FAILURES: '', LOGIN_LOCK_MINUTES: '' })).toEqual(approved);
  });

  it('cannot be weaker than the approved policy, only stricter', () => {
    expect(() => policyFor({ LOGIN_LOCK_FAILURES: '6' })).toThrow(/LOGIN_LOCK_FAILURES/);
    expect(() => policyFor({ LOGIN_LOCK_MINUTES: '14' })).toThrow(/LOGIN_LOCK_MINUTES/);
    expect(policyFor({ LOGIN_LOCK_FAILURES: '4', LOGIN_LOCK_MINUTES: '16' })).toEqual({
      failures: 4,
      minutes: 16,
    });
  });

  it('cannot be turned off', () => {
    for (const value of ['0', '-1', 'off']) {
      expect(() => policyFor({ LOGIN_LOCK_FAILURES: value })).toThrow(/LOGIN_LOCK_FAILURES/);
      expect(() => policyFor({ LOGIN_LOCK_MINUTES: value })).toThrow(/LOGIN_LOCK_MINUTES/);
    }
  });
});
