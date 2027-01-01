import type {
  AuthorizeSensitive,
  SubmittedTravel,
  TravelLookup,
} from '../../../shared/application/ports.js';
import { incomingTravel } from '../../../shared/eligibility/travel.js';
import { authorize, type Kind, type Records } from '../../../shared/application/records.js';
import { Permission as P } from '../../../shared/auth/permissions.js';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import { centsFor } from '../../../shared/money.js';
import type { AgencyClock } from '../../../shared/time/agency-clock.js';
import type { ReviewService, WorkedVisit } from '../../verification/application/review-service.js';
import type { PaidTravelLookup } from '../domain/paid-travel.js';
import {
  periodOf,
  recentPeriods,
  travelInDoubt,
  type Line,
  type Period,
  type PeriodKind,
  type Span,
} from '../domain/period.js';
import { addDays, weekStart } from '../../../shared/eligibility/dates.js';
import { dayText } from '../../../shared/time/zoned.js';

export type PeriodSettings = (tenantId: string) => Promise<{ kind: PeriodKind; anchor: string }>;

export type PayRates = (tenantId: string) => Promise<
  Array<{
    caregiverId: string;
    name: string;
    type: 'employee' | 'contractor';
    startsOn: string;
    endsOn: string | null;
    payRateCents: number | null;
  }>
>;

export type Row = {
  caregiverId: string;
  name: string;
  engagement: 'employee' | 'contractor' | null;
  visits: number;
  scheduledMinutes: number;
  actualMinutes: number;
  needsReview: number;
  pending: number;
  /** Kept apart so employee and contractor pay are never added together. */
  employeePayableMinutes: number;
  contractorPayableMinutes: number;
  /** Estimated travel between visits the same day. Paid; the drive from home is not. */
  travelMinutes: number;
  payRateCents: number | null;
  payCents: number | null;
  /**
   * An estimate for employees under the BC rule: time over 8 hours in a day, then straight time
   * over 40 hours in a week (Monday to Sunday). Payroll decides what is actually owed.
   */
  overtimeMinutes: number;
};

/** A visit that stops the period being submitted until someone decides about it. */
export type ToDecide = {
  visitId: string;
  date: string;
  startMinute: number;
  endMinute: number;
  clientName: string;
  caregiverName: string | null;
  state: 'needsReview' | 'pending';
};

const DAY_LIMIT = 8 * 60;
const WEEK_LIMIT = 40 * 60;

/** Overtime minutes by caregiver, from the employee visits they worked. */
export function overtimeByCaregiver(worked: readonly WorkedVisit[]): Map<string, number> {
  const days = new Map<string, Map<string, number>>();
  for (const visit of worked) {
    if (!visit.caregiverId || visit.assignedAs === 'contractor' || !counts(visit)) continue;
    const own = days.get(visit.caregiverId) ?? new Map<string, number>();
    own.set(visit.date, (own.get(visit.date) ?? 0) + (visit.actualMinutes ?? 0));
    days.set(visit.caregiverId, own);
  }
  const result = new Map<string, number>();
  for (const [caregiverId, own] of days) {
    let daily = 0;
    const straightByWeek = new Map<string, number>();
    for (const [date, minutes] of own) {
      daily += Math.max(0, minutes - DAY_LIMIT);
      const week = weekStart(date);
      straightByWeek.set(week, (straightByWeek.get(week) ?? 0) + Math.min(minutes, DAY_LIMIT));
    }
    const weekly = [...straightByWeek.values()].reduce(
      (total, minutes) => total + Math.max(0, minutes - WEEK_LIMIT),
      0,
    );
    result.set(caregiverId, daily + weekly);
  }
  return result;
}

/** A drive between two visits that nobody can estimate, so it is paid as no travel. */
export type UnknownDrive = {
  /** The visit driven to. */
  visitId: string;
  caregiverId: string;
  name: string;
  date: string;
  startMinute: number;
};

export type VerifiedTravel = {
  normalMinutes: number;
  drives: ReadonlyArray<{ visitId: string; minutes: number }>;
};

/** What a period is worked out from: its visits, and the minutes driven into each. */
type Work = { worked: WorkedVisit[]; legs: Map<string, number | null> };

export type PeriodView = Span & {
  id: string | null;
  status: 'open' | 'submitted' | 'approved';
  version: number;
  caregivers: number;
  actualMinutes: number;
  needsReview: number;
  pending: number;
  /** Every visit in the period, whatever its state. */
  visits: number;
  /** Employee and contractor payable time, with paid travel. */
  payableMinutes: number;
  overtimeMinutes: number;
  /** Approved, with travel that has to be checked before extra travel can be billed. */
  travelToReview: boolean;
};

const SHOWN = 8;

/** Worked, and not waiting for anyone's decision. */
function counts(visit: WorkedVisit): boolean {
  return (visit.state === 'clean' || visit.state === 'reviewed') && (visit.actualMinutes ?? 0) > 0;
}

function unknownDrives({ worked, legs }: Work, rows: readonly Row[]): UnknownDrive[] {
  return worked
    .filter(
      (visit): visit is WorkedVisit & { caregiverId: string } =>
        visit.caregiverId !== null && counts(visit) && legs.get(visit.visitId) === null,
    )
    .map(({ visitId, caregiverId, date, startMinute }) => ({
      visitId,
      caregiverId,
      name: rows.find((row) => row.caregiverId === caregiverId)?.name ?? '',
      date,
      startMinute,
    }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.startMinute - b.startMinute);
}

export class TimesheetService {
  constructor(
    private readonly periods: Kind<Period>,
    private readonly lines: Kind<Line>,
    private readonly reviews: ReviewService,
    private readonly rates: PayRates,
    private readonly settings: PeriodSettings,
    private readonly records: Records,
    private readonly clock: AgencyClock,
    private readonly travel: TravelLookup,
    private readonly paidTravel: PaidTravelLookup,
    private readonly authorizeSensitive: AuthorizeSensitive,
  ) {}

  async list(actor: ActorContext): Promise<PeriodView[]> {
    authorize(actor, P.timesheets.periods.read);
    const { kind, anchor } = await this.settings(actor.tenantId);
    const { date: today } = await this.clock.now(actor.tenantId);
    const spans = recentPeriods(today, kind, anchor, SHOWN);
    const oldest = spans.at(-1)?.startsOn as string;
    const stored = [
      ...(await this.periods.store.list(actor.tenantId, {
        between: { field: 'startsOn', from: oldest },
      })),
      // However old, a period waiting for its travel to be checked stays in sight.
      ...(
        await this.periods.store.list(actor.tenantId, { where: { travelCheck: 'review' } })
      ).filter((period) => period.startsOn < oldest),
    ];
    // A stored period wins over the computed one it overlaps, if the setting changed since.
    const shown: Array<Span & { stored?: Period }> = [
      ...stored.map((period) => ({
        startsOn: period.startsOn,
        endsOn: period.endsOn,
        stored: period,
      })),
      ...spans.filter(
        (span) =>
          !stored.some(
            (period) => period.startsOn <= span.endsOn && span.startsOn <= period.endsOn,
          ),
      ),
    ].sort((a, b) => b.startsOn.localeCompare(a.startsOn));
    return Promise.all(
      shown.map(async (span) => {
        const work = await this.work(actor.tenantId, span, span.stored);
        const rows =
          span.stored?.status === 'approved'
            ? await this.frozen(actor.tenantId, span.stored, work.worked)
            : await this.rows(actor.tenantId, work);
        return {
          startsOn: span.startsOn,
          endsOn: span.endsOn,
          id: span.stored?.id ?? null,
          status: span.stored?.status ?? 'open',
          version: span.stored?.version ?? 0,
          caregivers: new Set(rows.map((row) => row.caregiverId)).size,
          actualMinutes: rows.reduce((total, row) => total + row.actualMinutes, 0),
          needsReview: rows.reduce((total, row) => total + row.needsReview, 0),
          pending: rows.reduce((total, row) => total + row.pending, 0),
          visits: work.worked.length,
          payableMinutes: rows.reduce(
            (total, row) =>
              total + row.employeePayableMinutes + row.contractorPayableMinutes + row.travelMinutes,
            0,
          ),
          overtimeMinutes: rows.reduce((total, row) => total + row.overtimeMinutes, 0),
          travelToReview: span.stored ? travelInDoubt(span.stored) : false,
        };
      }),
    );
  }

  /**
   * A period's rows: frozen once approved, otherwise as the evidence stands now. A submitted
   * period keeps the travel it was submitted with.
   */
  async detail(actor: ActorContext, span: Span) {
    authorize(actor, P.timesheets.periods.read);
    const stored = await this.find(actor.tenantId, span);
    const work =
      stored?.status === 'approved' ? null : await this.work(actor.tenantId, span, stored);
    const worked =
      work?.worked ?? (await this.reviews.worked(actor.tenantId, span.startsOn, span.endsOn));
    const rows = work
      ? await this.rows(actor.tenantId, work)
      : await this.frozen(actor.tenantId, stored as Period, worked);
    const toDecide: ToDecide[] = worked
      .filter(
        (visit): visit is WorkedVisit & { state: ToDecide['state'] } =>
          visit.state === 'needsReview' || visit.state === 'pending',
      )
      .map((visit) => ({
        visitId: visit.visitId,
        date: visit.date,
        startMinute: visit.startMinute,
        endMinute: visit.endMinute,
        clientName: visit.clientName,
        caregiverName: visit.caregiverName,
        state: visit.state,
      }))
      .sort((a, b) => a.date.localeCompare(b.date) || a.startMinute - b.startMinute);
    const mayPay = actor.permissions.includes(P.timesheets.payables.read);
    return {
      ...span,
      id: stored?.id ?? null,
      status: stored?.status ?? ('open' as const),
      version: stored?.version ?? 0,
      submittedAt: stored?.submittedAt
        ? await this.clock.text(actor.tenantId, stored.submittedAt)
        : null,
      approvedAt: stored?.approvedAt
        ? await this.clock.text(actor.tenantId, stored.approvedAt)
        : null,
      rows: rows.map((row) => (mayPay ? row : { ...row, payRateCents: null, payCents: null })),
      unknownDrives: work ? unknownDrives(work, rows) : [],
      toDecide,
      travelReview: stored ? await this.travelReview(actor.tenantId, stored, rows) : null,
    };
  }

  /** The period for a payroll provider: one row per caregiver and engagement, in hours. */
  async csv(actor: ActorContext, span: Span) {
    const period = await this.detail(actor, span);
    const hours = (minutes: number) => (minutes / 60).toFixed(2);
    const money = (cents: number | null) => (cents === null ? '' : (cents / 100).toFixed(2));
    const status = { open: 'Open', submitted: 'Submitted', approved: 'Approved' }[period.status];
    return {
      filename: `timesheet-${span.startsOn}-to-${span.endsOn}.csv`,
      headers: [
        `Caregiver (pay period ${dayText(span.startsOn)} to ${dayText(span.endsOn)}, ${status})`,
        'Engagement',
        'Visits',
        'Scheduled hours',
        'Worked hours',
        'Payable hours',
        'Paid travel hours',
        'Overtime hours (estimate)',
        'Pay rate per hour',
        'Pay',
      ],
      rows: period.rows.map((row) => [
        row.name,
        row.engagement === 'contractor' ? 'Contractor' : 'Employee',
        row.visits,
        hours(row.scheduledMinutes),
        hours(row.actualMinutes),
        hours(row.employeePayableMinutes + row.contractorPayableMinutes),
        hours(row.travelMinutes),
        hours(row.overtimeMinutes),
        money(row.payRateCents),
        money(row.payCents),
      ]),
    };
  }

  /** What a person needs to enter, or to correct, the travel of a period that did not match. */
  private async travelReview(tenantId: string, period: Period, rows: readonly Row[]) {
    const waiting = travelInDoubt(period);
    if (!waiting && period.travelCheck !== 'verified') {
      return null;
    }
    const visits = await this.reviews.worked(tenantId, period.startsOn, period.endsOn);
    const drives = (await this.paidTravel.drives(period.id)).flatMap(({ visitId, minutes }) => {
      const visit = visits.find((item) => item.visitId === visitId);
      return visit?.caregiverId
        ? [
            {
              visitId,
              caregiverId: visit.caregiverId,
              name: rows.find((row) => row.caregiverId === visit.caregiverId)?.name ?? '',
              date: visit.date,
              startMinute: visit.startMinute,
              estimateMinutes: minutes,
              verifiedMinutes: waiting ? null : (period.travelByVisit?.[visitId] ?? null),
            },
          ]
        : [];
    });
    return {
      waiting,
      normalMinutes: waiting ? null : period.normalTravelMinutes,
      drives: drives.sort(
        (a, b) =>
          a.name.localeCompare(b.name) ||
          a.date.localeCompare(b.date) ||
          a.startMinute - b.startMinute,
      ),
    };
  }

  /**
   * Records the travel an approved period was paid for, when the upgrade could not tell. Pay stays
   * as it was, so the drives must add up to the travel paid to each caregiver. What was stored
   * before is kept in the audit entry.
   */
  verifyTravel(
    actor: ActorContext,
    span: Span,
    version: number,
    input: VerifiedTravel,
  ): Promise<Period> {
    return this.records.run(async () => {
      await this.authorizeSensitive(actor, P.timesheets.periods.approve);
      const period = await this.lock(actor.tenantId, span);
      if (
        !(travelInDoubt(period) || period.travelCheck === 'verified') ||
        period.version !== version
      ) {
        throw new ConflictError(
          'CONFLICT',
          'The travel in this pay period doesn’t need checking. Someone may have just changed it, so reload the page.',
        );
      }
      const expected = await this.paidTravel.drives(period.id);
      const entered = new Map(input.drives.map((drive) => [drive.visitId, drive.minutes]));
      if (
        entered.size !== input.drives.length ||
        entered.size !== expected.length ||
        expected.some((drive) => !entered.has(drive.visitId))
      ) {
        throw new ValidationError('Enter the minutes for every drive in this pay period.');
      }
      const values = {
        travelByVisit: Object.fromEntries(entered),
        normalTravelMinutes: input.normalMinutes,
        travelCheck: 'verified' as const,
      };
      const picked = ({
        travelByVisit,
        normalTravelMinutes,
        travelCheck,
      }: typeof values | Period) => ({
        travelByVisit,
        normalTravelMinutes,
        travelCheck,
      });
      const verified = await this.records.change(
        this.periods,
        actor,
        period.id,
        version,
        values,
        (before, after) => ({
          action: 'travelVerified',
          identifiers: { before: picked(before), after: picked(after) },
        }),
      );
      const wrong = (await this.paidTravel.compare(period.id)).filter(
        (item) => item.paidMinutes !== item.calculatedMinutes,
      );
      if (wrong.length > 0) {
        const rates = await this.rates(actor.tenantId);
        const text = wrong.map(({ caregiverId, engagement, paidMinutes, calculatedMinutes }) => {
          const name = rates.find((rate) => rate.caregiverId === caregiverId)?.name ?? 'Unknown';
          return `${name} (${engagement}) was paid ${paidMinutes} min, but the drives add up to ${calculatedMinutes} min`;
        });
        throw new ValidationError(
          `The drives have to add up to the travel that was paid. ${text.join('; ')}.`,
        );
      }
      return verified;
    });
  }

  submit(actor: ActorContext, span: Span): Promise<Period> {
    authorize(actor, P.timesheets.periods.submit);
    return this.records.run(async () => {
      // Holds the agency, so areas and drive times cannot change while the drives are recorded.
      await this.authorizeSensitive(actor, P.timesheets.periods.submit);
      await this.assertPeriod(actor.tenantId, span);
      const { date: today } = await this.clock.now(actor.tenantId);
      if (span.endsOn >= today) {
        throw new ValidationError(
          `This pay period isn't over yet. You can submit it from ${dayText(addDays(span.endsOn, 1))}.`,
        );
      }
      if (await this.find(actor.tenantId, span)) {
        throw new ConflictError('ALREADY_SUBMITTED', 'This pay period has already been submitted.');
      }
      await this.assertNothingToReview(actor.tenantId, span);
      const worked = await this.reviews.worked(actor.tenantId, span.startsOn, span.endsOn);
      const travel = await this.travel(actor.tenantId);
      const legs = incomingTravel(worked.filter(counts), travel);
      return this.records.create(this.periods, actor, {
        ...span,
        status: 'submitted',
        submittedAt: this.records.now(),
        submittedBy: actor.actorId,
        approvedAt: null,
        approvedBy: null,
        travelByVisit: Object.fromEntries(legs),
        normalTravelMinutes: travel.normalMinutes,
        travelCheck: null,
      });
    });
  }

  /** Sends a submitted period back so it can change. */
  reopen(actor: ActorContext, span: Span, version: number): Promise<void> {
    return this.records.run(async () => {
      await this.authorizeSensitive(actor, P.timesheets.periods.approve);
      const period = await this.lock(actor.tenantId, span);
      if (period.status !== 'submitted' || period.version !== version) {
        throw new ConflictError(
          'CONFLICT',
          'Only a submitted pay period can be reopened. Someone may have just changed it, so reload the page.',
        );
      }
      await this.records.remove(this.periods, actor, period.id);
    });
  }

  /**
   * Approves and freezes what is owed. Nothing worked in it can change afterwards. The travel paid
   * is kept with it, also when an older version submitted the period without any.
   */
  approve(actor: ActorContext, span: Span, version: number): Promise<Period> {
    return this.records.run(async () => {
      await this.authorizeSensitive(actor, P.timesheets.periods.approve);
      const period = await this.lock(actor.tenantId, span);
      if (period.status !== 'submitted' || period.version !== version) {
        throw new ConflictError(
          'CONFLICT',
          'Only a submitted pay period can be approved. Someone may have just changed it, so reload the page.',
        );
      }
      await this.assertNothingToReview(actor.tenantId, span);
      const work = await this.work(actor.tenantId, span, period);
      for (const row of await this.rows(actor.tenantId, work)) {
        const engagement =
          row.engagement ?? (row.contractorPayableMinutes > 0 ? 'contractor' : 'employee');
        const payable =
          engagement === 'employee' ? row.employeePayableMinutes : row.contractorPayableMinutes;
        if (payable === 0 && row.travelMinutes === 0 && row.engagement === null) {
          continue;
        }
        await this.lines.store.insert(
          this.records.build<Line>(actor, {
            periodId: period.id,
            caregiverId: row.caregiverId,
            engagement,
            visits: row.visits,
            scheduledMinutes: row.scheduledMinutes,
            actualMinutes: row.actualMinutes,
            payableMinutes: payable,
            travelMinutes: row.travelMinutes,
            payRateCents: row.payRateCents,
            payCents: centsFor(payable + row.travelMinutes, row.payRateCents),
          }),
        );
      }
      return this.records.change(
        this.periods,
        actor,
        period.id,
        period.version,
        {
          status: 'approved',
          approvedAt: this.records.now(),
          approvedBy: actor.actorId,
          travelByVisit: period.travelByVisit ?? Object.fromEntries(work.legs),
          normalTravelMinutes:
            period.normalTravelMinutes ?? (await this.travel(actor.tenantId)).normalMinutes,
          travelCheck: 'matched',
        },
        'approved',
      );
    });
  }

  /** True when a submitted or approved period covers the date: its visits are settled. */
  async isSettled(tenantId: string, date: string): Promise<boolean> {
    const found = await this.periods.store.list(tenantId, {
      between: { field: 'startsOn', to: date },
    });
    return found.some((period) => period.endsOn >= date);
  }

  /**
   * The travel kept with submitted and approved periods, so that invoices bill the same drives. No
   * travel means none may be billed yet: it is in doubt, or was never stored.
   */
  async submittedTravel(tenantId: string, from: string, to: string): Promise<SubmittedTravel[]> {
    const stored = await this.periods.store.list(tenantId, {
      between: { field: 'startsOn', to },
    });
    return stored
      .filter((period) => period.endsOn >= from)
      .map((period) => {
        const { startsOn, endsOn, travelByVisit, normalTravelMinutes: normalMinutes } = period;
        return {
          startsOn,
          endsOn,
          travel:
            travelByVisit && normalMinutes !== null && !travelInDoubt(period)
              ? { legs: new Map(Object.entries(travelByVisit)), normalMinutes }
              : null,
        };
      });
  }

  /** Periods whose travel pay no longer follows areas and drive times. */
  private async keptTravel(tenantId: string): Promise<Span[]> {
    const stored = await this.periods.store.list(tenantId);
    return stored.filter((period) => period.status === 'approved' || period.travelByVisit);
  }

  /**
   * Visits on these dates whose travel pay still follows areas and drive times, and whose drive
   * starts or ends at one of these addresses. A visit waiting for a decision may yet be paid, so
   * it counts; one that hasn't begun does not, and nor does a drive nobody could estimate anyway.
   */
  async openDrives(
    tenantId: string,
    locationIds: ReadonlySet<string>,
    dates: readonly string[],
  ): Promise<string[]> {
    const kept = await this.keptTravel(tenantId);
    const open = new Set(
      dates.filter((date) => !kept.some((span) => date >= span.startsOn && date <= span.endsOn)),
    );
    const [from, to] = [[...open].sort()[0], [...open].sort().at(-1)];
    if (!from || !to) {
      return [];
    }
    const paid = (await this.reviews.worked(tenantId, from, to)).filter(
      (visit) =>
        open.has(visit.date) &&
        (visit.state === 'pending'
          ? visit.status !== 'scheduled'
          : visit.state === 'needsReview' || counts(visit)),
    );
    const travel = await this.travel(tenantId);
    const elsewhere = {
      ...travel,
      areaOf: (id: string) => (locationIds.has(id) ? null : travel.areaOf(id)),
    };
    const without = incomingTravel(paid, elsewhere);
    return [...incomingTravel(paid, travel)]
      .filter(([visitId, minutes]) => minutes !== null && without.get(visitId) === null)
      .map(([visitId]) => visitId);
  }

  /** A submitted period keeps the drives it was submitted with; otherwise they are today's. */
  private async work(tenantId: string, span: Span, stored?: Period | null): Promise<Work> {
    const worked = await this.reviews.worked(tenantId, span.startsOn, span.endsOn);
    const legs = stored?.travelByVisit
      ? new Map(Object.entries(stored.travelByVisit))
      : incomingTravel(worked.filter(counts), await this.travel(tenantId));
    return { worked, legs };
  }

  private async rows(tenantId: string, { worked, legs }: Work): Promise<Row[]> {
    const rates = await this.rates(tenantId);
    const rows = new Map<string, Row>();
    for (const visit of worked.filter(
      (item): item is WorkedVisit & { caregiverId: string } => item.caregiverId !== null,
    )) {
      const person = rates.filter((rate) => rate.caregiverId === visit.caregiverId);
      const activeEngagement =
        person.find(
          (rate) =>
            rate.startsOn <= visit.date && (rate.endsOn === null || rate.endsOn >= visit.date),
        ) ?? null;
      const settled = visit.state === 'clean' || visit.state === 'reviewed';
      const minutes = settled ? (visit.actualMinutes ?? 0) : 0;
      // Who the visit was booked as decides which pay it counts towards.
      const as = visit.assignedAs ?? activeEngagement?.type ?? 'employee';
      const engagement =
        person.find(
          (rate) =>
            rate.type === as &&
            rate.startsOn <= visit.date &&
            (rate.endsOn === null || rate.endsOn >= visit.date),
        ) ?? activeEngagement;
      const key = `${visit.caregiverId}:${as}`;
      const row = rows.get(key) ?? {
        caregiverId: visit.caregiverId,
        name: person[0]?.name ?? '',
        engagement: null,
        visits: 0,
        scheduledMinutes: 0,
        actualMinutes: 0,
        needsReview: 0,
        pending: 0,
        employeePayableMinutes: 0,
        contractorPayableMinutes: 0,
        travelMinutes: 0,
        payRateCents: null,
        payCents: null,
        overtimeMinutes: 0,
      };
      row.visits += 1;
      row.travelMinutes += counts(visit) ? (legs.get(visit.visitId) ?? 0) : 0;
      row.scheduledMinutes += visit.scheduledMinutes;
      row.actualMinutes += minutes;
      row.needsReview += visit.state === 'needsReview' ? 1 : 0;
      row.pending += visit.state === 'pending' ? 1 : 0;
      row[as === 'employee' ? 'employeePayableMinutes' : 'contractorPayableMinutes'] += minutes;
      row.engagement = engagement?.type ?? visit.assignedAs ?? row.engagement;
      row.payRateCents = engagement?.payRateCents ?? row.payRateCents;
      rows.set(key, row);
    }
    const overtime = overtimeByCaregiver(worked);
    return [...rows.values()]
      .map((row) => ({
        ...row,
        overtimeMinutes: row.engagement === 'employee' ? (overtime.get(row.caregiverId) ?? 0) : 0,
        payCents: centsFor(
          row.employeePayableMinutes + row.contractorPayableMinutes + row.travelMinutes,
          row.payRateCents,
        ),
      }))
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name) || (a.engagement ?? '').localeCompare(b.engagement ?? ''),
      );
  }

  private async frozen(
    tenantId: string,
    period: Period,
    worked: readonly WorkedVisit[],
  ): Promise<Row[]> {
    const lines = await this.lines.store.list(tenantId, { where: { periodId: period.id } });
    const rates = await this.rates(tenantId);
    const overtime = overtimeByCaregiver(worked);
    return lines
      .map((line) => ({
        caregiverId: line.caregiverId,
        name: rates.find((rate) => rate.caregiverId === line.caregiverId)?.name ?? '',
        engagement: line.engagement,
        visits: line.visits,
        scheduledMinutes: line.scheduledMinutes,
        actualMinutes: line.actualMinutes,
        needsReview: 0,
        pending: 0,
        employeePayableMinutes: line.engagement === 'employee' ? line.payableMinutes : 0,
        contractorPayableMinutes: line.engagement === 'contractor' ? line.payableMinutes : 0,
        travelMinutes: line.travelMinutes,
        payRateCents: line.payRateCents,
        payCents: line.payCents,
        overtimeMinutes: line.engagement === 'employee' ? (overtime.get(line.caregiverId) ?? 0) : 0,
      }))
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name) || (a.engagement ?? '').localeCompare(b.engagement ?? ''),
      );
  }

  private async assertNothingToReview(tenantId: string, span: Span): Promise<void> {
    const worked = await this.reviews.worked(tenantId, span.startsOn, span.endsOn);
    const open = worked.filter(
      (visit) => visit.state === 'needsReview' || visit.state === 'pending',
    );
    if (open.length > 0) {
      throw new ConflictError(
        'VISITS_TO_REVIEW',
        `${open.length === 1 ? 'One visit' : `${open.length} visits`} in this period ${open.length === 1 ? 'still needs' : 'still need'} a decision. Sort ${open.length === 1 ? 'it' : 'them'} out on the Visits page, then submit.`,
      );
    }
  }

  private async assertPeriod(tenantId: string, span: Span): Promise<void> {
    const { kind, anchor } = await this.settings(tenantId);
    const expected = periodOf(span.startsOn, kind, anchor);
    if (expected.startsOn !== span.startsOn || expected.endsOn !== span.endsOn) {
      throw new ValidationError(
        'These dates don’t match your pay periods. Check the pay period setting.',
      );
    }
  }

  private async find(tenantId: string, span: Span): Promise<Period | null> {
    const [found] = await this.periods.store.list(tenantId, {
      where: { startsOn: span.startsOn, endsOn: span.endsOn },
    });
    return found ?? null;
  }

  private async lock(tenantId: string, span: Span): Promise<Period> {
    const found = await this.find(tenantId, span);
    const period = found ? await this.periods.store.lock(tenantId, found.id) : null;
    if (!period) {
      throw new NotFoundError('Timesheet period', span.startsOn);
    }
    return period;
  }
}
