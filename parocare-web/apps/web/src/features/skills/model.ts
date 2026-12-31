import { Permission, useCan } from '@parocare/permissions';

import { useRecord, type Data } from '../records/api';

export type Skill = Data<'/api/v1/skills'>[number];

/** The agency's skills, for whoever may see caregivers or what clients need. */
export function useSkills() {
  const people = useCan(Permission.caregivers.profiles.read);
  const needs = useCan(Permission.clients.requirements.read);
  return useRecord<Skill[]>('/skills', people || needs);
}

/** The skills to choose from, with any the record already has that the list no longer holds. */
export function skillOptions(skills: readonly Skill[] | undefined, saved: readonly string[] = []) {
  const names = (skills ?? []).map((skill) => skill.name);
  const listed = new Set(names.map((name) => name.toLowerCase()));
  return [...names, ...saved.filter((name) => !listed.has(name.toLowerCase()))].map((name) => ({
    value: name,
    label: name,
  }));
}
