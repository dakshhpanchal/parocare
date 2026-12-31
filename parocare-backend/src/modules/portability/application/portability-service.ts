import { NO_MATCHING_DETAILS } from '../../caregivers/domain/caregiver.js';
import { NO_MATCHING_NEEDS } from '../../clients/domain/client.js';
import { authorize, type Records } from '../../../shared/application/records.js';
import type { CaregiverLookup, ClientLookup } from '../../../shared/application/ports.js';
import { Permission as P } from '../../../shared/auth/permissions.js';
import { parseCsv } from '../../../shared/csv/csv.js';
import { ValidationError } from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import type { CaregiverService } from '../../caregivers/application/caregiver-service.js';
import { clientMatch } from '../../clients/domain/duplicates.js';
import type { ClientService } from '../../clients/application/client-service.js';
import type { Visit } from '../../scheduling/domain/visit.js';
import {
  caregiverMatch,
  clientRowMatch,
  markDuplicates,
  readCaregivers,
  readClients,
  refuseUnknownSkills,
  type ImportedCaregiver,
  type ImportedClient,
  type ParsedFile,
  type RowResult,
} from '../domain/import-rows.js';

export type ImportKind = 'clients' | 'caregivers';

export type ImportReport = {
  problems: string[];
  rows: Omit<RowResult<unknown>, 'value'>[];
  ready: number;
  duplicates: number;
  errors: number;
  /** How many records the import created. Zero for a preview. */
  created: number;
};

export type Table = { headers: string[]; rows: unknown[][] };

type VisitSource = { inRange(tenantId: string, from: string, to: string): Promise<Visit[]> };

const MAX_EXPORT_DAYS = 366;

function report<T>(file: ParsedFile<T>, created: number): ImportReport {
  const count = (status: string) => file.rows.filter((row) => row.status === status).length;
  return {
    problems: file.problems,
    rows: file.rows.map(({ value: _value, ...row }) => row),
    ready: count('ready'),
    duplicates: count('duplicate'),
    errors: count('error'),
    created,
  };
}

function minutesText(minute: number): string {
  const hours = Math.floor(minute / 60) % 24;
  return `${String(hours).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

/**
 * Bulk import from an agency's existing spreadsheets, and export of its own records. Rows
 * with errors or that look like duplicates are reported and never imported.
 */
export class PortabilityService {
  constructor(
    private readonly records: Records,
    private readonly clients: ClientService,
    private readonly caregivers: CaregiverService,
    private readonly visits: VisitSource,
    private readonly clientLookup: ClientLookup,
    private readonly caregiverLookup: CaregiverLookup,
    /** Those of the names that are not in the agency's skill list. */
    private readonly unknownSkills: (
      tenantId: string,
      names: readonly string[],
    ) => Promise<string[]>,
    /** Imports take turns, so that two of the same file cannot both find every row new. */
    private readonly lockAgency: (tenantId: string) => Promise<void>,
  ) {}

  /** Checks a file. With `commit`, also creates every ready row, all in one transaction. */
  async importFile(
    actor: ActorContext,
    kind: ImportKind,
    csv: string,
    commit: boolean,
  ): Promise<ImportReport> {
    const table = parseCsv(csv);
    return kind === 'clients'
      ? this.importClients(actor, table, commit)
      : this.importCaregivers(actor, table, commit);
  }

  private async importClients(actor: ActorContext, table: string[][], commit: boolean) {
    authorize(actor, P.clients.records.create);
    const parsed = readClients(table);
    return this.records.run(async () => {
      await this.lockAgency(actor.tenantId);
      const existing = await this.clients.identities(actor.tenantId);
      const known = new Set(existing.flatMap((client) => clientMatch.stored(client)));
      const file = { ...parsed, rows: markDuplicates(parsed.rows, clientRowMatch, known) };
      const ready = file.problems.length > 0 ? [] : this.readyValues(file);
      if (!commit) return report(file, 0);
      this.assertClientParts(actor, ready);
      for (const row of ready) await this.createClient(actor, row);
      return report(file, ready.length);
    });
  }

  private async importCaregivers(actor: ActorContext, table: string[][], commit: boolean) {
    authorize(actor, P.caregivers.profiles.create);
    const parsed = readCaregivers(table);
    return this.records.run(async () => {
      await this.lockAgency(actor.tenantId);
      const existing = await this.caregivers.all(actor);
      const known = new Set(existing.flatMap((person) => caregiverMatch.stored(person)));
      const skills = parsed.rows.flatMap((row) => row.value?.skills ?? []);
      const unknown = new Set(await this.unknownSkills(actor.tenantId, skills));
      const rows = refuseUnknownSkills(parsed.rows, unknown);
      const file = { ...parsed, rows: markDuplicates(rows, caregiverMatch, known) };
      const ready = file.problems.length > 0 ? [] : this.readyValues(file);
      if (!commit) return report(file, 0);
      if (ready.some((row) => row.engagement)) {
        authorize(actor, P.caregivers.engagements.update);
      }
      for (const row of ready) await this.createCaregiver(actor, row);
      return report(file, ready.length);
    });
  }

  private readyValues<T>(file: ParsedFile<T>): T[] {
    return file.rows
      .filter((row) => row.status === 'ready' && row.value !== null)
      .map((row) => row.value as T);
  }

  /** Checks every permission the rows need before creating anything. */
  private assertClientParts(actor: ActorContext, rows: ImportedClient[]): void {
    if (rows.some((row) => row.contact)) authorize(actor, P.clients.contacts.create);
    if (rows.some((row) => row.location)) authorize(actor, P.clients.locations.create);
    if (rows.some((row) => row.requirements)) authorize(actor, P.clients.requirements.update);
  }

  private async createClient(actor: ActorContext, row: ImportedClient): Promise<void> {
    const client = await this.clients.create(actor, {
      name: row.name,
      preferredName: row.preferredName,
      dateOfBirth: row.dateOfBirth,
      serviceNotes: row.serviceNotes,
      status: row.status,
      contact: row.contact && { ...row.contact, authorityNote: null },
      location: row.location && { ...row.location, label: 'Home', areaId: null },
    });
    if (row.requirements) {
      await this.clients.saveRequirements(actor, client.id, {
        ...row.requirements,
        requiredCredentialTypeIds: [],
        requiredSkills: [],
        excludedCaregiverIds: [],
        ...NO_MATCHING_NEEDS,
        version: 0,
      });
    }
  }

  private async createCaregiver(actor: ActorContext, row: ImportedCaregiver): Promise<void> {
    const { engagement, ...profile } = row;
    const person = await this.caregivers.create(actor, { ...profile, ...NO_MATCHING_DETAILS });
    if (engagement) {
      await this.caregivers.addEngagement(actor, person.id, {
        ...engagement,
        endsOn: null,
        payRateCents: null,
      });
    }
  }

  // Exports ----------------------------------------------------------------------------------

  async exportClients(actor: ActorContext): Promise<Table> {
    authorize(actor, P.reporting.exports.create);
    const clients = await this.clients.all(actor);
    await this.records.note(actor, 'portability.clients.exported', 'Export', actor.tenantId);
    return {
      headers: [
        'name',
        'preferred_name',
        'date_of_birth',
        'status',
        'service_notes',
        'contact_name',
        'contact_relationship',
        'contact_phone',
        'contact_email',
        'contact_can_authorize',
        'address_line1',
        'address_line2',
        'city',
        'province',
        'postal_code',
        'access_notes',
        'service_type',
        'service_frequency',
        'preferences',
        'care_notes',
      ],
      rows: clients.map((client) => [
        client.name,
        client.preferredName,
        client.dateOfBirth,
        client.status,
        client.serviceNotes,
        client.contact?.name,
        client.contact?.relationship,
        client.contact?.phone,
        client.contact?.email,
        client.contact ? (client.contact.canAuthorize ? 'yes' : 'no') : null,
        client.location?.addressLine1,
        client.location?.addressLine2,
        client.location?.city,
        client.location?.province,
        client.location?.postalCode,
        client.location?.accessNotes,
        client.requirements?.serviceType,
        client.requirements?.serviceFrequency,
        client.requirements?.preferences,
        client.requirements?.careNotes,
      ]),
    };
  }

  async exportCaregivers(actor: ActorContext): Promise<Table> {
    authorize(actor, P.reporting.exports.create);
    const people = await this.caregivers.all(actor);
    await this.records.note(actor, 'portability.caregivers.exported', 'Export', actor.tenantId);
    return {
      headers: [
        'name',
        'email',
        'phone',
        'status',
        'skills',
        'service_areas',
        'preferred_weekly_hours',
        'work_preferences',
        'engagement_type',
      ],
      rows: people.map((person) => [
        person.name,
        person.email,
        person.phone,
        person.status,
        person.skills.join('; '),
        person.serviceAreas.join('; '),
        person.preferredWeeklyMinutes === null ? null : person.preferredWeeklyMinutes / 60,
        person.workPreferences,
        person.engagement,
      ]),
    };
  }

  async exportVisits(actor: ActorContext, from: string, to: string): Promise<Table> {
    authorize(actor, P.reporting.exports.create);
    authorize(actor, P.scheduling.visits.read);
    if (to < from) throw new ValidationError('The end date is before the start date');
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (days > MAX_EXPORT_DAYS) {
      throw new ValidationError(`Export at most ${MAX_EXPORT_DAYS} days at a time`);
    }
    const { tenantId } = actor;
    const visits = await this.visits.inRange(tenantId, from, to);
    const clients = await this.clientLookup.facts(
      tenantId,
      visits.map((visit) => visit.clientId),
    );
    const locations = await this.clientLookup.locations(
      tenantId,
      visits.map((visit) => visit.locationId),
    );
    const caregiverIds = visits.flatMap((visit) => (visit.caregiverId ? [visit.caregiverId] : []));
    const people =
      caregiverIds.length > 0 ? await this.caregiverLookup.facts(tenantId, caregiverIds) : [];
    await this.records.note(actor, 'portability.visits.exported', 'Export', tenantId);
    return {
      headers: [
        'date',
        'start',
        'end',
        'scheduled_minutes',
        'client',
        'location',
        'service',
        'status',
        'caregiver',
        'assigned_as',
        'published',
        'cancel_reason',
      ],
      rows: visits.map((visit) => [
        visit.date,
        minutesText(visit.startMinute),
        minutesText(visit.endMinute),
        visit.endMinute - visit.startMinute,
        clients.find((client) => client.id === visit.clientId)?.name,
        locations.find((place) => place.id === visit.locationId)?.address,
        visit.service,
        visit.status,
        people.find((person) => person.id === visit.caregiverId)?.name ?? null,
        visit.assignedAs,
        visit.publishedAt ? 'yes' : 'no',
        visit.cancelReason,
      ]),
    };
  }
}
