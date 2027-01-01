import { and, eq, isNull, notInArray } from 'drizzle-orm';

import { LOGIN_LOCK } from '../config/constants.js';
import { agenciesTable } from '../database/agencies.table.js';
import { DrizzleAuditLog } from '../database/drizzle-audit-log.js';
import { DrizzleOutbox } from '../database/drizzle-outbox.js';
import type { DatabaseContext } from '../database/transaction.js';
import { createAgencyModule } from '../modules/agency/agency.module.js';
import type { Caregiver, CredentialType } from '../modules/caregivers/domain/caregiver.js';
import { caregiversTable } from '../modules/caregivers/infrastructure/tables.js';
import type { ClientStatus } from '../modules/clients/domain/client.js';
import { clientsTable } from '../modules/clients/infrastructure/tables.js';
import { createIdentityModule, type IdentityModule } from '../modules/identity/identity.module.js';
import { userRolesTable, usersTable } from '../modules/identity/infrastructure/tables.js';
import { DELIVERY_REQUESTED } from '../modules/notifications/application/dispatcher.js';
import { emailDeliveriesTable } from '../modules/notifications/infrastructure/tables.js';
import { createNotificationsModule } from '../modules/notifications/notifications.module.js';
import { createOperations } from '../modules/operations.js';
import type { Visit } from '../modules/scheduling/domain/visit.js';
import { visitsTable } from '../modules/scheduling/infrastructure/tables.js';
import { JwtAccessTokens } from '../shared/auth/jwt-token.js';
import type { PasswordHasher } from '../shared/auth/password-hasher.js';
import type { Clock } from '../shared/clock/clock.js';
import { addDays, MINUTES_PER_DAY, weekStart } from '../shared/eligibility/dates.js';
import type { ActorContext } from '../shared/http/actor.js';
import { SystemIdGenerator } from '../shared/ids/id-generator.js';
import type { Logger } from '../shared/logging/logger.js';
import type { Mail, Mailer } from '../shared/mail/mailer.js';
import type { DomainEvent, Outbox } from '../shared/outbox/outbox.js';

export type SeedOptions = {
  now: Date;
  agencyName: string;
  ownerEmail: string;
  /** For every account the seed creates. Existing passwords are never touched. */
  password: string;
  /** The address for a sample person, for example name => `${name}@example.com`. */
  emailFor: (name: string) => string;
  passwords: PasswordHasher;
};

export type SeedResult = {
  agencyId: string;
  createdAgency: boolean;
  logins: Array<{ who: string; email: string; password: string }>;
  clients: number;
  caregivers: number;
  visits: number;
  reusedClients: string[];
  linkedAccount: string | null;
};

/** Moves through the past two weeks as the seed plays them out. */
class StoryClock implements Clock {
  constructor(private current: Date) {}

  now(): Date {
    return this.current;
  }

  set(instant: Date): void {
    this.current = instant;
  }
}

/** Keeps mail in memory. Nothing is ever sent. */
class MemoryMailer implements Mailer {
  private readonly sent: Mail[] = [];

  async send(mail: Mail): Promise<void> {
    this.sent.push(mail);
  }

  tokenFor(address: string): string {
    const mail = this.sent.filter((item) => item.to === address).at(-1);
    const token = mail?.text.match(/#token=([\w-]+)/)?.[1];
    if (!token) {
      throw new Error(`No invitation was written for ${address}`);
    }
    return token;
  }
}

/** Holds back requests to send mail, so a running API never sees them. Timers pass through. */
class SeedOutbox implements Outbox {
  private held: string[] = [];

  constructor(private readonly real: Outbox) {}

  async publish(event: DomainEvent): Promise<void> {
    if (event.type === DELIVERY_REQUESTED) {
      this.held.push(String(event.payload.deliveryId));
    } else {
      await this.real.publish(event);
    }
  }

  async deliver(send: (id: string) => Promise<void>): Promise<void> {
    for (let id = this.held.shift(); id; id = this.held.shift()) {
      await send(id);
    }
  }
}

const silent: Logger = { info: () => undefined, error: () => undefined };
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
  weekday,
  startMinute: 0,
  endMinute: MINUTES_PER_DAY,
}));
const WEEKDAYS = [1, 2, 3, 4, 5].map((weekday) => ({
  weekday,
  startMinute: 420,
  endMinute: 1140,
}));
/** Caregivers recorded as male; everyone else is female in the sample. */
const MEN = new Set(['Noah Kim', 'Daniel Reyes', 'Omar Haddad', 'Sam Okafor', 'Tom Baker']);

type SampleAddress = { line: string; city: string; postalCode: string };

function vancouver(line: string, postalCode: string): SampleAddress {
  return { line, city: 'Vancouver', postalCode };
}

const NOTES = [
  'Arrived on time, routine completed.',
  'Ate well at lunch. In good spirits.',
  'A little tired today; rested most of the visit.',
  'Short walk to the park and back.',
];

/**
 * Fills one agency with sample records through the real services, so every rule applies.
 * All of it commits together or not at all.
 */
export function seedDemo(database: DatabaseContext, options: SeedOptions): Promise<SeedResult> {
  return database.run(() => seed(database, options));
}

async function seed(database: DatabaseContext, options: SeedOptions): Promise<SeedResult> {
  const { now, password } = options;
  const clock = new StoryClock(now);
  const ids = new SystemIdGenerator();
  const mailer = new MemoryMailer();
  const outbox = new SeedOutbox(new DrizzleOutbox(database, ids));
  const audit = new DrizzleAuditLog(database, ids);
  const accessTokens = new JwtAccessTokens(ids.uuid() + ids.uuid(), '5m');
  const webAppUrl = 'http://localhost:3001';
  const agency = createAgencyModule({
    database,
    clock,
    audit,
    authorizeSensitive: (actor, permission) =>
      identity.accounts.authorizeSensitive(actor, permission),
  });
  const notifications = createNotificationsModule({
    database,
    outbox,
    mailer,
    replyTo: agency.replyTo,
    webAppUrl,
    directory: () => identity.directory,
    caregivers: () => operations.caregivers.lookup,
    clock,
    ids,
    logger: silent,
    audit,
  });
  const operations = createOperations({
    database,
    clock,
    ids,
    audit,
    outbox,
    notifier: notifications.dispatcher,
    agency,
    identity: () => identity,
  });
  const identity: IdentityModule = createIdentityModule({
    database,
    passwords: options.passwords,
    accessTokens,
    mail: notifications.dispatcher,
    mailer,
    notifier: notifications.dispatcher,
    outbox,
    clock,
    ids,
    logger: silent,
    audit,
    webAppUrl,
    loginLock: LOGIN_LOCK,
  });
  for (const [kind, composer] of identity.emailComposers) {
    notifications.sender.register(kind, composer);
  }
  const { clients } = operations.clients;
  const { caregivers } = operations.caregivers;
  const { scheduling } = operations.scheduling;
  const { coverage } = operations.coverage;
  const { areas } = operations.areas;
  const { skills } = operations.skills;
  const { work } = operations.verification;
  const db = () => database.current();
  const deliver = () => outbox.deliver((id) => notifications.sender.send(id));

  // --- the agency and who is already in it
  const ownerEmail = options.ownerEmail.trim().toLowerCase();
  const logins: SeedResult['logins'] = [];
  let [owner] = await db().select().from(usersTable).where(eq(usersTable.email, ownerEmail));
  const createdAgency = !owner;
  if (!owner) {
    await identity.provisioning.createAgency({
      agencyName: options.agencyName,
      ownerEmail,
      ownerName: 'Alex Owner',
      password,
    });
    [owner] = await db().select().from(usersTable).where(eq(usersTable.email, ownerEmail));
    logins.push({ who: 'Owner', email: ownerEmail, password });
  }
  if (!owner) {
    throw new Error('The owner account could not be found');
  }
  const tenantId = owner.tenantId;
  // Two seeds at once would otherwise both find the agency empty.
  await db().select().from(agenciesTable).where(eq(agenciesTable.id, tenantId)).for('update');
  const already = await db()
    .select()
    .from(caregiversTable)
    .where(eq(caregiversTable.tenantId, tenantId));
  if (already.length > 0) {
    throw new Error('This agency already has caregivers, so it was left alone');
  }
  const oldDeliveries = (
    await db()
      .select()
      .from(emailDeliveriesTable)
      .where(eq(emailDeliveriesTable.tenantId, tenantId))
  ).map((item) => item.id);
  const existingClients = await db()
    .select()
    .from(clientsTable)
    .where(and(eq(clientsTable.tenantId, tenantId), isNull(clientsTable.deletedAt)));

  const actorFor = async (userId: string): Promise<ActorContext> => {
    // The trusted CLI has no browser session. Resolve the active member directly.
    const profile = await identity.auth.profile(userId);
    if (profile.tenantId !== tenantId) throw new Error('Account belongs to another agency');
    return {
      actorId: userId,
      tenantId,
      roles: profile.roles,
      permissions: profile.permissions,
      requestId: 'seed',
    };
  };
  const office = await actorFor(owner.id);
  if (!office.roles.includes('owner')) {
    throw new Error(`${ownerEmail} is not an owner`);
  }
  const today = (await agency.clock.now(tenantId)).date;
  const minute = (await agency.clock.now(tenantId)).minute;
  const monday = weekStart(today);
  const start = addDays(monday, -14);
  const day = (offset: number) => addDays(today, offset);
  const at = async (date: string, minutes: number) =>
    clock.set(await agency.clock.toInstant(tenantId, { date, minute: minutes }));
  await at(addDays(start, -1), 600);

  if (createdAgency) {
    for (const role of ['admin', 'scheduler'] as const) {
      const email = options.emailFor(role);
      await identity.accounts.invite(office, {
        email,
        name: role === 'admin' ? 'Sam Admin' : 'Jordan Lee',
        roles: [role],
        extraPermissions: [],
      });
      await deliver();
      await identity.auth.activate(
        {
          token: mailer.tokenFor(email),
          name: role === 'admin' ? 'Sam Admin' : 'Jordan Lee',
          password,
        },
        'seed',
      );
      logins.push({ who: role === 'admin' ? 'Admin' : 'Scheduler', email, password });
    }
  }

  // --- areas: nearby neighbourhoods, and the usual drive between them
  const west = await areas.add(office, 'West Side', ['V6H', 'V6J', 'V6K', 'V6R']);
  const downtown = await areas.add(office, 'Downtown', ['V6B', 'V6E', 'V6G', 'V6Z']);
  const east = await areas.add(office, 'East Side', ['V5L', 'V5N', 'V5T', 'V5V']);
  const newWest = await areas.add(office, 'New Westminster', ['V3L', 'V3M']);
  const richmond = await areas.add(office, 'Richmond', ['V6X', 'V6Y', 'V7A', 'V7C', 'V7E']);
  for (const [from, to, minutes] of [
    [downtown, richmond, 30],
    [west, richmond, 25],
    [west, downtown, 15],
    [downtown, east, 15],
    [west, east, 30],
    [west, newWest, 45],
    [downtown, newWest, 40],
    [east, newWest, 30],
  ] as const) {
    await areas.setTravel(office, { fromAreaId: from.id, toAreaId: to.id, minutes });
  }
  const areaCycle = [[west.id, downtown.id], [downtown.id], [east.id, downtown.id]];

  // --- credentials and caregivers
  const types = new Map<string, CredentialType>();
  for (const [name, mandatory] of [
    ['First Aid', true],
    ['Criminal record check', true],
    ['CPR', false],
  ] as const) {
    types.set(name, await caregivers.addCredentialType(office, { name, mandatory }));
  }
  const typeId = (name: string) => (types.get(name) as CredentialType).id;
  for (const name of [
    'Companionship',
    'Dementia care',
    'Lifting',
    'Meal preparation',
    'Personal care',
  ]) {
    // An agency that is already in use may have some of them.
    if ((await skills.unknown(tenantId, [name])).length > 0) {
      await skills.add(office, name);
    }
  }
  const people = new Map<string, Caregiver>();
  const actors = new Map<string, ActorContext>();
  const person = (name: string) => people.get(name) as Caregiver;
  const actor = (name: string) => actors.get(name) as ActorContext;

  type PersonOptions = {
    kind?: 'employee' | 'contractor';
    login?: string;
    skills?: string[];
    hours?: number;
    firstAidUntil?: string | null;
    weekly?: typeof EVERY_DAY;
  };
  const addPerson = async (name: string, o: PersonOptions, accountId?: string, email?: string) => {
    const address = email ?? (o.login ? options.emailFor(o.login) : null);
    let added = await caregivers.create(office, {
      name,
      email: address,
      phone: `604-555-01${10 + people.size}`,
      status: 'active',
      skills: o.skills ?? [],
      preferredWeeklyMinutes: (o.hours ?? 30) * 60,
      serviceAreas: people.size % 2 === 0 ? ['Vancouver', 'Burnaby'] : ['Vancouver', 'Richmond'],
      workPreferences: people.size % 3 === 0 ? 'Prefers mornings; no overnight visits' : null,
      gender: MEN.has(name) ? 'male' : 'female',
      petAllergy: people.size === 1,
      smokeFreeOnly: false,
      areaIds: areaCycle[people.size % 3] as string[],
    });
    if (o.kind) {
      await caregivers.addEngagement(office, added.id, {
        type: o.kind,
        startsOn: addDays(start, -300),
        endsOn: null,
        // Pay is agreed per agency; samples leave it blank.
        payRateCents: null,
      });
    }
    if (o.firstAidUntil !== null) {
      for (const [type, expiresOn] of [
        ['First Aid', o.firstAidUntil ?? day(400)],
        ['Criminal record check', day(500)],
        ['CPR', day(300)],
      ] as const) {
        await caregivers.addCredential(office, added.id, {
          credentialTypeId: typeId(type),
          reference: null,
          issuedOn: addDays(start, -300),
          expiresOn,
        });
      }
    }
    if (o.weekly !== undefined) {
      await caregivers.saveAvailability(office, added.id, {
        weekly: o.weekly,
        exceptions: [],
        version: 0,
      });
    }
    if (accountId) {
      added = await caregivers.linkAccount(office, added.id, {
        userId: accountId,
        version: added.version,
      });
    } else if (o.login && address) {
      added = await caregivers.inviteToSignIn(office, added.id, added.version);
      await deliver();
      await identity.auth.activate({ token: mailer.tokenFor(address), name, password }, 'seed');
      logins.push({
        who: `${name} (${o.kind ?? 'caregiver'})`,
        email: address,
        password,
      });
    }
    people.set(name, added);
    if (added.userId) {
      actors.set(name, await actorFor(added.userId));
    }
  };

  const [spare] = await db()
    .select({ id: usersTable.id, name: usersTable.name, email: usersTable.email })
    .from(usersTable)
    .innerJoin(userRolesTable, eq(userRolesTable.userId, usersTable.id))
    .where(
      and(
        eq(usersTable.tenantId, tenantId),
        eq(usersTable.status, 'active'),
        eq(userRolesTable.role, 'caregiver'),
      ),
    );
  const lead = spare?.name ?? 'Cara Giver';
  await addPerson(
    lead,
    { kind: 'employee', login: 'cara', skills: ['Dementia care'], hours: 37.5, weekly: EVERY_DAY },
    spare?.id,
    spare?.email,
  );
  await addPerson('Asha Patel', {
    kind: 'employee',
    login: 'asha',
    skills: ['Personal care'],
    hours: 37.5,
    weekly: EVERY_DAY,
  });
  await addPerson('Noah Kim', {
    kind: 'employee',
    login: 'noah',
    skills: ['Lifting'],
    weekly: EVERY_DAY,
    firstAidUntil: day(10),
  });
  await addPerson('Grace Liu', {
    kind: 'employee',
    login: 'grace',
    skills: ['Meal preparation'],
    hours: 24,
    weekly: WEEKDAYS,
  });
  await addPerson('Daniel Reyes', {
    kind: 'employee',
    weekly: EVERY_DAY,
    firstAidUntil: day(3),
  });
  await addPerson('Omar Haddad', { kind: 'employee', skills: ['Companionship'], hours: 20 });
  await addPerson('Priya Shah', {
    kind: 'contractor',
    login: 'priya',
    skills: ['Personal care'],
    hours: 20,
    weekly: EVERY_DAY,
  });
  await addPerson('Sam Okafor', {
    kind: 'contractor',
    login: 'sam',
    skills: ['Personal care', 'Dementia care'],
    hours: 20,
    weekly: EVERY_DAY,
  });
  await addPerson('Lena Fischer', { kind: 'contractor', weekly: EVERY_DAY });
  await addPerson('Mia Novak', { firstAidUntil: null, weekly: EVERY_DAY });
  await addPerson('Tom Baker', { kind: 'employee', weekly: EVERY_DAY });

  // --- clients
  const clientIds = new Map<string, { id: string; locationId: string }>();
  const place = ({ line, city, postalCode }: SampleAddress, label: string) => ({
    label,
    addressLine1: line,
    addressLine2: null,
    city,
    province: 'BC',
    postalCode,
    accessNotes: 'Ring the bell and wait.',
    // From the postal code, as when someone adds an address without choosing an area.
    areaId: null,
  });
  const changeStatus = async (
    id: string,
    status: ClientStatus,
    reason: string,
    expectedReturnOn: string | null = null,
  ) =>
    clients.changeStatus(office, id, {
      status,
      reason,
      expectedReturnOn,
      version: (await clients.get(office, id)).version,
    });
  const HEALTH: Record<string, { allergies: string; medicalNotes: string; carePlan: string }> = {
    'Margaret Chen': {
      allergies: 'Penicillin',
      medicalNotes: 'Type 2 diabetes; mild arthritis in both hands.',
      carePlan: 'Help with washing and dressing. Check blood sugar before breakfast and note it.',
    },
    'Doris Campbell': {
      allergies: 'Peanuts',
      medicalNotes: 'Early-stage dementia. Gets anxious in the late afternoon.',
      carePlan: 'Introduce yourself each visit. Keep the routine: tea, short walk, lunch.',
    },
    'Robert Singh': {
      allergies: 'None known',
      medicalNotes: 'Limited mobility after a stroke; uses a patient lift.',
      carePlan: 'Two-hourly turns overnight. Use the ceiling lift for every transfer.',
    },
  };
  const addClient = async (
    name: string,
    address: SampleAddress,
    service: string,
    need: {
      skills?: string[];
      credentials?: string[];
      exclude?: string[];
      priority?: 'EP0' | 'EP1';
      pets?: boolean;
      prefers?: 'female' | 'male';
    } = {},
    status: 'inquiry' | 'active' = 'active',
  ) => {
    const index = clientIds.size;
    const added = await clients.create(office, {
      name,
      preferredName: null,
      dateOfBirth: `19${40 + index}-03-12`,
      serviceNotes: null,
      ...(HEALTH[name] ?? {}),
      status,
      contact: {
        name: `${name.split(' ')[1] ?? name} family`,
        relationship: 'Family',
        phone: `604-555-02${10 + index}`,
        email: null,
        canAuthorize: true,
        authorityNote: 'Health decisions',
      },
      location: place(address, 'Home'),
    });
    const [home] = await clients.locations(office, added.id);
    if (!home) {
      throw new Error(`${name} has no address`);
    }
    await clients.saveRequirements(office, added.id, {
      serviceType: service,
      serviceFrequency: 'Weekdays',
      preferences: null,
      careNotes: null,
      requiredCredentialTypeIds: (need.credentials ?? []).map(typeId),
      requiredSkills: need.skills ?? [],
      excludedCaregiverIds: (need.exclude ?? []).map((who) => person(who).id),
      priority: need.priority ?? 'EP1',
      hasPets: need.pets ?? false,
      smokingHome: false,
      genderPreference: need.prefers ?? null,
      genderStrict: false,
      version: 0,
    });
    clientIds.set(name, { id: added.id, locationId: home.id });
  };
  const client = (name: string) => clientIds.get(name) as { id: string; locationId: string };

  await addClient('Margaret Chen', vancouver('1412 Oak Street', 'V6H 1C1'), 'Personal care', {
    skills: ['Personal care'],
    priority: 'EP0',
    prefers: 'female',
  });
  await addClient('James Wong', vancouver('2250 Commercial Drive', 'V5N 4B6'), 'Meal preparation', {
    exclude: ['Omar Haddad'],
    pets: true,
  });
  await addClient('Helen Brooks', vancouver('845 Burrard Street', 'V6Z 2K6'), 'Personal care');
  await addClient('Elena Rossi', vancouver('3301 Main Street', 'V5V 3M9'), 'Companionship');
  await addClient('Robert Singh', vancouver('1780 Davie Street', 'V6G 1W2'), 'Overnight care', {
    skills: ['Lifting'],
  });
  const sixth = { line: '420 Sixth Street', city: 'New Westminster', postalCode: 'V3L 3B2' };
  await addClient('Doris Campbell', sixth, 'Dementia care', {
    skills: ['Dementia care'],
    credentials: ['CPR'],
    priority: 'EP0',
  });
  await addClient(
    'Frank Miller',
    { line: '6551 No. 3 Road', city: 'Richmond', postalCode: 'V6Y 2B6' },
    'Companionship',
  );
  await addClient('Yuki Tanaka', vancouver('2975 Granville Street', 'V6H 3J6'), 'Personal care');
  // No area covers Burnaby, so this address has none until someone chooses.
  const kingsway = { line: '4700 Kingsway', city: 'Burnaby', postalCode: 'V5H 4M1' };
  await addClient('Walter Price', kingsway, 'To be assessed', {}, 'inquiry');
  await addClient('Ruth Alvarez', vancouver('1160 Nelson Street', 'V6E 1J3'), 'Personal care');
  // North Vancouver has no area yet, like Burnaby: someone chooses one when needed.
  await addClient(
    'Nadia Petrova',
    { line: '135 West 14th Street', city: 'North Vancouver', postalCode: 'V7M 1N9' },
    'Companionship',
  );
  await clients.addLocation(office, client('Margaret Chen').id, {
    ...place(vancouver('3350 Fraser Street', 'V5V 4C4'), 'Daughter’s house'),
    isPrimary: false,
  });
  await changeStatus(client('Ruth Alvarez').id, 'discharged', 'Moved to a care home');
  await changeStatus(client('Nadia Petrova').id, 'on_hold', 'Away for a month');

  // --- weekly visits from two weeks ago
  const repeat = (
    who: string,
    carer: string | null,
    weekdays: number[],
    startMinute: number,
    endMinute: number,
    service: string,
  ) =>
    scheduling.createSeries(office, {
      clientId: client(who).id,
      locationId: client(who).locationId,
      caregiverId: carer ? person(carer).id : null,
      weekdays,
      startMinute,
      endMinute,
      service,
      instructions: `${service}. The care plan is in the kitchen.`,
      startsOn: start,
      endsOn: null,
    });
  await repeat('Margaret Chen', 'Asha Patel', [1, 3, 5], 540, 660, 'Morning personal care');
  await repeat('James Wong', 'Grace Liu', [2, 4], 660, 780, 'Meal preparation');
  await repeat('Helen Brooks', 'Asha Patel', [2, 4], 540, 660, 'Personal care');
  await repeat('Elena Rossi', 'Noah Kim', [1, 3, 5], 780, 900, 'Companionship');
  await repeat('Doris Campbell', lead, [1, 2, 3, 4, 5], 900, 1020, 'Dementia care');
  await repeat('Frank Miller', 'Daniel Reyes', [1, 4], 600, 690, 'Companionship');
  await repeat('Yuki Tanaka', null, [6], 600, 720, 'Weekend personal care');
  await repeat('Robert Singh', 'Noah Kim', [5, 6], 1320, 1800, 'Overnight care');
  for (const week of [start, addDays(start, 7), monday]) {
    await scheduling.publish(office, week);
  }

  // --- the work done so far, with the usual mishaps
  const visitsOfTenant = () =>
    db().select().from(visitsTable).where(eq(visitsTable.tenantId, tenantId));
  const inOrder = (a: Visit, b: Visit) =>
    a.date.localeCompare(b.date) || a.startMinute - b.startMinute;
  const nameOf = new Map([...people].map(([name, record]) => [record.id, name]));
  const worked = ((await visitsOfTenant()) as Visit[])
    .filter((visit) => visit.caregiverId && visit.publishedAt)
    .sort(inOrder);
  for (const [index, visit] of worked.entries()) {
    // Only what had finished before today began.
    const lastDay = addDays(visit.date, Math.floor(visit.endMinute / MINUTES_PER_DAY));
    const name = nameOf.get(visit.caregiverId ?? '') ?? '';
    const missed = index % 11 === 10;
    if (lastDay >= today || !actors.has(name) || missed) {
      continue;
    }
    await at(visit.date, visit.startMinute + (index % 7 === 6 ? 25 : index % 5));
    await work.clockIn(actor(name), visit.id);
    if (index % 3 === 0) {
      await work.addNote(actor(name), visit.id, NOTES[index % NOTES.length] as string);
    }
    const forgotToClockOut = index % 13 === 12;
    if (!forgotToClockOut) {
      await at(visit.date, visit.endMinute - (index % 9 === 8 ? 40 : index % 4));
      await work.clockOut(actor(name), visit.id);
    }
  }

  // --- today and the coming days: one of everything
  clock.set(now);
  const addVisit = (
    who: { id: string; locationId: string },
    date: string,
    startMinute: number,
    endMinute: number,
    service: string,
    carer: string | null = null,
    overrideReason: string | null = null,
  ) =>
    scheduling.create(office, {
      clientId: who.id,
      locationId: who.locationId,
      date,
      startMinute,
      endMinute,
      service,
      instructions: null,
      caregiverId: carer ? person(carer).id : null,
      overrideReason,
    });
  // Clear of the lead's weekday visit at 15:00, and still running whenever this is run.
  const [from, until] = minute < 780 ? [0, 840] : [1030, MINUTES_PER_DAY + 360];
  await addVisit(client('Frank Miller'), today, from, until, 'Clock-in test', lead);
  await scheduling.publish(office, today);

  for (const existing of existingClients) {
    if (existing.status !== 'active') {
      continue;
    }
    const [known] = await clients.locations(office, existing.id);
    const home =
      known ??
      (await clients.addLocation(office, existing.id, {
        ...place(vancouver('700 Sample Street', 'V6B 1A1'), 'Sample home'),
        isPrimary: true,
      }));
    const target = { id: existing.id, locationId: home.id };
    await addVisit(target, day(2), 480, 570, 'Visit to assign');
    await addVisit(target, day(9), 480, 570, 'Visit to assign');
  }

  const offer = async (visit: { id: string; version: number }, carer: string, days: number) => {
    await coverage.sendOffer(office, visit.id, {
      version: visit.version,
      caregiverId: person(carer).id,
      deadlineMinutes: days * MINUTES_PER_DAY,
      message: 'Could you cover this one?',
    });
    const sent = await coverage.offersFor(office, visit.id);
    const found = sent.find((item) => item.caregiverId === person(carer).id);
    if (!found) {
      throw new Error('The offer was not recorded');
    }
    return found.id;
  };
  const answer = (carer: string, offerId: string, reply: 'accepted' | 'declined') =>
    coverage.respond(actor(carer), person(carer).id, offerId, reply);

  await offer(
    await addVisit(client('Yuki Tanaka'), day(8), 600, 720, 'Offer waiting'),
    'Priya Shah',
    6,
  );
  const accepted = await addVisit(client('Elena Rossi'), day(8), 960, 1020, 'Offer accepted');
  await answer('Sam Okafor', await offer(accepted, 'Sam Okafor', 6), 'accepted');
  const declined = await addVisit(client('Frank Miller'), day(6), 840, 930, 'Offer declined');
  await answer('Priya Shah', await offer(declined, 'Priya Shah', 1), 'declined');
  const covered = await addVisit(client('Doris Campbell'), day(7), 600, 720, 'Contractor covered');
  const coveredOffer = await offer(covered, 'Sam Okafor', 1);
  await answer('Sam Okafor', coveredOffer, 'accepted');
  await coverage.confirm(office, coveredOffer);

  await addVisit(
    client('Elena Rossi'),
    day(5),
    960,
    1020,
    'Override example',
    'Daniel Reyes',
    'Renewal course booked',
  );
  const extra = await addVisit(client('Margaret Chen'), day(4), 840, 900, 'Extra', 'Asha Patel');
  await scheduling.cancel(office, extra.id, {
    reason: 'Family visiting',
    scope: 'this',
    version: extra.version,
  });
  const sick = ((await visitsOfTenant()) as Visit[])
    .filter(
      (visit) =>
        visit.caregiverId === person('Asha Patel').id &&
        visit.clientId === client('Margaret Chen').id &&
        visit.date > today &&
        visit.status === 'scheduled',
    )
    .sort(inOrder)[0];
  if (sick) {
    await coverage.callOff(office, sick.id, {
      reason: 'Sick',
      received: null,
      version: sick.version,
    });
  }

  // A problem visit: approved time off on a day Grace is booked.
  const booked = ((await visitsOfTenant()) as Visit[])
    .filter((visit) => visit.caregiverId === person('Grace Liu').id && visit.date > today)
    .sort(inOrder)[0];
  if (booked) {
    const away = await caregivers.requestTimeOff(office, person('Grace Liu').id, {
      startsOn: booked.date,
      endsOn: booked.date,
      reason: 'Appointment',
    });
    const { token } = await caregivers.timeOffImpact(office, away.id);
    await caregivers.decideTimeOff(office, away.id, {
      decision: 'approved',
      confirmed: token,
      version: 1,
    });
  }
  for (const [name, first] of [
    ['Noah Kim', 12],
    [lead, 20],
  ] as const) {
    await caregivers.requestOwnTimeOff(actor(name), person(name).id, {
      startsOn: day(first),
      endsOn: day(first + 1),
      reason: 'Personal',
    });
  }
  const tom = person('Tom Baker');
  await caregivers.update(office, tom.id, {
    name: tom.name,
    email: tom.email,
    phone: tom.phone,
    status: 'inactive',
    skills: tom.skills,
    preferredWeeklyMinutes: tom.preferredWeeklyMinutes,
    serviceAreas: tom.serviceAreas,
    workPreferences: tom.workPreferences,
    gender: tom.gender,
    petAllergy: tom.petAllergy,
    smokeFreeOnly: tom.smokeFreeOnly,
    areaIds: tom.areaIds,
    version: tom.version,
  });
  await changeStatus(
    client('Helen Brooks').id,
    'hospitalized',
    'Admitted, expected five days',
    day(5),
  );

  // Billing agreements without rates (none agreed yet), and incidents.
  const { billing } = operations.billing;
  for (const name of ['Margaret Chen', 'James Wong', 'Doris Campbell']) {
    await billing.addAgreement(office, client(name).id, {
      basis: name === 'James Wong' ? 'scheduled' : 'actual',
      rateCents: null,
      minimumMinutes: name === 'Doris Campbell' ? 60 : null,
      roundingMinutes: name === 'Margaret Chen' ? 15 : null,
      roundingMethod: 'up',
      taxBasisPoints: null,
      startsOn: addDays(start, -30),
      endsOn: null,
      notes: null,
    });
  }
  const { incidents } = operations.incidents;
  const late = await incidents.create(office, {
    kind: 'complaint',
    occurredAt: null,
    officeKnewAt: null,
    summary: 'Family concern about a late arrival',
    description: 'The daughter called: the caregiver arrived after the agreed time.',
    severity: 'medium',
    ownerId: office.actorId,
    clientId: client('Margaret Chen').id,
    caregiverId: person('Asha Patel').id,
    visitId: null,
  });
  await incidents.addEntry(office, late.id, {
    kind: 'action',
    body: 'Called the family and apologised.',
  });
  const damage = await incidents.create(office, {
    kind: 'incident',
    occurredAt: null,
    officeKnewAt: null,
    summary: 'Broken vase reported',
    description: null,
    severity: 'low',
    ownerId: office.actorId,
    clientId: client('James Wong').id,
    caregiverId: null,
    visitId: null,
  });
  await incidents.resolve(office, damage.id, {
    resolution: 'Client confirmed it was already chipped; no further action.',
    version: damage.version,
  });

  // Nothing was sent, so nothing may look sent or be retried.
  await deliver();
  await db()
    .update(emailDeliveriesTable)
    .set({ status: 'cancelled', needsFollowUp: false })
    .where(
      and(
        eq(emailDeliveriesTable.tenantId, tenantId),
        oldDeliveries.length > 0 ? notInArray(emailDeliveriesTable.id, oldDeliveries) : undefined,
      ),
    );
  return {
    agencyId: tenantId,
    createdAgency,
    logins,
    clients: clientIds.size,
    caregivers: people.size,
    visits: (await visitsOfTenant()).length,
    reusedClients: existingClients.map((item) => item.name),
    linkedAccount: spare?.email ?? null,
  };
}
