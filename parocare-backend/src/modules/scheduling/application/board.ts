import type {
  CaregiverFacts,
  CaregiverLookup,
  ClientFacts,
  ClientLookup,
  EngagementPeriod,
  TravelLookup,
} from '../../../shared/application/ports.js';
import type { Travel } from '../../../shared/eligibility/travel.js';
import { addDays, weekStart } from '../../../shared/eligibility/dates.js';
import { checkEligibility, type Eligibility } from '../../../shared/eligibility/policy.js';
import type { RecordStore } from '../../../shared/persistence/record-store.js';
import { slotOf, type Visit } from '../domain/visit.js';

export type Candidate = Pick<Visit, 'clientId' | 'date' | 'startMinute' | 'endMinute'> & {
  id: string | null;
  /** Where the visit is, for travel. Unknown when not given. */
  locationId?: string | null;
};

export type Problem = { code: string; message: string };

const TRAVEL_WARNINGS: readonly string[] = ['travelTight', 'travelUnknown'];

export function engagementOn(
  caregiver: CaregiverFacts,
  date: string,
): EngagementPeriod['type'] | null {
  const found = caregiver.engagements.find(
    (item) => item.startsOn <= date && (item.endsOn === null || item.endsOn >= date),
  );
  return found?.type ?? null;
}

/** Everything needed to judge assignments over a stretch of days, read once. */
export class Board {
  private readonly visits: Map<string, Visit>;

  private constructor(
    readonly caregivers: ReadonlyMap<string, CaregiverFacts>,
    private readonly clients: Map<string, ClientFacts>,
    private readonly types: ReadonlyArray<{ typeId: string; name: string; mandatory: boolean }>,
    visits: readonly Visit[],
    readonly travel: Travel,
  ) {
    this.visits = new Map(visits.map((visit) => [visit.id, visit]));
  }

  static async load(
    sources: {
      visits: RecordStore<Visit>;
      clients: ClientLookup;
      caregivers: CaregiverLookup;
      travel: TravelLookup;
    },
    tenantId: string,
    range: { from: string; to: string; clientIds?: readonly string[] },
  ): Promise<Board> {
    // Whole weeks for hour totals, and a day either side for overnight visits.
    const visits = await sources.visits.list(tenantId, {
      where: { status: ['scheduled', 'in_progress', 'completed'] },
      between: {
        field: 'date',
        from: addDays(weekStart(range.from), -1),
        to: addDays(weekStart(range.to), 7),
      },
    });
    const clientIds = [...visits.map((visit) => visit.clientId), ...(range.clientIds ?? [])];
    const clients = await sources.clients.facts(tenantId, clientIds);
    const caregivers = await sources.caregivers.facts(tenantId);
    return new Board(
      new Map(caregivers.map((item) => [item.id, item])),
      new Map(clients.map((item) => [item.id, item])),
      await sources.caregivers.credentialTypes(tenantId),
      visits,
      await sources.travel(tenantId),
    );
  }

  /** Keeps the board current while a batch of changes is made. */
  put(visit: Visit): void {
    if (visit.status === 'cancelled') {
      this.visits.delete(visit.id);
    } else {
      this.visits.set(visit.id, visit);
    }
  }

  client(id: string): ClientFacts | undefined {
    return this.clients.get(id);
  }

  othersOf(caregiverId: string, exceptId: string | null): Visit[] {
    return [...this.visits.values()].filter(
      (visit) => visit.caregiverId === caregiverId && visit.id !== exceptId,
    );
  }

  weeklyMinutes(caregiverId: string, date: string, exceptId: string | null): number {
    const week = weekStart(date);
    return this.othersOf(caregiverId, exceptId)
      .filter((visit) => weekStart(visit.date) === week)
      .reduce((total, visit) => total + visit.endMinute - visit.startMinute, 0);
  }

  check(candidate: Candidate, caregiverId: string): Eligibility {
    const caregiver = this.caregivers.get(caregiverId);
    const client = this.clients.get(candidate.clientId);
    if (!caregiver || !client) {
      return {
        outcome: 'blocked',
        findings: [{ severity: 'block', code: 'inactive', message: 'Caregiver not found' }],
      };
    }
    const named = (typeId: string) => ({
      typeId,
      name: this.types.find((type) => type.typeId === typeId)?.name ?? 'A required credential',
    });
    const area = (locationId: string | null | undefined) =>
      locationId ? this.travel.areaOf(locationId) : null;
    return checkEligibility({
      visit: { ...slotOf(candidate), areaId: area(candidate.locationId) },
      client: {
        requiredCredentials: client.requiredCredentialTypeIds.map(named),
        requiredSkills: client.requiredSkills,
        excludedCaregiverIds: client.excludedCaregiverIds,
        hasPets: client.hasPets,
        smokingHome: client.smokingHome,
        genderPreference: client.genderPreference,
        genderStrict: client.genderStrict,
      },
      travel: this.travel,
      agencyCredentials: this.types.filter((type) => type.mandatory),
      caregiver: {
        ...caregiver,
        scheduledWeeklyMinutes: this.weeklyMinutes(caregiverId, candidate.date, candidate.id),
        otherVisits: this.othersOf(caregiverId, candidate.id).map((other) => ({
          ...slotOf(other),
          areaId: area(other.locationId),
        })),
      },
    });
  }

  /** Travel to check on an upcoming assigned visit. Never blocks. */
  warnings(visit: Visit): Problem[] {
    if (visit.status !== 'scheduled' || !visit.caregiverId) {
      return [];
    }
    return this.check(visit, visit.caregiverId)
      .findings.filter((finding) => TRAVEL_WARNINGS.includes(finding.code))
      .map(({ code, message }) => ({ code, message }));
  }

  /** Reasons an upcoming visit needs a person to look at it. */
  problems(visit: Visit): Problem[] {
    if (visit.status !== 'scheduled') {
      return [];
    }
    const problems: Problem[] = [];
    const client = this.clients.get(visit.clientId);
    if (client && !client.active) {
      problems.push({ code: 'clientNotActive', message: `Client is ${client.statusLabel}` });
    }
    if (visit.caregiverId) {
      const { findings } = this.check(visit, visit.caregiverId);
      for (const finding of findings) {
        if (finding.severity === 'block' && !visit.overrideCodes.includes(finding.code)) {
          problems.push({ code: finding.code, message: finding.message });
        }
      }
      const caregiver = this.caregivers.get(visit.caregiverId);
      const type = caregiver ? engagementOn(caregiver, visit.date) : null;
      if (type && type !== visit.assignedAs) {
        problems.push({
          code: 'engagementChanged',
          message: `Now engaged as ${type === 'employee' ? 'an employee' : 'a contractor'}`,
        });
      }
    }
    return problems;
  }
}
