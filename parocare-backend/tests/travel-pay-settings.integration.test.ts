import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createHarness, engines, PASSWORD, type Harness, type SignedIn } from './harness.js';
import { CONTACT } from './samples.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const DAY = '2026-01-14';
const PERIOD = { startsOn: '2026-01-05', endsOn: '2026-01-18' };
const QUERY = `/timesheets/period?startsOn=${PERIOD.startsOn}&endsOn=${PERIOD.endsOn}`;
const instant = (minute: number) => new Date(Date.parse(`${DAY}T08:00:00Z`) + minute * 60_000);

/**
 * Two one-hour visits, 30 minutes apart, at $30 an hour: $75 with the drive. Once the period is
 * submitted, nothing done to areas, drive times or addresses may change that.
 */
describe.each(engines)('travel pay and settings on $engine', ({ open, concurrent }) => {
  let h: Harness;
  let n = 0;
  let w: Awaited<ReturnType<typeof setup>>;

  const call = (actor: SignedIn, method: Method, url: string, payload?: object) =>
    h.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: actor.headers,
      ...(payload ? { payload } : {}),
    });
  const ok = async (actor: SignedIn, method: Method, url: string, payload?: object) => {
    const response = await call(actor, method, url, payload);
    if (response.statusCode >= 300) {
      throw new Error(`${method} ${url}: ${response.body}`);
    }
    return response.json().data as Json;
  };

  const setup = async () => {
    n += 1;
    const label = `tp${n}${concurrent ? 'p' : 'l'}`;
    h.clock.set(new Date('2026-01-01T17:00:00Z'));
    const owner = await h.agency(label);
    const west = await ok(owner, 'POST', '/agency/areas', { name: 'West' });
    const east = await ok(owner, 'POST', '/agency/areas', { name: 'East' });
    const drive = (minutes: number | null) =>
      ok(owner, 'PUT', '/agency/travel', { fromAreaId: east.id, toAreaId: west.id, minutes });
    await drive(30);
    const client = async (name: string, areaId: string) => {
      const added = await ok(owner, 'POST', '/clients', {
        name,
        preferredName: null,
        dateOfBirth: null,
        serviceNotes: null,
        status: 'active',
        contact: CONTACT,
        location: {
          label: 'Home',
          addressLine1: '1 Oak',
          addressLine2: null,
          city: 'Vancouver',
          province: 'BC',
          postalCode: 'V6H 1C1',
          accessNotes: null,
          areaId,
        },
      });
      const [place] = (await ok(owner, 'GET', `/clients/${added.id}/locations`)) as [Json];
      return { id: added.id as string, locationId: place.id as string };
    };
    const first = await client('Margaret Chen', west.id);
    const second = await client('James Wong', east.id);
    const email = `asha@${label}.test`;
    const asha = await ok(owner, 'POST', '/caregivers', {
      name: 'Asha',
      email,
      phone: '604-555-0110',
      status: 'active',
      skills: [],
      preferredWeeklyMinutes: null,
    });
    await ok(owner, 'POST', `/caregivers/${asha.id}/engagements`, {
      type: 'employee',
      startsOn: '2025-12-01',
      endsOn: null,
      payRateCents: 3000,
    });
    await ok(owner, 'POST', `/caregivers/${asha.id}/invitation`, { version: asha.version });
    await h.worker.drain();
    const carer = h.signedIn(
      await h.post('/api/v1/auth/invitations/accept', {
        token: h.mailer.tokenFor(email),
        name: 'Asha',
        password: PASSWORD,
      }),
    );
    const visits: Json[] = [];
    for (const [who, start] of [
      [first, 540],
      [second, 660],
    ] as const) {
      visits.push(
        await ok(owner, 'POST', '/schedule/visits', {
          clientId: who.id,
          locationId: who.locationId,
          date: DAY,
          startMinute: start,
          endMinute: start + 60,
          service: 'Personal care',
          instructions: null,
          caregiverId: asha.id,
          overrideReason: null,
        }),
      );
    }
    await ok(owner, 'POST', '/schedule/publication', { date: DAY });
    for (const visit of visits) {
      h.clock.set(instant(visit.startMinute));
      await ok(carer, 'POST', `/me/visits/${visit.id}/clock-in`);
      h.clock.set(instant(visit.endMinute));
      await ok(carer, 'POST', `/me/visits/${visit.id}/clock-out`);
    }
    h.clock.set(new Date('2026-01-31T14:30:00Z'));

    const pay = async () => {
      const period = await ok(owner, 'GET', QUERY);
      const [row] = period.rows;
      return [period.status, row.travelMinutes, row.payCents];
    };
    const approve = async () =>
      ok(owner, 'POST', '/timesheets/approve', {
        ...PERIOD,
        version: (await ok(owner, 'GET', QUERY)).version,
      });
    const setArea = async (areaId: string | null) => {
      const [place] = (await ok(
        owner,
        'GET',
        `/clients/${first.id}/locations`,
      )) as unknown as Json[];
      const { label: name, addressLine1, city, province, postalCode, version } = place as Json;
      await ok(owner, 'PATCH', `/clients/${first.id}/locations/${first.locationId}`, {
        label: name,
        addressLine1,
        addressLine2: null,
        city,
        province,
        postalCode,
        accessNotes: null,
        isPrimary: true,
        areaId,
        version,
      });
    };
    const removeArea = async (id: string) => {
      const { token } = await ok(owner, 'GET', `/agency/areas/${id}/impact`);
      await ok(owner, 'DELETE', `/agency/areas/${id}?confirmed=${token}`);
    };
    const settings = async (change: object) =>
      ok(owner, 'PUT', '/agency/settings', {
        ...(await ok(owner, 'GET', '/agency/settings')),
        ...change,
      });
    /** An invoice draft for James, whose visit follows the drive. The client agreed to extra. */
    const agree = async () => {
      await ok(owner, 'POST', `/clients/${second.id}/agreements`, {
        basis: 'actual',
        rateCents: 6000,
        minimumMinutes: null,
        roundingMinutes: null,
        taxBasisPoints: null,
        startsOn: '2026-01-01',
        endsOn: null,
        notes: null,
      });
      const visitId = visits[1]!.id as string;
      const { visit } = await ok(owner, 'GET', `/verification/visits/${visitId}`);
      await ok(owner, 'POST', `/schedule/visits/${visitId}/extra-travel`, {
        agreed: true,
        version: visit.version,
      });
    };
    const bill = () =>
      ok(owner, 'POST', '/billing/drafts', {
        clientId: second.id,
        startsOn: '2026-01-01',
        endsOn: '2026-01-30',
      });
    const draft = async () => (await bill()).draft as Json;
    const submit = () => ok(owner, 'POST', '/timesheets/submit', PERIOD);
    const unknown = async () => (await ok(owner, 'GET', QUERY)).unknownDrives as Json[];
    const setRate = async (payRateCents: number) => {
      const path = `/caregivers/${asha.id}/engagements`;
      const [found] = (await ok(owner, 'GET', path)) as unknown as Json[];
      const { id, type, startsOn, endsOn, version } = found as Json;
      await ok(owner, 'PATCH', `${path}/${id}`, { type, startsOn, endsOn, payRateCents, version });
    };
    /** As an older version of the API left its periods: without their travel. */
    const forgetTravel = () =>
      h.exec(`UPDATE timesheet_periods
        SET travel_by_visit = NULL, normal_travel_minutes = NULL, travel_check = NULL
        WHERE tenant_id = '${owner.tenantId}'`);
    /**
     * An older version approving: it pays today's drives, and does not know the columns that keep
     * them. What it froze is put in place of what this version would have.
     */
    const approveOnOldVersion = async () => {
      const id = `(SELECT id FROM timesheet_periods WHERE tenant_id = '${owner.tenantId}'
        AND deleted_at IS NULL)`;
      await h.exec(`CREATE TABLE before_approval AS
        SELECT id, travel_by_visit, normal_travel_minutes FROM timesheet_periods WHERE id = ${id};
        UPDATE timesheet_periods SET travel_by_visit = NULL WHERE id = ${id};`);
      await approve();
      await h.exec(`UPDATE timesheet_periods period SET travel_check = NULL,
          travel_by_visit = kept.travel_by_visit, normal_travel_minutes = kept.normal_travel_minutes
        FROM before_approval kept WHERE kept.id = period.id;
        DROP TABLE before_approval;`);
    };
    /** What runs before every start of the API. */
    const upgrade = () => h.exec('SELECT * FROM settle_timesheet_travel()');
    const review = async () => (await ok(owner, 'GET', QUERY)).travelReview as Json | null;
    const verify = async (normalMinutes: number, minutes: number[]) => {
      const { version, travelReview } = await ok(owner, 'GET', QUERY);
      return call(owner, 'POST', '/timesheets/verify-travel', {
        ...PERIOD,
        version,
        normalMinutes,
        drives: travelReview.drives.map((drive: Json, index: number) => ({
          visitId: drive.visitId,
          minutes: minutes[index],
        })),
      });
    };
    const stored = async () => {
      const [found] = await h.operations.timesheets.timesheets.submittedTravel(
        owner.tenantId,
        PERIOD.startsOn,
        PERIOD.endsOn,
      );
      const travel = found?.travel;
      return travel
        ? { legs: Object.fromEntries(travel.legs), normalMinutes: travel.normalMinutes }
        : null;
    };
    /**
     * Two more visits the day after, which nobody clocked and the office recorded by hand, with
     * one between them that was not worked and one that was cancelled.
     */
    const recordByHand = async (
      date = '2026-01-15',
      only?: ReadonlyArray<readonly [typeof first, number]>,
    ) => {
      h.clock.set(new Date('2026-01-14T21:00:00Z'));
      const made: Json[] = [];
      for (const [who, startMinute] of only ??
        ([
          [first, 540],
          [first, 605],
          [second, 660],
          [second, 780],
        ] as const)) {
        made.push(
          await ok(owner, 'POST', '/schedule/visits', {
            clientId: who.id,
            locationId: who.locationId,
            date,
            startMinute,
            endMinute: startMinute + (startMinute === 605 ? 50 : 60),
            service: 'Personal care',
            instructions: null,
            caregiverId: asha.id,
            overrideReason: null,
          }),
        );
      }
      const [, idle, , cancelled] = only ? [] : made;
      if (cancelled) {
        await ok(owner, 'POST', `/schedule/visits/${cancelled.id}/cancel`, {
          reason: 'Family visiting',
          scope: 'this',
          version: cancelled.version,
        });
      }
      h.clock.set(new Date('2026-01-31T14:30:00Z'));
      for (const visit of made.filter((item) => item !== cancelled)) {
        const url = `/verification/visits/${visit.id}`;
        const { version } = (await ok(owner, 'GET', url)).visit;
        await ok(owner, 'POST', `${url}/review`, {
          reason: 'Told us by phone',
          version,
          ...(visit === idle
            ? { action: 'notWorked' }
            : {
                action: 'corrected',
                start: { date, minute: visit.startMinute },
                end: { date, minute: visit.endMinute },
              }),
        });
        if (only && visit.clientId === second.id) {
          await ok(owner, 'POST', `/schedule/visits/${visit.id}/extra-travel`, {
            agreed: true,
            version: (await ok(owner, 'GET', url)).visit.version,
          });
        }
      }
    };
    return {
      owner,
      west,
      east,
      first,
      second,
      visits,
      drive,
      pay,
      submit,
      approve,
      setArea,
      removeArea,
      settings,
      agree,
      draft,
      unknown,
      setRate,
      recordByHand,
      forgetTravel,
      approveOnOldVersion,
      upgrade,
      stored,
      review,
      verify,
      bill,
    };
  };

  beforeAll(async () => {
    h = await createHarness(open);
  });
  beforeEach(async () => {
    w = await setup();
  }, 30_000);
  afterAll(async () => {
    await h.close();
  });

  const changes: Array<[string, () => Promise<unknown>]> = [
    ['a drive time is edited', () => w.drive(10)],
    ['a drive time is cleared', () => w.drive(null)],
    ['an address loses its area', () => w.setArea(null)],
    ['an address moves to another area', () => w.setArea(w.east.id)],
    ['an area is removed', () => w.removeArea(w.west.id)],
    ['normal travel changes', () => w.settings({ normalTravelMinutes: 60 })],
  ];

  it.each(changes)('keeps submitted and approved pay when %s', async (_, change) => {
    expect(await w.pay()).toEqual(['open', 30, 7500]);
    await w.submit();
    await change();
    expect(await w.pay()).toEqual(['submitted', 30, 7500]);
    await w.approve();
    expect(await w.pay()).toEqual(['approved', 30, 7500]);
  });

  it.each(changes)('keeps approved pay when %s afterwards', async (_, change) => {
    await w.submit();
    await w.approve();
    await change();
    expect(await w.pay()).toEqual(['approved', 30, 7500]);
  });

  it('keeps following the settings while a period is open, and again once it is reopened', async () => {
    await w.drive(20);
    expect(await w.pay()).toEqual(['open', 20, 7000]);
    await w.submit();
    await w.drive(40);
    expect(await w.pay()).toEqual(['submitted', 20, 7000]);
    const { version } = await ok(w.owner, 'GET', QUERY);
    await ok(w.owner, 'POST', '/timesheets/reopen', { ...PERIOD, version });
    expect(await w.pay()).toEqual(['open', 40, 8000]);
    await w.submit();
    expect(await w.pay()).toEqual(['submitted', 40, 8000]);
  });

  it('names unknown drives, which stay unpaid once submitted until the period is reopened', async () => {
    expect(await w.unknown()).toEqual([]);
    await w.drive(null);
    const visit = w.visits[1]!;
    const missing = [
      {
        visitId: visit.id,
        name: 'Asha',
        date: DAY,
        startMinute: 660,
        caregiverId: visit.caregiverId,
      },
    ];
    expect(await w.unknown()).toEqual(missing);
    await w.submit();
    await w.drive(30);
    expect(await w.pay()).toEqual(['submitted', 0, 6000]);
    expect(await w.unknown()).toEqual(missing);
    const { version } = await ok(w.owner, 'GET', QUERY);
    await ok(w.owner, 'POST', '/timesheets/reopen', { ...PERIOD, version });
    expect(await w.unknown()).toEqual([]);
    await w.submit();
    await w.approve();
    expect(await w.pay()).toEqual(['approved', 30, 7500]);
    expect(await w.unknown()).toEqual([]);
  });

  it('still follows the pay rate until approval', async () => {
    // Unchanged, and still an open question: see STEP_3.md.
    await w.submit();
    await w.setRate(2000);
    expect(await w.pay()).toEqual(['submitted', 30, 5000]);
    await w.approve();
    await w.setRate(9000);
    expect(await w.pay()).toEqual(['approved', 30, 5000]);
  });

  it('counts every worked visit that would lose travel pay with an area', async () => {
    const impact = async (id: string) =>
      (await ok(w.owner, 'GET', `/agency/areas/${id}/impact`)).unsettledVisits;
    // One drive, whichever end the area is at.
    expect([await impact(w.west.id), await impact(w.east.id)]).toEqual([1, 1]);
    await w.recordByHand();
    expect(await w.pay()).toEqual(['open', 60, 15000]);
    expect(await impact(w.west.id)).toBe(2);
    await w.submit();
    expect(await impact(w.west.id)).toBe(0);
    // Submitted by an older API after a rollback: it still follows the areas, so it counts.
    await w.forgetTravel();
    expect(await impact(w.west.id)).toBe(2);
    await w.removeArea(w.west.id);
    expect(await w.pay()).toEqual(['submitted', 0, 12000]);
  });

  it('does not count a drive that is unknown already', async () => {
    await w.drive(null);
    const { unsettledVisits } = await ok(w.owner, 'GET', `/agency/areas/${w.west.id}/impact`);
    expect(unsettledVisits).toBe(0);
  });

  it.each([
    ['known', async () => undefined],
    ['unknown', () => w.setArea(null)],
    ['inside one area', () => w.setArea(w.east.id)],
  ] as Array<[string, () => Promise<unknown>]>)(
    'gives an older submitted period the travel it would be submitted with: drives %s',
    async (_, arrange) => {
      await w.recordByHand();
      await arrange();
      await w.settings({ normalTravelMinutes: 20 });
      await w.submit();
      const submitted = await w.stored();
      expect(Object.keys(submitted!.legs)).toHaveLength(2);
      const pay = await w.pay();
      await w.forgetTravel();
      expect(await w.stored()).toBeNull();
      await w.upgrade();
      expect(await w.stored()).toEqual(submitted);
      // Kept from here on, and running it again changes nothing.
      await w.settings({ normalTravelMinutes: 60 });
      await w.drive(10);
      await w.upgrade();
      expect(await w.stored()).toEqual(submitted);
      expect(await w.pay()).toEqual(pay);
    },
  );

  it('leaves approved pay alone when it gives an older period its travel', async () => {
    await w.agree();
    await w.submit();
    await w.approve();
    await w.forgetTravel();
    await w.upgrade();
    await w.removeArea(w.west.id);
    expect(await w.pay()).toEqual(['approved', 30, 7500]);
    expect(await w.draft()).toMatchObject({ billableMinutes: 75, subtotalCents: 7500 });
  });

  it('flags an approved period whose drives no longer match what was paid, and bills no travel', async () => {
    await w.agree();
    await w.submit();
    await w.approve();
    await w.forgetTravel();
    await w.drive(60);
    await w.upgrade();
    expect(await w.stored()).toBeNull();
    expect(await w.pay()).toEqual(['approved', 30, 7500]);
    expect(await w.review()).toMatchObject({
      waiting: true,
      normalMinutes: null,
      drives: [{ visitId: w.visits[1]!.id, estimateMinutes: 60, verifiedMinutes: null }],
    });
    const periods = (await ok(w.owner, 'GET', '/timesheets')) as unknown as Json[];
    expect(periods.filter((period) => period.travelToReview)).toMatchObject([PERIOD]);
    // The hour is billed; the drive is not, whatever the settings say now, and that is told.
    const { draft, heldTravel } = await w.bill();
    expect(draft).toMatchObject({ billableMinutes: 60, subtotalCents: 6000 });
    expect(heldTravel).toEqual([{ visitId: w.visits[1]!.id, date: DAY }]);
    // Putting the drive time back does not lift the flag: only a person does.
    await w.drive(30);
    await w.upgrade();
    expect(await w.stored()).toBeNull();
  });

  it('bills verified travel, which has to add up to what was paid', async () => {
    await w.agree();
    await w.submit();
    await w.approve();
    await w.forgetTravel();
    await w.drive(60);
    await w.upgrade();
    const refused = await w.verify(15, [45]);
    expect(refused.statusCode).toBe(422);
    expect(refused.json().error.message).toContain('Asha (employee) was paid 30 min');
    expect(await w.review()).toMatchObject({ waiting: true });
    expect((await w.verify(15, [30])).statusCode).toBe(200);
    expect(await w.pay()).toEqual(['approved', 30, 7500]);
    const { draft, heldTravel } = await w.bill();
    expect(draft).toMatchObject({ billableMinutes: 75, subtotalCents: 7500 });
    expect(heldTravel).toEqual([]);
    // Normal travel cannot be checked against pay, so a mistake in it can be corrected.
    expect(await w.review()).toMatchObject({ waiting: false, normalMinutes: 15 });
    expect((await w.verify(20, [30])).statusCode).toBe(200);
    expect(await w.stored()).toMatchObject({ normalMinutes: 20 });
    // A new start of the API leaves it alone.
    await w.upgrade();
    expect(await w.stored()).toMatchObject({ normalMinutes: 20 });
  });

  it('refuses to verify a period that matched, was changed since, or misses a drive', async () => {
    const body = { ...PERIOD, normalMinutes: 15, drives: [] as object[] };
    const post = async (change: object) =>
      call(w.owner, 'POST', '/timesheets/verify-travel', {
        ...body,
        version: (await ok(w.owner, 'GET', QUERY)).version,
        ...change,
      });
    await w.submit();
    expect((await post({})).statusCode).toBe(409);
    await w.approve();
    expect((await post({})).statusCode).toBe(409);
    await w.forgetTravel();
    await w.drive(60);
    await w.upgrade();
    expect((await post({})).statusCode).toBe(422);
    const drives = [{ visitId: w.visits[1]!.id, minutes: 30 }];
    expect((await post({ version: 99, drives })).statusCode).toBe(409);
    expect((await post({ drives: [...drives, ...drives] })).statusCode).toBe(422);
    expect(await w.stored()).toBeNull();
  });

  it('flags an approved period when normal travel was changed after it', async () => {
    await w.agree();
    await w.submit();
    await w.approve();
    await w.forgetTravel();
    // The drives still add up to what was paid, but nobody knows what was normal then.
    await w.settings({ normalTravelMinutes: 5 });
    await w.upgrade();
    expect(await w.review()).toMatchObject({ waiting: true });
    expect(await w.draft()).toMatchObject({ billableMinutes: 60 });
  });

  it('does not flag a change to normal travel from before the approval, or of another setting', async () => {
    await w.settings({ normalTravelMinutes: 20 });
    h.clock.set(new Date('2026-01-31T15:00:00Z'));
    await w.submit();
    await w.approve();
    await w.forgetTravel();
    h.clock.set(new Date('2026-01-31T16:00:00Z'));
    await w.settings({ offerDeadlineMinutes: 45 });
    await w.upgrade();
    expect(await w.stored()).toMatchObject({ normalMinutes: 20 });
  });

  it('keeps the travel it pays when it approves a period an older version submitted', async () => {
    await w.agree();
    await w.submit();
    await w.forgetTravel();
    await w.drive(40);
    // Until then nothing is stored to bill from.
    expect(await w.stored()).toBeNull();
    await w.approve();
    expect(await w.pay()).toEqual(['approved', 40, 8000]);
    await w.drive(90);
    await w.settings({ normalTravelMinutes: 60 });
    await w.upgrade();
    expect(await w.draft()).toMatchObject({ billableMinutes: 85, subtotalCents: 8500 });
  });

  it('does not replace travel already stored when it approves', async () => {
    await w.submit();
    const submitted = await w.stored();
    await w.drive(90);
    await w.settings({ normalTravelMinutes: 60 });
    await w.approve();
    expect(await w.stored()).toEqual(submitted);
  });

  it('notices after a rollback that an older version paid other drives than are stored', async () => {
    await w.agree();
    await w.submit();
    await w.drive(60);
    await w.approveOnOldVersion();
    expect(await w.pay()).toEqual(['approved', 60, 9000]);
    // Held back even before the comparison has run.
    expect(await w.stored()).toBeNull();
    await w.upgrade();
    expect(await w.review()).toMatchObject({ waiting: true });
    expect(await w.draft()).toMatchObject({ billableMinutes: 60 });
    expect((await w.verify(15, [30])).statusCode).toBe(422);
    expect((await w.verify(15, [60])).statusCode).toBe(200);
    expect(await w.stored()).toEqual({ legs: { [w.visits[1]!.id]: 60 }, normalMinutes: 15 });
  });

  it('accepts what an older version approved after a rollback when it paid the stored drives', async () => {
    await w.agree();
    await w.submit();
    const submitted = await w.stored();
    await w.approveOnOldVersion();
    // Kept at submission, so a later change to normal travel does not matter.
    await w.settings({ normalTravelMinutes: 60 });
    await w.upgrade();
    expect(await w.stored()).toEqual(submitted);
    expect(await w.draft()).toMatchObject({ billableMinutes: 75 });
  });

  it('bills each visit of a longer range by its own pay period', async () => {
    await w.agree();
    // The same two visits two weeks later, in a period that stays open.
    const open = '2026-01-28';
    await w.recordByHand(open, [
      [w.first, 540],
      [w.second, 660],
    ]);
    const lines = async () => {
      const made = await w.draft();
      const read = await ok(w.owner, 'GET', `/billing/drafts/${made.id}`);
      const body = { reason: 'Again', version: made.version };
      await ok(w.owner, 'POST', `/billing/drafts/${made.id}/void`, body);
      return read.lines.map((line: Json) => [line.date, line.travelMinutes]);
    };
    await w.submit();
    await w.drive(50);
    expect(await lines()).toEqual([
      [DAY, 15],
      [open, 35],
    ]);
    await w.approve();
    await w.forgetTravel();
    await w.upgrade();
    expect(await lines()).toEqual([
      [DAY, 0],
      [open, 35],
    ]);
  });

  it.each(changes)('invoices the drives a period was submitted with when %s', async (_, change) => {
    await w.agree();
    await w.submit();
    await change();
    expect(await w.draft()).toMatchObject({ billableMinutes: 75, subtotalCents: 7500 });
  });

  it('invoices today’s drives while a period is open; a draft keeps its amounts', async () => {
    await w.agree();
    const again = async (draft: Json) => {
      const body = { reason: 'Again', version: draft.version };
      await ok(w.owner, 'POST', `/billing/drafts/${draft.id}/void`, body);
      return w.draft();
    };
    const made = await w.draft();
    expect(made).toMatchObject({ billableMinutes: 75, subtotalCents: 7500 });
    await w.drive(20);
    const read = await ok(w.owner, 'GET', `/billing/drafts/${made.id}`);
    expect(read.lines).toMatchObject([{ travelMinutes: 15, amountCents: 7500 }]);
    const second = await again(made);
    expect(second).toMatchObject({ billableMinutes: 65, subtotalCents: 6500 });
    await w.submit();
    await w.drive(40);
    const third = await again(second);
    expect(third).toMatchObject({ billableMinutes: 65 });
    const { version } = await ok(w.owner, 'GET', QUERY);
    await ok(w.owner, 'POST', '/timesheets/reopen', { ...PERIOD, version });
    expect(await again(third)).toMatchObject({ billableMinutes: 85, subtotalCents: 8500 });
  });

  it.runIf(concurrent)(
    'submits either before or after an area is removed, never between',
    async () => {
      const { token } = await ok(w.owner, 'GET', `/agency/areas/${w.west.id}/impact`);
      const [removal] = await Promise.all([
        call(w.owner, 'DELETE', `/agency/areas/${w.west.id}?confirmed=${token}`),
        w.submit(),
      ]);
      // Submitting first settles the visits, so the removal has to be confirmed again.
      const refused = removal.statusCode === 409;
      if (refused) {
        expect(removal.json().error.code).toBe('AREA_IMPACT_CHANGED');
      } else {
        expect(removal.statusCode).toBe(200);
      }
      const pay = refused ? [30, 7500] : [0, 6000];
      expect(await w.pay()).toEqual(['submitted', ...pay]);
      if (refused) {
        await w.removeArea(w.west.id);
      }
      expect(await w.pay()).toEqual(['submitted', ...pay]);
      await w.approve();
      expect(await w.pay()).toEqual(['approved', ...pay]);
    },
  );

  it.runIf(concurrent)('keeps whichever address area it was submitted with', async () => {
    await Promise.all([w.setArea(null), w.submit()]);
    const [status, minutes, cents] = await w.pay();
    expect([status, cents]).toEqual(['submitted', minutes === 30 ? 7500 : 6000]);
    await w.setArea(minutes === 30 ? null : w.west.id);
    await w.approve();
    expect(await w.pay()).toEqual(['approved', minutes, cents]);
  });

  it.runIf(concurrent)('keeps whichever drive time it was submitted with', async () => {
    await Promise.all([w.drive(10), w.submit()]);
    const [status, minutes, cents] = await w.pay();
    expect([status, cents]).toEqual(['submitted', minutes === 30 ? 7500 : 6500]);
    await w.drive(60);
    await w.approve();
    expect(await w.pay()).toEqual(['approved', minutes, cents]);
  });
});
