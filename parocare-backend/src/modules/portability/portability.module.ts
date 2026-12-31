import type { Records } from '../../shared/application/records.js';
import type { CaregiversModule } from '../caregivers/caregivers.module.js';
import type { ClientsModule } from '../clients/clients.module.js';
import type { SkillsModule } from '../skills/skills.module.js';
import type { SchedulingModule } from '../scheduling/scheduling.module.js';
import { PortabilityService } from './application/portability-service.js';

export function createPortabilityModule(deps: {
  records: Records;
  clients: ClientsModule;
  caregivers: CaregiversModule;
  scheduling: SchedulingModule;
  skills: SkillsModule;
  lockAgency: (tenantId: string) => Promise<void>;
}) {
  return {
    portability: new PortabilityService(
      deps.records,
      deps.clients.clients,
      deps.caregivers.caregivers,
      deps.scheduling.scheduling,
      deps.clients.lookup,
      deps.caregivers.lookup,
      (...args) => deps.skills.skills.unknown(...args),
      deps.lockAgency,
    ),
  };
}

export type PortabilityModule = ReturnType<typeof createPortabilityModule>;
