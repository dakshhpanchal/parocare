/**
 * Travel between areas. Areas are groups of nearby places that an agency names; it records
 * the usual drive between pairs of them. Within one area, travel is the agency's normal travel.
 */
export type Travel = {
  /** Up to this many minutes is normal; above it, the client is told and pays the extra. */
  normalMinutes: number;
  /** The area of a client location, if one is set. */
  areaOf(locationId: string): string | null;
  /** Minutes between two areas, or null when nobody has recorded them. */
  between(fromArea: string | null, toArea: string | null): number | null;
  areaName(areaId: string): string | null;
};

export const NO_TRAVEL: Travel = {
  normalMinutes: 15,
  areaOf: () => null,
  between: () => null,
  areaName: () => null,
};

/** Builds the lookup from stored areas and pairs. */
export function travelFrom(input: {
  normalMinutes: number;
  areas: ReadonlyArray<{ id: string; name: string }>;
  pairs: ReadonlyArray<{ firstAreaId: string; secondAreaId: string; minutes: number }>;
  locationAreas: ReadonlyMap<string, string | null>;
}): Travel {
  const names = new Map(input.areas.map((area) => [area.id, area.name]));
  const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const minutes = new Map(
    input.pairs.map((pair) => [key(pair.firstAreaId, pair.secondAreaId), pair.minutes]),
  );
  // An area that was removed no longer counts.
  const live = (area: string | null | undefined) => (area && names.has(area) ? area : null);
  return {
    normalMinutes: input.normalMinutes,
    areaOf: (locationId) => live(input.locationAreas.get(locationId)),
    between(fromArea, toArea) {
      const from = live(fromArea);
      const to = live(toArea);
      if (!from || !to) {
        return null;
      }
      return from === to ? input.normalMinutes : (minutes.get(key(from, to)) ?? null);
    },
    areaName: (areaId) => names.get(areaId) ?? null,
  };
}

type Leg = {
  visitId: string;
  caregiverId: string | null;
  date: string;
  startMinute: number;
  locationId: string;
};

/**
 * Estimated travel into each visit from the same caregiver's previous visit that day.
 * The first visit of a day has none: the drive from home is not counted. Null means unknown.
 */
export function incomingTravel(visits: readonly Leg[], travel: Travel): Map<string, number | null> {
  const result = new Map<string, number | null>();
  for (const [before, visit] of consecutive(visits)) {
    result.set(
      visit.visitId,
      travel.between(travel.areaOf(before.locationId), travel.areaOf(visit.locationId)),
    );
  }
  return result;
}

export type MissingPair = { firstAreaId: string; secondAreaId: string; uses: number };

/**
 * Pairs of areas with no recorded drive that a caregiver's back-to-back visits use, most used
 * first. The smaller id is first, as in stored travel.
 */
export function missingPairs(visits: readonly Leg[], travel: Travel): MissingPair[] {
  const counts = new Map<string, MissingPair>();
  for (const [before, visit] of consecutive(visits)) {
    const from = travel.areaOf(before.locationId);
    const to = travel.areaOf(visit.locationId);
    if (!from || !to || from === to || travel.between(from, to) !== null) {
      continue;
    }
    const [firstAreaId, secondAreaId] = from < to ? [from, to] : [to, from];
    const key = `${firstAreaId}|${secondAreaId}`;
    const found = counts.get(key) ?? { firstAreaId, secondAreaId, uses: 0 };
    found.uses += 1;
    counts.set(key, found);
  }
  const name = (pair: MissingPair) =>
    `${travel.areaName(pair.firstAreaId)} ${travel.areaName(pair.secondAreaId)}`;
  return [...counts.values()].sort((a, b) => b.uses - a.uses || name(a).localeCompare(name(b)));
}

/** Each assigned visit with the same caregiver's visit just before it that day. */
function consecutive(visits: readonly Leg[]): Array<[Leg, Leg]> {
  const days = new Map<string, Leg[]>();
  for (const visit of visits) {
    if (!visit.caregiverId) {
      continue;
    }
    const day = `${visit.caregiverId}|${visit.date}`;
    days.set(day, [...(days.get(day) ?? []), visit]);
  }
  const pairs: Array<[Leg, Leg]> = [];
  for (const day of days.values()) {
    day.sort((a, b) => a.startMinute - b.startMinute);
    for (const [index, visit] of day.entries()) {
      const before = day[index - 1];
      if (before) {
        pairs.push([before, visit]);
      }
    }
  }
  return pairs;
}

/** Minutes above normal travel, which the client pays when told beforehand. */
export function extraTravel(minutes: number | null, travel: Pick<Travel, 'normalMinutes'>): number {
  return minutes === null ? 0 : Math.max(0, minutes - travel.normalMinutes);
}
