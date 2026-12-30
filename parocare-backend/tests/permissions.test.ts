import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { effectivePermissions, ROLES } from '../src/modules/identity/domain/roles.js';
import { AGENCY_PERMISSIONS, PLATFORM_PERMISSIONS } from '../src/shared/auth/permissions.js';

describe('permissions', () => {
  it('matches the web catalog exactly', async () => {
    const source = await readFile(
      new URL('../../parocare-web/packages/permissions/src/catalog.ts', import.meta.url),
      'utf8',
    );
    const web = [...source.matchAll(/'([a-zA-Z]+\.[a-zA-Z]+\.[a-zA-Z]+)'/g)].map(
      (match) => match[1],
    );

    expect([...AGENCY_PERMISSIONS, ...PLATFORM_PERMISSIONS].sort()).toEqual(web.sort());
  });

  it('gives each role only agency permissions', () => {
    for (const role of Object.values(ROLES)) {
      expect(role.permissions.filter((item) => !AGENCY_PERMISSIONS.includes(item))).toEqual([]);
    }
  });

  it('keeps protected actions role-only even for stored legacy extras', () => {
    const restricted = [
      'scheduling.assignments.override',
      'caregivers.profiles.linkAccount',
      'timesheets.periods.approve',
    ];
    const extras = [...restricted, 'identity.accounts.read'];
    const ordinary = effectivePermissions(['scheduler', 'caregiver'], extras);
    expect(ordinary).toContain('identity.accounts.read');
    expect(ordinary).toContain('selfService.schedule.read');
    for (const p of restricted) {
      expect(ordinary).not.toContain(p);
      expect(effectivePermissions(['admin', 'caregiver'], [])).toContain(p);
    }
  });

  it('limits caregivers to their own records', () => {
    expect(
      ROLES.caregiver.permissions.filter(
        (item) => !item.startsWith('selfService.') && !item.startsWith('notifications.inbox.'),
      ),
    ).toEqual([]);
  });

  it('keeps approval, staff and agency changes away from schedulers', () => {
    for (const permission of [
      'timesheets.periods.approve',
      'billing.agreements.update',
      'identity.accounts.read',
      'identity.grants.update',
      'agency.settings.update',
    ]) {
      expect(ROLES.scheduler.permissions).not.toContain(permission);
    }
  });
});
