import { expect, test, type Page } from '@playwright/test';

import { createAgency, signIn, WEB } from './support';

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name });

async function openClients(page: Page) {
  const { email } = createAgency();
  await page.goto(`${WEB}/clients`);
  await signIn(page, email);
}

/** Fills in the New client form for an active client, without sending it. */
async function activeClient(page: Page, name: string) {
  await page.getByRole('button', { name: 'New client' }).click();
  const form = dialog(page, 'New client');
  await form.getByLabel('Full name').fill(name);
  await form.getByLabel('Date of birth').fill('1942-03-12');
  await form.getByLabel('Allergies').fill('Penicillin');
  await form.getByLabel('Starting status').selectOption('active');
  await form.getByLabel('Contact name').fill('David Chen');
  await form.getByLabel('Contact phone').fill('604-555-0100');
  await form.getByLabel('Street address').fill('1412 Oak Street');
  await form.getByLabel('City').fill('Vancouver');
  await form.getByLabel('Postal code').fill('V6H 1C1');
  return form;
}

test('adds an active client with a contact and address, and warns about a second one', async ({
  page,
}) => {
  await openClients(page);
  await page.getByRole('button', { name: 'New client' }).click();
  const empty = dialog(page, 'New client');
  await expect(empty.getByText('The caregiver sees this on each visit')).toBeVisible();
  await empty.getByLabel('Full name').fill('Margaret Chen');
  await empty.getByLabel('Starting status').selectOption('active');
  await empty.getByRole('button', { name: 'Add client' }).click();
  await expect(empty.getByText('Enter the street address')).toBeVisible();
  await empty.getByRole('button', { name: 'Cancel' }).click();

  const first = await activeClient(page, 'Margaret Chen');
  await first.getByRole('button', { name: 'Add client' }).click();
  await expect(first).toHaveCount(0);

  const second = await activeClient(page, 'margaret chen');
  await second.getByRole('button', { name: 'Add client' }).click();
  await expect(second.getByRole('alert')).toContainText('may be a client you already have');
  await second.getByRole('button', { name: 'Add anyway' }).click();
  await expect(second).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: /margaret chen/i })).toHaveCount(2);
});

test('keeps who changed health details and status, with the expected return', async ({ page }) => {
  await openClients(page);
  const form = await activeClient(page, 'Margaret Chen');
  await form.getByRole('button', { name: 'Add client' }).click();
  await page.getByRole('link', { name: 'Margaret Chen' }).click();

  await page.getByRole('button', { name: 'Edit profile' }).click();
  const profile = dialog(page, 'Edit profile');
  await profile.getByLabel('Allergies').fill('Penicillin and latex');
  await profile.getByRole('button', { name: 'Save' }).click();
  await expect(profile).toHaveCount(0);
  await page.getByRole('tab', { name: 'Health history' }).click();
  const change = page.getByRole('row').filter({ hasText: 'Penicillin and latex' });
  await expect(change).toContainText('Alex Owner');

  await page.getByRole('button', { name: 'Change status' }).click();
  const status = dialog(page, 'Change client status');
  await expect(status.getByLabel('New status')).toHaveValue('');
  await expect(status.getByRole('option', { name: 'Inquiry' })).toHaveCount(0);
  await status.getByLabel('New status').selectOption('hospitalized');
  await status.getByLabel('Expected return').fill('2099-01-10');
  await status.getByLabel('Reason').fill('Admitted');
  await status.getByRole('button', { name: 'Confirm status' }).click();
  await expect(page.getByText('Expected return: Jan 10, 2099')).toBeVisible();

  await page.getByRole('button', { name: 'Change expected return' }).click();
  const later = dialog(page, 'Change expected return');
  await later.getByLabel('Expected return').fill('2099-02-20');
  await later.getByLabel('Reason').fill('Longer stay');
  await later.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Expected return: Feb 20, 2099')).toBeVisible();
  await page.getByRole('tab', { name: 'Status history' }).click();
  const stay = page.getByRole('row').filter({ hasText: 'Longer stay' });
  await expect(stay).toContainText('Alex Owner');
});

test('always keeps one primary contact', async ({ page }) => {
  await openClients(page);
  const form = await activeClient(page, 'Margaret Chen');
  await form.getByRole('button', { name: 'Add client' }).click();
  await page.getByRole('link', { name: 'Margaret Chen' }).click();
  await page.getByRole('tab', { name: 'Contacts' }).click();
  await expect(page.getByRole('cell', { name: 'David Chen (primary)' })).toBeVisible();

  const add = async (name: string, phone: string) => {
    await page.getByRole('button', { name: 'Add contact' }).click();
    const contact = dialog(page, 'Add contact');
    await contact.getByLabel('Name').fill(name);
    await contact.getByLabel('Phone').fill(phone);
    await contact.getByRole('button', { name: 'Save' }).click();
    return contact;
  };
  await expect(await add('Amy Chen', '604-555-0101')).toHaveCount(0);
  await expect(await add('Ben Chen', '604-555-0102')).toHaveCount(0);
  const again = await add('amy chen', '(604) 555-0101');
  await expect(again.getByRole('alert')).toContainText('already a contact');
  await again.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Remove David Chen' }).click();
  const remove = dialog(page, 'Remove David Chen');
  await remove.getByLabel('New primary contact').selectOption({ label: 'Ben Chen' });
  await remove.getByRole('button', { name: 'Remove contact' }).click();
  await expect(page.getByRole('cell', { name: 'Ben Chen (primary)' })).toBeVisible();
});
