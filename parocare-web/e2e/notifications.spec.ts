import { expect, test, type Browser, type Page } from '@playwright/test';

import { createAgency, mailedLink, PASSWORD, signIn, uniqueEmail, WEB } from './support';

test('saves agency settings and shows the new name', async ({ page }) => {
  const { email } = createAgency();
  await page.goto(`${WEB}/settings`);
  await signIn(page, email);

  const deadline = page.getByLabel('Default offer deadline (hours)');
  await expect(deadline).toHaveValue('');
  await expect(page.getByLabel('Timezone')).toHaveValue('America/Vancouver');

  await page.getByLabel('Agency display name').fill('Renamed Care');
  await page.getByLabel('Operations email').fill('ops@example.com');
  await deadline.fill('4');
  await page.getByRole('button', { name: 'Save changes' }).click();

  await expect(page.getByText('Settings saved')).toBeVisible();
  await expect(page.getByText('Alex Owner · Renamed Care')).toBeVisible();
  await page.reload();
  await expect(deadline).toHaveValue('4');
});

test('shows no follow-up section while email is working', async ({ page }) => {
  const { email } = createAgency();
  await page.goto(`${WEB}/notifications`);
  await signIn(page, email);

  await expect(page.getByText('No notifications yet')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Phone follow-up needed' })).toHaveCount(0);
});

/** Signs an owner in on Staff, and has the scheduler they invite activate their account. */
async function acceptedInvitation(page: Page, browser: Browser) {
  const owner = createAgency();
  const email = uniqueEmail('scheduler');
  await page.goto(`${WEB}/staff`);
  await signIn(page, owner.email);
  await page.getByRole('button', { name: 'Invite staff' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill('Jordan Lee');
  await dialog.getByLabel('Email').fill(email);
  await dialog.getByRole('button', { name: 'Send invite' }).click();

  const staff = await (await browser.newContext()).newPage();
  await staff.goto(await mailedLink(email));
  await staff.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await staff.getByLabel('Confirm password').fill(PASSWORD);
  await staff.getByRole('button', { name: 'Activate account' }).click();
  await expect(staff.getByRole('heading', { name: 'Operations home' })).toBeVisible();
  await staff.context().close();
}

test('notifies the inviter when an invitation is accepted', async ({ page, browser }) => {
  await acceptedInvitation(page, browser);

  await page.reload();
  const link = page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: /Notifications/ });
  await expect(link).toContainText('1 unread');
  await link.click();
  const inbox = page.getByRole('list', { name: 'Notifications' });
  await expect(inbox).toContainText('Jordan Lee activated their account.');

  await page.getByRole('button', { name: 'Mark all read' }).click();
  await expect(link).not.toContainText('unread');
  await page.getByRole('link', { name: 'Open: Invitation accepted' }).click();
  await expect(page.getByRole('heading', { name: 'Jordan Lee' })).toBeVisible();
});

test('hides notices offline after five minutes, and keeps one marked read meanwhile', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await acceptedInvitation(page, browser);
  // Time still runs by itself; the test can also skip ahead.
  await page.clock.install();
  await page.goto(`${WEB}/notifications`);
  const notice = page.getByText('Jordan Lee activated their account.');
  const unread = page.getByRole('navigation', { name: 'Main' }).getByText(/unread/);
  await expect(notice).toBeVisible();
  await expect(unread).toHaveCount(1);

  await page.context().setOffline(true);
  await page.getByRole('button', { name: 'Mark read: Invitation accepted' }).click();
  await page.clock.fastForward('04:00');
  await expect(notice).toBeVisible();
  await page.clock.fastForward('01:00');
  await expect(page.getByText('We can’t confirm your access right now')).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Open: Invitation accepted' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();

  await page.context().setOffline(false);
  await expect(notice).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: /^Mark read/ })).toHaveCount(0);
  await expect(unread).toHaveCount(0);
});
