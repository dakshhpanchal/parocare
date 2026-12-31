import type { paths } from '@parocare/api';

import type { Data, Write } from '../../records/api';

export type Week = Data<'/api/v1/schedule/week'>;
export type Visit = Week['visits'][number];
export type Person = Data<'/api/v1/schedule/people'>[number];
export type Check = Data<'/api/v1/schedule/check', 'post'>;
export type EditResult =
  paths['/api/v1/schedule/visits/{id}']['put']['responses'][200]['content']['application/json']['data'];
export type TimeImpact = Data<'/api/v1/schedule/visits/{id}/time-impact'>;

export function withPhoneList(message: string, answer: unknown) {
  const { unreachable } = answer as Partial<EditResult>;
  return unreachable?.length
    ? `${message}. Please phone ${unreachable.join(', ')}. See Notifications for details.`
    : message;
}

export type Summary = Data<'/api/v1/schedule/publication'>;
export type Evidence = Data<'/api/v1/schedule/visits/{id}/evidence'>;
export type Change = Data<'/api/v1/schedule/visits/{id}/changes'>[number];

export type Tone = 'assigned' | 'open' | 'problem' | 'done' | 'cancelled';

export function toneOf(visit: Visit): Tone {
  if (visit.status === 'cancelled') {
    return 'cancelled';
  }
  if (visit.problems.length > 0) {
    return 'problem';
  }
  if (visit.status !== 'scheduled') {
    return 'done';
  }
  return visit.caregiverId ? 'assigned' : 'open';
}

/** Travel to check: never blocks, but worth a look. */
export function hasWarnings(visit: Visit): boolean {
  return visit.status === 'scheduled' && visit.warnings.length > 0;
}

export const TONE_LABELS: Record<Tone, string> = {
  assigned: 'Assigned',
  open: 'Open',
  problem: 'Problem',
  done: 'Started or done',
  cancelled: 'Cancelled',
};

export type View = 'client' | 'caregiver' | 'open' | 'problems';

export type Row = { key: string; label: string; visits: Visit[] };

/** Groups a week for display: by client or by caregiver, or only what needs attention. */
export function rowsFor(view: View, visits: readonly Visit[]): Row[] {
  const shown = visits.filter((visit) => {
    const tone = toneOf(visit);
    if (view === 'open') {
      return tone !== 'cancelled' && tone !== 'done' && !visit.caregiverId;
    }
    return view === 'problems' ? tone === 'problem' || hasWarnings(visit) : true;
  });
  const rows = new Map<string, Row>();
  for (const visit of shown) {
    const byCaregiver = view === 'caregiver';
    const key = byCaregiver ? (visit.caregiverId ?? '') : visit.clientId;
    const label = byCaregiver ? (visit.caregiverName ?? 'Open shifts') : visit.clientName;
    const row = rows.get(key) ?? { key, label, visits: [] };
    row.visits.push(visit);
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) =>
    a.key === '' ? -1 : b.key === '' ? 1 : a.label.localeCompare(b.label),
  );
}

/** Visits whose client, caregiver or service contains the text, ignoring case. */
export function searchVisits(visits: readonly Visit[], text: string): Visit[] {
  const wanted = text.trim().toLowerCase();
  if (!wanted) return [...visits];
  return visits.filter((visit) =>
    [visit.clientName, visit.caregiverName, visit.service].some((value) =>
      value?.toLowerCase().includes(wanted),
    ),
  );
}

/** Takes the caregiver off and changes nothing else. A published visit needs a reason. */
export function makeOpen(visit: Visit, changeReason: string | null): Write {
  const { locationId, startMinute, endMinute, service, instructions, date, version } = visit;
  return {
    method: 'PUT',
    path: `/schedule/visits/${visit.id}`,
    body: {
      ...{ locationId, startMinute, endMinute, service, instructions, date, version },
      caregiverId: null,
      scope: 'this',
      overrideReason: null,
      changeReason,
    },
  };
}

/** Nobody can be put on a visit while its client is not receiving care. */
export const clientPaused = (visit: Pick<Visit, 'problems'>): boolean =>
  visit.problems.some((problem) => problem.code === 'clientNotActive');
