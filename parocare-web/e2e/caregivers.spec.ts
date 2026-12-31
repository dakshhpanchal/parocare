import { expect, test, type Page } from '@playwright/test';

import { createAgency, signIn, WEB } from './support';

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name });

async function addCaregiver(page: Page, name: string) {
  await page.getByRole('button', { name: 'New caregiver' }).click();
  const form = dialog(page, 'New caregiver');
  await form.getByLabel('Full name').fill(name);
  await form.getByLabel('Phone').fill('604-555-0100');
  await form.getByRole('button', { name: 'Add caregiver' }).click();
  await expect(form).toHaveCount(0);
}

test('needs a phone number, and finds caregivers by engagement, credential and name', async ({
  page,
}) => {
  const { email } = createAgency();
  await page.goto(`${WEB}/caregivers`);
  await signIn(page, email);

  await page.getByRole('button', { name: 'New caregiver' }).click();
  const form = dialog(page, 'New caregiver');
  await form.getByLabel('Full name').fill('Asha Patel');
  await form.getByRole('button', { name: 'Add caregiver' }).click();
  await expect(form.getByText('Enter a phone number')).toBeVisible();
  await form.getByLabel('Phone').fill('604-555-0100');
  await form.getByRole('button', { name: 'Add caregiver' }).click();
  await expect(form).toHaveCount(0);
  await addCaregiver(page, 'Noah Kim');

  await page.getByRole('link', { name: 'Noah Kim' }).click();
  await page.getByRole('tab', { name: 'Engagement' }).click();
  await page.getByRole('button', { name: 'Add engagement' }).click();
  const engagement = dialog(page, 'Add engagement');
  await engagement.getByLabel('Starts').fill('2026-01-01');
  await engagement.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name: 'Ongoing' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to caregivers' }).click();

  const asha = page.getByRole('link', { name: 'Asha Patel' });
  const noah = page.getByRole('link', { name: 'Noah Kim' });
  await page.getByLabel('Works as').selectOption('employee');
  await expect(asha).toHaveCount(0);
  await expect(noah).toBeVisible();
  await page.getByLabel('Works as').selectOption('');
  await expect(asha).toBeVisible();
  await page.getByLabel('Credentials', { exact: true }).selectOption('expired');
  await expect(page.getByText('No caregivers found')).toBeVisible();
  await page.getByLabel('Credentials', { exact: true }).selectOption('');

  await page.getByLabel('Search caregivers').fill('Asha');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(noah).toHaveCount(0);
  await page.getByLabel('Search caregivers').fill('');
  await expect(noah).toBeVisible();
  await expect(asha).toBeVisible();
});

test('verifies a credential and keeps the dates a renewal replaced', async ({ page }) => {
  const { email } = createAgency();
  await page.goto(`${WEB}/caregivers`);
  await signIn(page, email);
  await page.getByRole('button', { name: 'Credential types' }).click();
  await page.getByRole('button', { name: 'Add credential type' }).click();
  const type = dialog(page, 'Add credential type');
  await type.getByLabel('Credential name').fill('First Aid');
  await type.getByRole('button', { name: 'Save' }).click();
  await expect(dialog(page, 'Credential types')).toContainText('First Aid');
  await page.keyboard.press('Escape');
  await addCaregiver(page, 'Asha Patel');
  await page.getByRole('link', { name: 'Asha Patel' }).click();

  await page.getByRole('tab', { name: 'Credentials' }).click();
  await page.getByRole('button', { name: 'Add credential' }).click();
  const added = dialog(page, 'Add credential');
  await added.getByLabel('Expires').fill('2030-01-01');
  await added.getByRole('button', { name: 'Save' }).click();
  const row = page.getByRole('row').filter({ hasText: 'First Aid' });
  await expect(row).toContainText('Not verified');
  await row.getByRole('button', { name: /Mark as verified/ }).click();
  await expect(row).toContainText('Alex Owner');

  await row.getByRole('button', { name: 'Edit First Aid' }).click();
  const edit = dialog(page, 'Edit credential');
  await edit.getByLabel('Expires').fill('2033-01-01');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(row).toContainText('Not verified');
  await page.getByRole('button', { name: 'History' }).click();
  const history = dialog(page, 'Credential history');
  await expect(history).toContainText('Expires: Jan 1, 2030 → Jan 1, 2033');
  await expect(history).toContainText('Marked as verified');
});

test('records whole days, says which row is wrong, and confirms time off', async ({ page }) => {
  const { email } = createAgency();
  await page.goto(`${WEB}/caregivers`);
  await signIn(page, email);
  await addCaregiver(page, 'Asha Patel');
  await page.getByRole('link', { name: 'Asha Patel' }).click();

  await page.getByRole('tab', { name: 'Availability' }).click();
  await page.getByRole('button', { name: 'Add day' }).click();
  await page.getByRole('button', { name: 'Add day' }).click();
  const first = page.getByRole('group', { name: 'Weekly row 1, Monday' });
  await first.getByLabel('All day').check();
  await expect(first.getByLabel('From')).toHaveCount(0);
  await page
    .getByRole('group', { name: 'Weekly row 2, Monday' })
    .getByLabel('Day', { exact: true })
    .selectOption('2');
  const second = page.getByRole('group', { name: 'Weekly row 2, Tuesday' });
  await second.getByLabel('From').fill('22:00');
  await second.getByLabel('Until').fill('06:00');
  await page.getByRole('button', { name: 'Save availability' }).click();
  await expect(page.getByText(/Weekly row 2, Tuesday: it ends at 06:00/)).toBeVisible();
  await second.getByLabel('Until').fill('00:00');
  await expect(second).toContainText('Midnight, at the end of the day');
  await page.getByRole('button', { name: 'Save availability' }).click();
  await expect(page.getByText('Availability saved')).toBeVisible();
  await page.reload();
  await page.getByRole('tab', { name: 'Availability' }).click();
  await expect(first.getByLabel('All day')).toBeChecked();
  await expect(second.getByLabel('Until')).toHaveValue('00:00');

  await page.getByRole('tab', { name: 'Time off' }).click();
  await page.getByRole('button', { name: 'Record time off' }).click();
  const off = dialog(page, 'Record time off');
  await off.getByLabel('First day').fill('2027-02-13');
  await off.getByLabel('Last day').fill('2027-02-13');
  await off.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('button', { name: 'Approve' }).click();
  const confirm = dialog(page, 'Approve time off');
  await expect(confirm).toContainText('No visits are scheduled on these days.');
  await confirm.getByRole('button', { name: 'Approve time off' }).click();
  await expect(confirm).toHaveCount(0);
  const decided = page.getByRole('row').filter({ hasText: 'Approved' });
  await expect(decided).toContainText('Alex Owner');
});
