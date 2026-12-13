import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { csvDocument } from '../../../shared/csv/csv.js';
import { actorFrom } from '../../../shared/http/actor-from.js';
import { calendarDate } from '../../../shared/http/fields.js';
import { success } from '../../../shared/http/response.js';
import { successSchema } from '../../../shared/http/schemas.js';
import type { PortabilityService, Table } from '../application/portability-service.js';

/** About one thousand rows of a wide spreadsheet. */
const MAX_CSV_CHARACTERS = 1_000_000;

const importBody = z.strictObject({
  csv: z.string().min(1).max(MAX_CSV_CHARACTERS),
  /** False checks the file without saving anything. */
  commit: z.boolean().default(false),
});

const importReport = z.object({
  problems: z.array(z.string()),
  rows: z.array(
    z.object({
      line: z.number().int(),
      status: z.enum(['ready', 'duplicate', 'error']),
      problems: z.array(z.string()),
      label: z.string(),
    }),
  ),
  ready: z.number().int(),
  duplicates: z.number().int(),
  errors: z.number().int(),
  created: z.number().int(),
});

const csvResponse = { 200: z.string().describe('CSV file') };

export function registerPortabilityRoutes(app: FastifyInstance, portability: PortabilityService) {
  const routes = app.withTypeProvider<ZodTypeProvider>();

  for (const kind of ['clients', 'caregivers'] as const) {
    routes.post(
      `/api/v1/imports/${kind}`,
      // A preview of a large file reads every record; keep it well under the general limit.
      {
        config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
        schema: { body: importBody, response: { 200: successSchema(importReport) } },
      },
      async (request) => {
        const result = await portability.importFile(
          actorFrom(request),
          kind,
          request.body.csv,
          request.body.commit,
        );
        const message = request.body.commit
          ? `Imported ${result.created} ${kind}`
          : 'File checked; nothing saved';
        return success(request.id, result, message);
      },
    );
  }

  /** Sets the download headers and returns the file. */
  const send = (
    reply: { header(name: string, value: string): unknown },
    name: string,
    table: Table,
  ): string => {
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="${name}.csv"`);
    return csvDocument(table.headers, table.rows);
  };

  routes.get(
    '/api/v1/exports/clients',
    { schema: { response: csvResponse } },
    async (request, reply) =>
      send(reply, 'clients', await portability.exportClients(actorFrom(request))),
  );
  routes.get(
    '/api/v1/exports/caregivers',
    { schema: { response: csvResponse } },
    async (request, reply) =>
      send(reply, 'caregivers', await portability.exportCaregivers(actorFrom(request))),
  );
  routes.get(
    '/api/v1/exports/visits',
    {
      schema: {
        querystring: z.strictObject({ from: calendarDate, to: calendarDate }),
        response: csvResponse,
      },
    },
    async (request, reply) =>
      send(
        reply,
        `visits-${request.query.from}-to-${request.query.to}`,
        await portability.exportVisits(actorFrom(request), request.query.from, request.query.to),
      ),
  );
}
