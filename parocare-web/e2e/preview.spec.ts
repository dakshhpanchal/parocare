import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

import { expect, test } from '@playwright/test';

const backend = path.resolve(import.meta.dirname, '../../parocare-backend');

/** A fresh tenant per call, so tests never see each other's rows. */
function mintToken(permissions: string): string {
  return execFileSync(
    'npx',
    ['tsx', 'src/scripts/dev-token.ts', '--tenant', randomUUID(), '--permissions', permissions],
    { cwd: backend, encoding: 'utf8' },
  ).trim();
}

test('agency app lists users through the API client', async ({ page, request }) => {
  const token = mintToken('users.create,users.read,identity.accounts.read');
  const email = `ada-${randomUUID()}@example.com`;
  const created = await request.post('http://localhost:3000/api/v1/users', {
    headers: { authorization: `Bearer ${token}` },
    data: { email, name: 'Ada Lovelace', password: 'correct-horse-battery' },
  });
  expect(created.status()).toBe(201);

  await page.goto('http://localhost:3001/dev/preview');
  await page.getByLabel('Development token').fill(token);
  await page.getByRole('button', { name: 'Use token' }).click();

  await expect(page.getByRole('cell', { name: email })).toBeVisible();
  await expect(page.getByText('Page 1 of 1 · 1 total')).toBeVisible();
  const navigation = page.getByRole('navigation', { name: 'Main' });
  await expect(navigation.getByRole('link')).toHaveText(['Staff']);

  await page.getByLabel('Search users').fill('nobody');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByText('No users found')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('cell', { name: email })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Development token')).toBeVisible();
});

test('agency app shows no access without the permission', async ({ page }) => {
  await page.goto('http://localhost:3001/dev/preview');
  await page.getByLabel('Development token').fill(mintToken('users.create'));
  await page.getByRole('button', { name: 'Use token' }).click();

  await expect(page.getByText('You don’t have access')).toBeVisible();
});

test('mobile menu opens and the page does not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('http://localhost:3001/dev/preview');
  await page.getByLabel('Development token').fill(mintToken('users.read,identity.accounts.read'));
  await page.getByRole('button', { name: 'Use token' }).click();
  await expect(page.getByText('No users found')).toBeVisible();

  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.getByRole('dialog').getByRole('link', { name: 'Staff' })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test('admin portal reads service status through the API client', async ({ page }) => {
  await page.goto('http://localhost:3002/dev/preview');

  await expect(page.getByRole('row', { name: 'API up' })).toBeVisible();
  await expect(page.getByRole('row', { name: 'Database ready' })).toBeVisible();
});
