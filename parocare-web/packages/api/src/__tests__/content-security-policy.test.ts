import { describe, expect, it } from 'vitest';

import { contentSecurityPolicy } from '../content-security-policy';

const policy = (development: boolean) =>
  contentSecurityPolicy({
    apiBaseUrl: 'https://api.example.test/v1',
    nonce: 'abc123',
    development,
  }).split('; ');

describe('contentSecurityPolicy', () => {
  it('runs only scripts that carry the nonce', () => {
    expect(policy(false)).toContain("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
  });

  it('allows eval in development only', () => {
    expect(policy(true).join()).toContain("'unsafe-eval'");
    expect(policy(false).join()).not.toContain("'unsafe-eval'");
  });

  it('lets pages call only the API, by origin', () => {
    expect(policy(false)).toContain("connect-src 'self' https://api.example.test");
  });

  it('cannot be framed', () => {
    expect(policy(false)).toContain("frame-ancestors 'none'");
  });
});
