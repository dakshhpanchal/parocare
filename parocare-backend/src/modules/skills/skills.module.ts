import { DrizzleRecordStore } from '../../database/drizzle-record-store.js';
import type { DatabaseContext } from '../../database/transaction.js';
import type { AuthorizeSensitive } from '../../shared/application/ports.js';
import type { Records } from '../../shared/application/records.js';
import { SkillService, type SkillUses } from './application/skill-service.js';
import type { Skill } from './domain/skill.js';
import { skillsTable } from './infrastructure/tables.js';

export function createSkillsModule(deps: {
  database: DatabaseContext;
  records: Records;
  authorizeSensitive: AuthorizeSensitive;
  lockAgency: (tenantId: string) => Promise<void>;
  uses: SkillUses;
}) {
  const skills = {
    store: new DrizzleRecordStore<Skill>(deps.database, skillsTable, 'Skill'),
    label: 'Skill',
    audit: 'agency.skill',
  };
  return {
    skills: new SkillService(
      skills,
      deps.records,
      deps.authorizeSensitive,
      deps.lockAgency,
      deps.uses,
    ),
  };
}

export type SkillsModule = ReturnType<typeof createSkillsModule>;
