import type { Data } from '../../records/api';
import { useRecord } from '../../records/api';

export type AreaList = Data<'/api/v1/agency/areas'>;
export type Area = AreaList['areas'][number];

/** The agency's areas. Empty for anyone who may not read settings. */
export function useAreas(enabled = true) {
  return useRecord<AreaList>('/agency/areas', enabled);
}

export function areaOptions(list: AreaList | undefined, blank = 'No area') {
  return [
    { value: '', label: blank },
    ...(list?.areas ?? []).map((area) => ({ value: area.id, label: area.name })),
  ];
}

export function areaName(list: AreaList | undefined, id: string | null): string | null {
  return list?.areas.find((area) => area.id === id)?.name ?? null;
}
