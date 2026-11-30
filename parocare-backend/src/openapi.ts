import { buildApp, type AppDependencies } from './app.js';

/** Routes never run while the document is generated, so their collaborators are empty. */
export async function renderOpenApiDocument(): Promise<string> {
  const app = await buildApp({
    nodeEnv: 'test',
    logLevel: 'fatal',
    corsOrigins: [],
    rateLimitMax: 1,
    trustProxy: false,
    users: {} as AppDependencies['users'],
    idempotent: (_request, _reply, _statusCode, work) => work(),
    verifyToken: () => Promise.reject(new Error('not used')),
    checkDatabase: () => Promise.resolve(false),
  });
  await app.ready();
  const document = app.swagger();
  await app.close();
  return `${JSON.stringify(document, null, 2)}\n`;
}
