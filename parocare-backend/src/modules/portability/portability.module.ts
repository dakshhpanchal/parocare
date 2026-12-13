import type { Records } from '../../shared/application/records.js';
import type { CaregiversModule } from '../caregivers/caregivers.module.js';
import type { ClientsModule } from '../clients/clients.module.js';
import type { SchedulingModule } from '../scheduling/scheduling.module.js';
import { PortabilityService } from './application/portability-service.js';

export function createPortabilityModule(deps: {
  records: Records;
  clients: ClientsModule;
  caregivers: CaregiversModule;
  scheduling: SchedulingModule;
}) {
  return {
    portability: new PortabilityService(
      deps.records,
      deps.clients.clients,
      deps.caregivers.caregivers,
      deps.scheduling.scheduling,
      deps.clients.lookup,
      deps.caregivers.lookup,
    ),
  };
}

export type PortabilityModule = ReturnType<typeof createPortabilityModule>;
