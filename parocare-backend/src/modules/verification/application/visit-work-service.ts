import type { CaregiverLookup, ClientLookup } from '../../../shared/application/ports.js';
import { authorize, type Kind, type Records } from '../../../shared/application/records.js';
import { Permission as P } from '../../../shared/auth/permissions.js';
import { addDays, MINUTES_PER_DAY } from '../../../shared/eligibility/dates.js';
import { INVALID_DURATION } from '../../../shared/eligibility/policy.js';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../../../shared/errors/domain-error.js';
import type { ActorContext } from '../../../shared/http/actor.js';
import type { StaffDirectory } from '../../../shared/notifications/ports.js';
import type { AgencyClock, AgencyTime } from '../../../shared/time/agency-clock.js';
import { elapsedMinutes } from '../../../shared/time/zoned.js';
import type { SchedulingService } from '../../scheduling/application/scheduling-service.js';
import { engagementOn } from '../../scheduling/application/board.js';
import { isOver, type Visit } from '../../scheduling/domain/visit.js';
import type { ClockEvent, VisitNote } from '../domain/clock-event.js';

export type ClockView = { type: 'in' | 'out'; at: string };

export type OwnVisit = {
  id: string;
  date: string;
  startMinute: number;
  endMinute: number;
  status: Visit['status'];
  service: string | null;
  clientName: string;
  address: string;
  /** Approved time off covers this visit's date, so the office is finding cover. */
  timeOff: boolean;
};

export type OwnVisitDetail = OwnVisit & {
  instructions: string | null;
  /** How to get in. Shown only until the visit is done. */
  accessNotes: string | null;
  /** The client's health details. Shown only until the visit is done. */
  allergies: string | null;
  medicalNotes: string | null;
  carePlan: string | null;
  clock: ClockView[];
  notes: Array<{ id: string; body: string; at: string }>;
  canClockIn: boolean;
  canClockOut: boolean;
  /** The agency checks this employee's location, so the app asks the phone for it first. */
  askLocation: boolean;
};

/** Where the phone said it was, as the browser gives it. */
export type Position = { latitude: number; longitude: number; accuracyMeters: number | null };

export type LocationCheck = (
  tenantId: string,
) => Promise<{ enabled: boolean; radiusMeters: number }>;

/** Metres between two points on the earth, near enough for a few hundred metres. */
export function metresBetween(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.sqrt(h)));
}

/** Days after the visit during which a forgotten clock-out may still be recorded. */
const CLOCK_OUT_GRACE_DAYS = 1;

/** A caregiver's own schedule, clock and notes. No location is ever recorded. */
export class VisitWorkService {
  constructor(
    private readonly clocks: Kind<ClockEvent>,
    private readonly notes: Kind<VisitNote>,
    private readonly scheduling: SchedulingService,
    private readonly caregivers: CaregiverLookup,
    private readonly clients: ClientLookup,
    private readonly records: Records,
    private readonly clock: AgencyClock,
    private readonly staff: () => StaffDirectory,
    private readonly locationCheck: LocationCheck = async () => ({
      enabled: false,
      radiusMeters: 200,
    }),
  ) {}

  /** The caregiver behind the signed-in account, from the account alone. */
  async self(actor: ActorContext): Promise<{ id: string; name: string }> {
    const person = await this.caregivers.findByUser(actor.tenantId, actor.actorId);
    if (!person?.active) {
      throw new ConflictError(
        'NO_CAREGIVER_RECORD',
        person
          ? 'Your caregiver profile is not active. Ask your agency office to check its status.'
          : 'Ask your agency office to link your sign-in account to your caregiver profile.',
      );
    }
    return person;
  }

  async schedule(actor: ActorContext, from: string | null) {
    authorize(actor, P.selfService.schedule.read);
    const me = await this.self(actor);
    const { date: today } = await this.clock.now(actor.tenantId);
    const start = from ?? today;
    const visits = await this.scheduling.ownVisits(
      actor.tenantId,
      me.id,
      start,
      addDays(start, 13),
    );
    return { name: me.name, today, from: start, visits: await this.brief(actor.tenantId, visits) };
  }

  async visit(actor: ActorContext, id: string): Promise<OwnVisitDetail> {
    authorize(actor, P.selfService.schedule.read);
    const me = await this.self(actor);
    return this.detail(actor, await this.own(actor, me.id, id));
  }

  /** Safe to repeat: a second press, or a retry after a lost reply, changes nothing. */
  clockIn(
    actor: ActorContext,
    id: string,
    position: Position | null = null,
  ): Promise<OwnVisitDetail> {
    return this.press(actor, id, 'in', null, position);
  }

  /** A reason for leaving before the scheduled end is kept as a note on the visit. */
  clockOut(
    actor: ActorContext,
    id: string,
    reason: string | null = null,
    position: Position | null = null,
  ): Promise<OwnVisitDetail> {
    return this.press(actor, id, 'out', reason?.trim() || null, position);
  }

  async addNote(actor: ActorContext, id: string, body: string): Promise<OwnVisitDetail> {
    authorize(actor, P.selfService.notes.create);
    const me = await this.self(actor);
    const visit = await this.own(actor, me.id, id);
    if (visit.status === 'scheduled') {
      const { date } = await this.clock.now(actor.tenantId);
      if (date < visit.date) {
        throw new ValidationError('Notes can be added from the day of the visit');
      }
    }
    await this.records.create(this.notes, actor, { visitId: id, caregiverId: me.id, body });
    return this.detail(actor, visit);
  }

  /** For the office: what was scheduled stays beside what happened. */
  async evidence(actor: ActorContext, visitId: string) {
    authorize(actor, P.verification.clock.read);
    if (!(await this.scheduling.find(actor.tenantId, visitId))) {
      throw new NotFoundError('Visit', visitId);
    }
    const events = await this.events(actor.tenantId, visitId);
    const notes = actor.permissions.includes(P.verification.notes.read)
      ? await this.noteViews(actor.tenantId, visitId)
      : [];
    return {
      clock: await Promise.all(
        events.map(async (event) => ({
          type: event.type,
          at: await this.clock.text(actor.tenantId, event.occurredAt),
          scheduledDate: event.scheduledDate,
          scheduledStartMinute: event.scheduledStartMinute,
          scheduledEndMinute: event.scheduledEndMinute,
          location: event.locationStatus
            ? {
                status: event.locationStatus,
                distanceMeters: event.distanceMeters ?? null,
                accuracyMeters: event.accuracyMeters ?? null,
              }
            : null,
        })),
      ),
      actualMinutes: this.actualMinutes(events),
      notes,
    };
  }

  private press(
    actor: ActorContext,
    id: string,
    type: 'in' | 'out',
    earlyReason: string | null = null,
    position: Position | null = null,
  ): Promise<OwnVisitDetail> {
    authorize(actor, P.selfService.visits.clock);
    return this.records.run(async () => {
      const me = await this.self(actor);
      await this.own(actor, me.id, id);
      const visit = await this.scheduling.lockVisit(actor.tenantId, id);
      // A queued press must still belong to the active account after the visit
      // lock is acquired. Keep the profile and account stable through the write.
      if (
        visit.caregiverId !== me.id ||
        !(await this.caregivers.lock(actor.tenantId, me.id)) ||
        (await this.self(actor)).id !== me.id ||
        !(await this.staff().holds(actor.tenantId, actor.actorId, P.selfService.visits.clock))
      ) {
        throw new NotFoundError('Visit', id);
      }
      const events = await this.events(actor.tenantId, id);
      if (events.some((event) => event.type === type)) {
        return this.detail(actor, visit);
      }
      const now = await this.clock.snapshot(actor.tenantId);
      const reason = type === 'in' ? this.whyNotIn(visit, now) : this.whyNotOut(visit, now.date);
      if (reason) {
        throw new ValidationError(reason);
      }
      if (type === 'out' && earlyReason) {
        // The office sees an early finish anyway; the caregiver's reason goes with it.
        await this.records.create(this.notes, actor, {
          visitId: id,
          caregiverId: me.id,
          body: `Left early: ${earlyReason}`.slice(0, 5000),
        });
      }
      await this.records.create(this.clocks, actor, {
        visitId: id,
        caregiverId: me.id,
        type,
        occurredAt: now.instant,
        scheduledDate: visit.date,
        scheduledStartMinute: visit.startMinute,
        scheduledEndMinute: visit.endMinute,
        ...(await this.place(actor.tenantId, visit, me.id, position)),
      });
      await this.scheduling.progress(actor, id, type === 'in' ? 'in_progress' : 'completed');
      return this.detail(actor, await this.scheduling.lockVisit(actor.tenantId, id));
    });
  }

  private whyNotIn(visit: Visit, now: AgencyTime): string | null {
    if (visit.status !== 'scheduled') {
      return `This visit is ${visit.status.replace('_', ' ')}`;
    }
    if (now.date < visit.date) {
      return 'You can clock in on the day of the visit';
    }
    // A legacy visit or a timezone change can leave a non-positive interval.
    if (elapsedMinutes(now.timezone, visit) <= 0) {
      return INVALID_DURATION;
    }
    if (isOver(visit, now)) {
      return 'This visit is over. Ask the office to record your time.';
    }
    return null;
  }

  private whyNotOut(visit: Visit, today: string): string | null {
    if (visit.status !== 'in_progress') {
      return 'Clock in first';
    }
    const lastDay = addDays(visit.date, Math.floor((visit.endMinute - 1) / MINUTES_PER_DAY));
    if (today > addDays(lastDay, CLOCK_OUT_GRACE_DAYS)) {
      return 'It is too late to clock out. Ask the office to record your time.';
    }
    return null;
  }

  /** Anything not published to this caregiver does not exist for them. */
  private async own(actor: ActorContext, caregiverId: string, id: string): Promise<Visit> {
    const visit = await this.scheduling.find(actor.tenantId, id);
    if (
      !visit ||
      visit.caregiverId !== caregiverId ||
      !visit.publishedAt ||
      visit.status === 'cancelled'
    ) {
      throw new NotFoundError('Visit', id);
    }
    return visit;
  }

  private async brief(tenantId: string, visits: readonly Visit[]): Promise<OwnVisit[]> {
    const views = await this.scheduling.views(tenantId, visits, null);
    const people = [...new Set(visits.flatMap((visit) => visit.caregiverId ?? []))];
    const facts = people.length > 0 ? await this.caregivers.facts(tenantId, people) : [];
    const away = new Map(facts.map((person) => [person.id, person.approvedTimeOff]));
    const caregiverOf = new Map(visits.map((visit) => [visit.id, visit.caregiverId]));
    const onTimeOff = (id: string, date: string) =>
      (away.get(caregiverOf.get(id) ?? '') ?? []).some(
        (off) => off.startsOn <= date && date <= off.endsOn,
      );
    return views.map((visit) => ({
      id: visit.id,
      date: visit.date,
      startMinute: visit.startMinute,
      endMinute: visit.endMinute,
      status: visit.status,
      service: visit.service,
      clientName: visit.clientName,
      address: visit.address,
      timeOff: visit.status === 'scheduled' && onTimeOff(visit.id, visit.date),
    }));
  }

  /** Whether this press is checked: only employees, and only where the agency turned it on. */
  private async checked(tenantId: string, visit: Visit, caregiverId: string) {
    const check = await this.locationCheck(tenantId);
    if (!check.enabled) return null;
    const [person] = await this.caregivers.facts(tenantId, [caregiverId]);
    return person && engagementOn(person, visit.date) === 'employee' ? check : null;
  }

  /** What is kept of the phone's position. Nothing at all for contractors or when the check is off. */
  private async place(
    tenantId: string,
    visit: Visit,
    caregiverId: string,
    position: Position | null,
  ) {
    const check = await this.checked(tenantId, visit, caregiverId);
    if (!check) return {};
    if (!position) return { locationStatus: 'missing' as const };
    const [pin] = await this.clients.locations(tenantId, [visit.locationId]);
    const kept = {
      latitude: position.latitude,
      longitude: position.longitude,
      accuracyMeters: position.accuracyMeters === null ? null : Math.round(position.accuracyMeters),
    };
    if (pin?.latitude == null || pin.longitude == null) {
      return { ...kept, locationStatus: 'unpinned' as const };
    }
    const distance = metresBetween(position, { latitude: pin.latitude, longitude: pin.longitude });
    // A weak fix gets the benefit of the doubt, up to 100 m more.
    const allowed = check.radiusMeters + Math.min(kept.accuracyMeters ?? 0, 100);
    return {
      ...kept,
      distanceMeters: distance,
      locationStatus: distance <= allowed ? ('inside' as const) : ('outside' as const),
    };
  }

  private async detail(actor: ActorContext, visit: Visit): Promise<OwnVisitDetail> {
    const [brief] = await this.brief(actor.tenantId, [visit]);
    const events = await this.events(actor.tenantId, visit.id);
    const now = await this.clock.snapshot(actor.tenantId);
    const current =
      visit.status === 'in_progress' || (visit.status === 'scheduled' && !isOver(visit, now));
    const [place] = current
      ? await this.clients.locations(actor.tenantId, [visit.locationId])
      : [undefined];
    const [client] = current ? await this.clients.facts(actor.tenantId, [visit.clientId]) : [];
    return {
      ...(brief as OwnVisit),
      instructions: visit.instructions,
      accessNotes: place?.accessNotes ?? null,
      allergies: client?.health.allergies ?? null,
      medicalNotes: client?.health.medicalNotes ?? null,
      carePlan: client?.health.carePlan ?? null,
      clock: await Promise.all(
        events.map(async (event) => ({
          type: event.type,
          at: await this.clock.text(actor.tenantId, event.occurredAt),
        })),
      ),
      notes: await this.noteViews(actor.tenantId, visit.id),
      canClockIn: this.whyNotIn(visit, now) === null,
      canClockOut: this.whyNotOut(visit, now.date) === null,
      askLocation:
        visit.caregiverId !== null &&
        visit.status !== 'completed' &&
        (await this.checked(actor.tenantId, visit, visit.caregiverId)) !== null,
    };
  }

  private events(tenantId: string, visitId: string): Promise<ClockEvent[]> {
    return this.clocks.store.list(tenantId, { where: { visitId }, orderBy: 'occurredAt' });
  }

  private async noteViews(tenantId: string, visitId: string) {
    const notes = await this.notes.store.list(tenantId, { where: { visitId } });
    return Promise.all(
      notes.map(async (note) => ({
        id: note.id,
        body: note.body,
        at: await this.clock.text(tenantId, note.createdAt),
      })),
    );
  }

  private actualMinutes(events: readonly ClockEvent[]): number | null {
    const start = events.find((event) => event.type === 'in');
    const end = events.find((event) => event.type === 'out');
    return start && end
      ? Math.round((end.occurredAt.getTime() - start.occurredAt.getTime()) / 60_000)
      : null;
  }
}
