import { Permission } from '../shared/auth/permissions.js';
import { secretKey, signAccessToken } from '../shared/auth/jwt-token.js';
import { loadEnv } from '../config/env.js';

function readArg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) {
    return undefined;
  }
  return process.argv[index + 1];
}

const env = loadEnv();
const tenantId = readArg('--tenant') ?? crypto.randomUUID();
const actorId = readArg('--actor') ?? crypto.randomUUID();
const permissions = (readArg('--permissions') ?? Object.values(Permission).join(',')).split(',');
const token = await signAccessToken(
  secretKey(env.JWT_SECRET),
  { actorId, tenantId, permissions },
  env.JWT_EXPIRES_IN,
);

process.stdout.write(`${token}\n`);
