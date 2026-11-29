import { jwtVerify, SignJWT } from 'jose';

import { AuthenticationError } from '../errors/domain-error.js';
import type { Principal } from '../http/actor.js';

export type TokenVerifier = {
  verify(token: string): Promise<Principal>;
};

export function secretKey(secret: string): Uint8Array {
  return new TextEncoder().encode(secret);
}

function readPrincipal(payload: Record<string, unknown>, subject: unknown): Principal {
  const { tenantId, permissions } = payload;
  if (typeof subject !== 'string' || subject.length === 0) {
    throw new AuthenticationError('Invalid token payload');
  }
  if (typeof tenantId !== 'string' || tenantId.length === 0) {
    throw new AuthenticationError('Invalid token payload');
  }
  if (!Array.isArray(permissions) || permissions.some((item) => typeof item !== 'string')) {
    throw new AuthenticationError('Invalid token payload');
  }
  return {
    actorId: subject,
    tenantId,
    permissions,
  };
}

export class JwtTokenVerifier implements TokenVerifier {
  constructor(private readonly secret: Uint8Array) {}

  async verify(token: string): Promise<Principal> {
    try {
      const { payload } = await jwtVerify(token, this.secret, { algorithms: ['HS256'] });
      return readPrincipal(payload, payload.sub);
    } catch (error) {
      if (error instanceof AuthenticationError) {
        throw error;
      }
      throw new AuthenticationError('Invalid or expired token', { cause: error });
    }
  }
}

export async function signAccessToken(
  secret: Uint8Array,
  principal: Principal,
  expiresIn: string,
): Promise<string> {
  return new SignJWT({
    tenantId: principal.tenantId,
    permissions: [...principal.permissions],
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(principal.actorId)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(secret);
}
