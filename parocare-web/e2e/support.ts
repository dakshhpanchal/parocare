import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { expect, type Page } from '@playwright/test';

import { mailDirectory } from '../playwright.config';

const backend = path.resolve(import.meta.dirname, '../../parocare-backend');

export const PASSWORD = 'correct-horse-battery';
export const WEB = 'http://localhost:3001';

export function uniqueEmail(label: string): string {
  return `${label}-${randomUUID()}@example.com`;
}

/** A fresh agency per test, so tests never see each other's rows. */
export function createAgency(): { email: string; agency: string } {
  const email = uniqueEmail('owner');
  const agency = `E2E ${randomUUID().slice(0, 8)}`;
  execFileSync(
    'npx',
    [
      'tsx',
      'src/scripts/provision.ts',
      'agency',
      '--name',
      agency,
      '--email',
      email,
      '--owner',
      'Alex Owner',
    ],
    { cwd: backend, env: { ...process.env, OWNER_PASSWORD: PASSWORD } },
  );
  return { email, agency };
}

export function createPlatformOperator(): { email: string } {
  const email = uniqueEmail('platform-operator');
  execFileSync(
    'npx',
    ['tsx', 'src/scripts/provision.ts', 'operator', '--email', email, '--name', 'Support Operator'],
    { cwd: backend, env: { ...process.env, OPERATOR_PASSWORD: PASSWORD } },
  );
  return { email };
}

export function createActiveAgency(): { email: string; agency: string } {
  const email = uniqueEmail('active-owner');
  const agency = `E2E ${randomUUID().slice(0, 8)}`;
  execFileSync(
    'npx',
    [
      'tsx',
      'src/scripts/provision.ts',
      'agency',
      '--name',
      agency,
      '--email',
      email,
      '--owner',
      'Alex Owner',
    ],
    { cwd: backend, env: { ...process.env, OWNER_PASSWORD: PASSWORD } },
  );
  return { email, agency };
}

/** Waits for the newest message to an address and returns its link. */
export async function mailedLink(address: string): Promise<string> {
  let link = '';
  await expect
    .poll(
      async () => {
        const files = await readdir(mailDirectory).catch(() => []);
        for (const file of files) {
          const mail = JSON.parse(await readFile(path.join(mailDirectory, file), 'utf8')) as {
            to: string;
            text: string;
          };
          if (mail.to === address) {
            link = mail.text.match(/http\S+#token=[\w-]+/)?.[0] ?? '';
          }
        }
        return link;
      },
      { timeout: 15_000 },
    )
    .not.toBe('');
  return link;
}

export async function signIn(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Owners, Admins and operators get a code step; the test API runs in demo mode, so the code is shown.
  const demo = page.getByText(/Demo mode: your code is/);
  const done = await Promise.race([
    demo.waitFor().then(() => 'code' as const),
    page.waitForURL((url) => !url.pathname.startsWith('/login')).then(() => 'in' as const),
    page
      .getByRole('alert')
      .filter({ hasText: /incorrect|disabled|suspended/i })
      .waitFor()
      .then(() => 'refused' as const),
  ]);
  if (done === 'code') {
    const code = (await demo.locator('strong').textContent())?.trim() ?? '';
    await page.getByLabel('Sign-in code').fill(code);
    await page.getByRole('button', { name: 'Verify and sign in' }).click();
  }
}

/** From an open client with an address: adds someone to reach, then makes the client active. */
export async function activateClient(page: Page): Promise<void> {
  await page.getByRole('tab', { name: 'Contacts' }).click();
  await page.getByRole('button', { name: 'Add contact' }).click();
  const contact = page.getByRole('dialog', { name: 'Add contact' });
  await contact.getByLabel('Name').fill('David Chen');
  await contact.getByLabel('Phone').fill('604-555-0100');
  await contact.getByRole('button', { name: 'Save' }).click();
  // The first contact is the primary one without being asked.
  await expect(page.getByRole('cell', { name: 'David Chen (primary)' })).toBeVisible();
  await page.getByRole('button', { name: 'Change status' }).click();
  const status = page.getByRole('dialog', { name: 'Change client status' });
  await status.getByLabel('New status').selectOption('active');
  await status.getByLabel('Reason').fill('Agreement signed');
  await status.getByRole('button', { name: 'Confirm status' }).click();
  await expect(status).toHaveCount(0);
}
