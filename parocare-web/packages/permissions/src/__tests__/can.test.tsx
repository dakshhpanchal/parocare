// @vitest-environment jsdom
import { createSessionStore, SessionProvider } from '@parocare/auth';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { PlatformPermission } from '../catalog';
import { Can } from '../components/can';

afterEach(cleanup);

describe('Can', () => {
  it('reads the session of the app that provides it', async () => {
    const admin = createSessionStore('parocare.admin.session');
    localStorage.setItem(
      'parocare.web.session',
      JSON.stringify({ state: { permissions: [] }, version: 0 }),
    );
    localStorage.setItem(
      'parocare.admin.session',
      JSON.stringify({
        state: { permissions: [PlatformPermission.agencies.read] },
        version: 0,
      }),
    );

    render(
      <SessionProvider store={admin}>
        <Can need={PlatformPermission.agencies.read} fallback={<p>hidden</p>}>
          <p>visible</p>
        </Can>
      </SessionProvider>,
    );

    expect(await screen.findByText('visible')).toBeDefined();
    localStorage.clear();
  });
});
