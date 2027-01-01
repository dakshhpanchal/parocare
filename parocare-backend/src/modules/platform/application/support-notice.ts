import type { Notifier } from '../../../shared/notifications/ports.js';
import type { AgencyClock } from '../../../shared/time/agency-clock.js';
import type { SupportNotice } from './support-session-service.js';

/**
 * Tells every owner, in the app and by email, that Parocare support opened the agency's
 * records. The reason may name a client, so the email leaves it out.
 */
export function supportNotice(deps: {
  notifier: Notifier;
  owners: (tenantId: string) => Promise<string[]>;
  clock: AgencyClock;
}): SupportNotice {
  return async ({ tenantId, operatorName, justification, expiresAt }) => {
    const userIds = await deps.owners(tenantId);
    if (userIds.length === 0) return;
    const until = (await deps.clock.text(tenantId, expiresAt)).slice(11, 16);
    const opening = `${operatorName} from Parocare support opened your agency's records, read-only, until ${until} at the latest.`;
    await deps.notifier.notify({
      tenantId,
      userIds,
      category: 'staff',
      title: 'Parocare support is looking at your records',
      body: `${opening} Reason given: ${justification}`,
      emailBody: `${opening} Sign in to Parocare to read the reason they gave. Every page they open is recorded. If you did not expect this, reply to this email.`,
      email: true,
    });
  };
}
