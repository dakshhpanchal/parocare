import { expect, test, type Page } from '@playwright/test';

import { createAgency, createPlatformOperator, PASSWORD, signIn, WEB } from './support';

const ADMIN = 'http://localhost:3002';

/** Collects whatever the content security policy blocks on this page. */
function blockedOn(page: Page): string[] {
  const blocked: string[] = [];
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) {
      blocked.push(message.text());
    }
  });
  return blocked;
}

for (const { app, url } of [
  { app: 'agency app', url: WEB },
  { app: 'admin portal', url: ADMIN },
]) {
  test(`${app} pages carry the security headers`, async ({ request }) => {
    const first = await request.get(`${url}/login`);
    const headers = first.headers();
    expect(headers).toMatchObject({
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'permissions-policy': 'camera=(), geolocation=(), microphone=(), payment=(), usb=()',
    });
    expect(headers['x-powered-by']).toBeUndefined();

    const policy = headers['content-security-policy'] ?? '';
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("connect-src 'self' http://localhost:3000;");
    const nonce = /'nonce-([^']+)'/.exec(policy)?.[1] ?? '';
    expect(await first.text()).toContain(`nonce="${nonce}"`);
    const second = await request.get(`${url}/login`);
    expect(second.headers()['content-security-policy']).not.toContain(nonce);
  });

  test(`${app} does not run a script added to the page`, async ({ page }) => {
    const blocked = blockedOn(page);
    await page.goto(`${url}/login`);
    await expect(page.getByLabel('Email')).toBeVisible();
    await page.evaluate(() => {
      const holder = document.createElement('div');
      holder.innerHTML = '<img src="/missing.png" onerror="document.title = \'injected\'">';
      document.body.append(holder);
    });
    await expect.poll(() => blocked.length).toBeGreaterThan(0);
    await expect(page).not.toHaveTitle('injected');
  });
}

test('the policy blocks nothing the agency app needs', async ({ page }) => {
  const blocked = blockedOn(page);
  const owner = createAgency();
  await page.goto(`${WEB}/login`);
  await signIn(page, owner.email, PASSWORD);
  await expect(page).toHaveURL(`${WEB}/`);
  for (const path of ['/schedule', '/clients', '/caregivers', '/reports', '/settings']) {
    await page.goto(`${WEB}${path}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  }
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Settings saved')).toBeVisible();
  expect(blocked).toEqual([]);
});

test('the policy blocks nothing the admin portal needs', async ({ page }) => {
  const blocked = blockedOn(page);
  const operator = createPlatformOperator();
  await page.goto(`${ADMIN}/login`);
  await signIn(page, operator.email, PASSWORD);
  await expect(page).toHaveURL(/\/agencies$/);
  await page.goto(`${ADMIN}/support-sessions`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(blocked).toEqual([]);
});
