import { expect, test } from '@playwright/test';

import { createAgency, signIn, WEB } from './support';

const CLIENTS = [
  'name,date_of_birth,status,contact_name,contact_phone,address_line1,city,postal_code,service_frequency',
  'Imported Client,1942-03-12,active,Family Contact,604-555-0100,10 Main St,Vancouver,V5K 0A1,Weekdays',
  'Broken Date,1942-02-30,,,,,,,',
  'Imported Client,1942-03-12,,,,,,,',
].join('\n');

test('imports clients from a spreadsheet after a check', async ({ page }) => {
  const { email } = createAgency();
  await page.goto(`${WEB}/data`);
  await signIn(page, email);

  await expect(page.getByRole('heading', { name: 'Import and export' })).toBeVisible();
  await page.getByLabel('CSV file').setInputFiles({
    name: 'clients.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(CLIENTS),
  });
  await page.getByRole('button', { name: 'Check file' }).click();
  await expect(page.getByRole('status')).toContainText(
    '1 ready, 1 possible duplicates, 1 need fixing',
  );
  await expect(page.getByRole('row').filter({ hasText: 'Broken Date' })).toContainText(
    'date of birth must be a date written as YYYY-MM-DD',
  );

  await page.getByRole('button', { name: 'Import 1 ready row' }).click();
  await expect(page.getByText('Imported 1 clients.')).toBeVisible();

  await page.goto(`${WEB}/clients`);
  await expect(page.getByRole('link', { name: 'Imported Client' })).toBeVisible();
});

test('switches the schedule to a single day and searches it', async ({ page }) => {
  const { email } = createAgency();
  await page.goto(`${WEB}/schedule`);
  await signIn(page, email);

  await expect(page.getByRole('heading', { name: 'Schedule', exact: true })).toBeVisible();
  await page.getByLabel('Show').selectOption('day');
  await expect(page.getByRole('button', { name: 'Today' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next day' })).toBeVisible();
  await page.getByLabel('Search').fill('nobody at all');
  await expect(page.getByText('No visits match your search')).toBeVisible();
});
