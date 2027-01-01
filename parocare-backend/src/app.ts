import { randomUUID } from 'node:crypto';
import type { Writable } from 'node:stream';

import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  ResponseSerializationError,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import type { LogFn, Logger } from 'pino';

import { MAX_BODY_BYTES, REDACT_PATHS, REQUEST_ID_PATTERN } from './config/constants.js';
import type { Env } from './config/env.js';
import {
  AuthenticationError,
  DomainError,
  ForbiddenActionError,
} from './shared/errors/domain-error.js';
import type { OperatorPrincipal, Principal } from './shared/http/actor.js';
import type { Idempotent } from './shared/http/idempotent.js';
import { failure } from './shared/http/response.js';
import { serializeError } from './shared/logging/error-serializer.js';
import { registerHealthRoutes } from './modules/health/health.routes.js';
import type { AgencyModule } from './modules/agency/agency.module.js';
import { registerSettingsRoutes } from './modules/agency/presentation/settings.routes.js';
import { registerAuditRoutes } from './modules/agency/presentation/audit.routes.js';
import type { NotificationsModule } from './modules/notifications/notifications.module.js';
import { registerNotificationRoutes } from './modules/notifications/presentation/notification.routes.js';
import type { Operations } from './modules/operations.js';
import { registerSchedulingRoutes } from './modules/scheduling/presentation/scheduling.routes.js';
import { registerCoverageRoutes } from './modules/coverage/presentation/coverage.routes.js';
import { registerBillingRoutes } from './modules/billing/presentation/billing.routes.js';
import { registerIncidentRoutes } from './modules/incidents/presentation/incident.routes.js';
import { registerAreaRoutes } from './modules/areas/presentation/area.routes.js';
import { registerTimesheetRoutes } from './modules/timesheets/presentation/timesheet.routes.js';
import { registerVerificationRoutes } from './modules/verification/presentation/verification.routes.js';
import { registerMeRoutes } from './modules/verification/presentation/me.routes.js';
import { registerCaregiverRoutes } from './modules/caregivers/presentation/caregiver.routes.js';
import { registerSkillRoutes } from './modules/skills/presentation/skill.routes.js';
import { registerClientRoutes } from './modules/clients/presentation/client.routes.js';
import type { IdentityModule } from './modules/identity/identity.module.js';
import { registerAccountRoutes } from './modules/identity/presentation/account.routes.js';
import {
  registerAuthRoutes,
  registerPlatformAuthRoutes,
} from './modules/identity/presentation/auth.routes.js';
import { registerPortabilityRoutes } from './modules/portability/presentation/portability.routes.js';
import { registerReportingRoutes } from './modules/reporting/presentation/reporting.routes.js';
import type { PlatformModule } from './modules/platform/platform.module.js';
import { registerAgencyDirectoryRoutes } from './modules/platform/presentation/agency-directory.routes.js';
import { registerSupportSessionRoutes } from './modules/platform/presentation/support-session.routes.js';
import { registerAgencyCreationRoutes } from './modules/platform/presentation/agency-creation.routes.js';
import { registerDemoRequestRoutes } from './modules/platform/presentation/demo-request.routes.js';
import { registerAgencyLifecycleRoutes } from './modules/platform/presentation/agency-lifecycle.routes.js';
import { AGENCY_PERMISSIONS, Permission } from './shared/auth/permissions.js';

declare module 'fastify' {
  interface FastifyRequest {
    actor: Principal | null;
    operator: OperatorPrincipal | null;
  }
  interface FastifyContextConfig {
    /** Reachable without an access token. */
    public?: boolean;
  }
}

const PLATFORM_PREFIX = '/api/platform/';
const SUPPORT_SESSION_HEADER = 'x-support-session-id';
const SUPPORT_READ_PERMISSIONS = AGENCY_PERMISSIONS.filter(
  (permission) => permission.endsWith('.read') && !permission.startsWith('selfService.'),
).concat(
  // CSV export is a GET that computes a response without changing agency state.
  Permission.reporting.exports.create,
);

function rejectSupportMutation(method: string): void {
  if (method !== 'GET' && method !== 'HEAD') {
    throw new ForbiddenActionError('SUPPORT_ACCESS_READ_ONLY', 'Support access is read-only');
  }
}

export type AppDependencies = {
  nodeEnv: Env['NODE_ENV'];
  logLevel: Env['LOG_LEVEL'];
  /** Where request logs go instead of stdout. Tests read what production would write. */
  logStream?: Writable;
  corsOrigins: readonly string[];
  rateLimitMax: number;
  trustProxy: boolean;
  authAttemptsPerMinute: number;
  identity: Pick<IdentityModule, 'auth' | 'platformAuth' | 'accounts'>;
  platform: Pick<
    PlatformModule,
    'agencyDirectory' | 'agencyCreation' | 'agencyLifecycle' | 'supportSessions' | 'demoRequests'
  >;
  agency: Pick<AgencyModule, 'settings' | 'auditTrail'>;
  notifications: Pick<NotificationsModule, 'inbox'>;
  operations: Omit<Operations, 'outboxHandlers' | 'reporting'> & {
    reporting?: Operations['reporting'];
  };
  idempotent: Idempotent;
  checkDatabase: () => Promise<boolean>;
};

function validationMessage(error: { validation: ReadonlyArray<{ message?: string }> }): string {
  const details = error.validation
    .map((issue) => issue.message)
    .filter((message): message is string => typeof message === 'string' && message.length > 0);
  return details.length > 0 ? details.join('; ') : 'Request validation failed';
}

/**
 * The registered route only. Raw URLs can contain staff search terms and identifiers, and a
 * failed query repeats them.
 */
function routeOf(request: FastifyRequest): string {
  return request.routeOptions?.url ?? '[unmatched]';
}

/**
 * Without a line of its own, an error's message becomes the line, and Fastify quotes the raw URL
 * when a reply is sent twice. Everything this application logs has a fixed text and is untouched.
 */
function logMethod(this: Logger, args: Parameters<LogFn>, method: LogFn): void {
  const [first, text]: unknown[] = args;
  if (typeof first === 'string' && first.startsWith('Reply was already sent')) {
    method.call(this, 'Reply was already sent');
    return;
  }
  const fields = first instanceof Error ? { err: first } : first;
  if (typeof fields === 'object' && fields !== null && 'err' in fields) {
    const { err } = fields;
    if (text === undefined || (err instanceof Error && text === err.message)) {
      method.call(this, fields, 'error');
      return;
    }
  }
  method.apply(this, args);
}

export function requestLogOptions(level: Env['LOG_LEVEL']) {
  return {
    level,
    redact: { paths: [...REDACT_PATHS], censor: '[redacted]' },
    serializers: {
      req: (request: FastifyRequest) => ({
        method: request.method,
        url: routeOf(request),
        remoteAddress: request.ip,
      }),
      err: serializeError,
    },
    hooks: { logMethod },
  };
}

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({
    bodyLimit: MAX_BODY_BYTES,
    trustProxy: deps.trustProxy,
    logger:
      deps.nodeEnv === 'test' && !deps.logStream
        ? false
        : {
            ...requestLogOptions(deps.logLevel),
            ...(deps.logStream ? { stream: deps.logStream } : {}),
          },
    genReqId: (request) => {
      const header = request.headers['x-request-id'];
      if (typeof header === 'string' && REQUEST_ID_PATTERN.test(header)) {
        return header;
      }
      return randomUUID();
    },
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.decorateRequest('actor', null);
  app.decorateRequest('operator', null);

  await app.register(cors, {
    origin: deps.corsOrigins.length > 0 ? [...deps.corsOrigins] : false,
    // The refresh cookie travels with cross-origin requests from the apps.
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
  });
  await app.register(helmet);
  await app.register(cookie);
  await app.register(rateLimit, {
    max: deps.rateLimitMax,
    timeWindow: '1 minute',
  });

  // Registered before the routes so it sees them. The document is exported, not served.
  await app.register(swagger, {
    openapi: {
      info: { title: 'Parocare API', version: '0.1.0' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
      security: [{ bearer: [] }],
    },
    transform: jsonSchemaTransform,
  });

  app.setErrorHandler((error, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply
        .status(422)
        .send(failure(request.id, 'VALIDATION_ERROR', validationMessage(error)));
    }
    const at = { method: request.method, route: routeOf(request) };
    if (error instanceof ResponseSerializationError) {
      const problems = error.cause.issues.slice(0, 5).map(({ code, path }) => ({
        code,
        // Field names and positions from our own schemas, never the refused value.
        path: path.map(String).join('.'),
      }));
      request.log.error({ err: error, ...at, problems }, 'response serialization failed');
      return reply.status(500).send(failure(request.id, 'INTERNAL', 'Internal server error'));
    }
    if (error instanceof DomainError) {
      // The text can name a client or a caregiver: the caller gets it, the log gets the code.
      const fields = {
        code: error.code,
        statusCode: error.statusCode,
        ...at,
        ...('entityId' in error ? { entityId: error.entityId } : {}),
      };
      if (error.statusCode >= 500) {
        request.log.error({ err: error, ...fields }, 'request failed');
      } else {
        request.log.info(fields, 'request refused');
      }
      return reply.status(error.statusCode).send(failure(request.id, error.code, error.message));
    }
    const statusCode =
      typeof error === 'object' &&
      error !== null &&
      'statusCode' in error &&
      typeof error.statusCode === 'number'
        ? error.statusCode
        : 500;
    if (statusCode >= 400 && statusCode < 500) {
      const code = statusCode === 429 ? 'RATE_LIMITED' : 'REQUEST_REJECTED';
      const message = statusCode === 429 ? 'Too many requests' : 'Request could not be processed';
      return reply.status(statusCode).send(failure(request.id, code, message));
    }
    request.log.error({ err: error, ...at }, 'unhandled error');
    return reply.status(500).send(failure(request.id, 'INTERNAL', 'Internal server error'));
  });

  app.setNotFoundHandler((request, reply) => {
    return reply.status(404).send(failure(request.id, 'NOT_FOUND', 'Route not found'));
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
    // Answers name clients and staff, so no browser or proxy may keep a copy, errors included.
    reply.header('cache-control', 'no-store');
    if (request.method === 'OPTIONS') {
      return;
    }
    const supportSessionHeader = request.headers[SUPPORT_SESSION_HEADER];
    if (request.routeOptions.config.public && supportSessionHeader === undefined) {
      return;
    }
    const header = request.headers.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
      throw new AuthenticationError('Invalid or missing credentials');
    }
    const token = header.slice('Bearer '.length).trim();
    if (token.length === 0) {
      throw new AuthenticationError('Invalid or missing credentials');
    }
    if (supportSessionHeader !== undefined && typeof supportSessionHeader !== 'string') {
      throw new AuthenticationError('Invalid or expired support access');
    }
    const supportSessionId =
      typeof supportSessionHeader === 'string' ? supportSessionHeader : undefined;

    // Platform endpoints keep their normal identity. Supplying a support session also
    // binds this request to that active session and applies the same mutation guard.
    if (request.routeOptions.url?.startsWith(PLATFORM_PREFIX)) {
      const operator = await deps.identity.platformAuth.authenticate(token);
      request.operator = operator;
      if (supportSessionId !== undefined) {
        await deps.platform.supportSessions.resolveAccess(operator, supportSessionId);
        rejectSupportMutation(request.method);
        throw new ForbiddenActionError(
          'SUPPORT_ACCESS_SCOPE',
          'Support access is limited to agency routes',
        );
      }
      return;
    }

    if (supportSessionId !== undefined) {
      const operator = await deps.identity.platformAuth.authenticate(token);
      const { tenantId } = await deps.platform.supportSessions.resolveAccess(
        operator,
        supportSessionId,
      );
      rejectSupportMutation(request.method);
      await deps.platform.supportSessions.recordAccess(operator, supportSessionId, tenantId, {
        id: request.id,
        method: request.method,
        route: request.routeOptions.url ?? 'unknown',
      });
      request.actor = {
        actorId: operator.operatorId,
        tenantId,
        roles: [],
        permissions: SUPPORT_READ_PERMISSIONS,
      };
      return;
    }

    // Agency authentication and authorization remain unchanged when support context is absent.
    request.actor = await deps.identity.auth.authenticate(token);
  });

  registerHealthRoutes(app, deps.checkDatabase);
  const authOptions = {
    secure: deps.nodeEnv === 'production',
    allowedOrigins: deps.corsOrigins,
    attemptsPerMinute: deps.authAttemptsPerMinute,
  };
  registerAuthRoutes(app, deps.identity.auth, authOptions);
  registerPlatformAuthRoutes(app, deps.identity.platformAuth, authOptions);
  registerAgencyDirectoryRoutes(app, deps.platform.agencyDirectory);
  registerSupportSessionRoutes(app, deps.platform.supportSessions);
  registerAgencyCreationRoutes(app, deps.platform.agencyCreation);
  registerAgencyLifecycleRoutes(app, deps.platform.agencyLifecycle);
  registerDemoRequestRoutes(app, deps.platform.demoRequests, {
    submissionsPerMinute: deps.authAttemptsPerMinute,
  });
  registerAccountRoutes(app, deps.identity.accounts, deps.idempotent);
  registerSettingsRoutes(app, deps.agency.settings);
  registerAuditRoutes(app, deps.agency.auditTrail);
  registerNotificationRoutes(app, deps.notifications.inbox);
  const {
    clients,
    caregivers,
    scheduling,
    coverage,
    verification,
    timesheets,
    billing,
    incidents,
    reporting,
    portability,
  } = deps.operations;
  if (reporting) registerReportingRoutes(app, reporting.reporting);
  registerTimesheetRoutes(app, timesheets.timesheets);
  registerBillingRoutes(app, billing.billing);
  registerIncidentRoutes(app, incidents.incidents);
  registerAreaRoutes(app, deps.operations.areas.areas);
  registerSkillRoutes(app, deps.operations.skills.skills);
  registerClientRoutes(app, clients.clients);
  registerPortabilityRoutes(app, portability.portability);
  registerCaregiverRoutes(app, caregivers.caregivers);
  registerSchedulingRoutes(app, scheduling.scheduling, deps.idempotent);
  registerCoverageRoutes(app, coverage.coverage, deps.idempotent);
  registerVerificationRoutes(app, verification.reviews);
  registerMeRoutes(app, verification.work, coverage.coverage, caregivers.caregivers);
  return app;
}
