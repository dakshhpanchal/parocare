import { expect, test, type Page } from '@playwright/test';

import { createAgency, mailedLink, PASSWORD, signIn, uniqueEmail, WEB } from './support';

const mainNav = (page: Page) => page.getByRole('navigation', { name: 'Main' });

test('signs in, returns to the requested page, survives a reload and signs out', async ({
  page,
  context,
}) => {
  const { email, agency } = createAgency();

  await page.goto(`${WEB}/staff`);
  await expect(page).toHaveURL(`${WEB}/login?next=%2Fstaff`);
  await signIn(page, email, 'wrong-password-123');
  await expect(page.getByRole('alert').filter({ hasText: 'incorrect' })).toBeVisible();
  await signIn(page, email);

  await expect(page).toHaveURL(`${WEB}/staff`);
  await expect(page.getByRole('cell', { name: email })).toBeVisible();
  await expect(page.getByText(`Alex Owner · ${agency}`)).toBeVisible();

  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(stored).not.toContain('eyJ');
  const cookie = (await context.cookies('http://localhost:3000/api/v1/auth/refresh')).find(
    (item) => item.name === 'parocare_refresh',
  );
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Strict' });

  await page.reload();
  await expect(page.getByRole('cell', { name: email })).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await page.goto(`${WEB}/staff`);
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

test('an invitation cannot follow a shared refresh cookie into another agency', async ({
  page,
  context,
}) => {
  const first = createAgency();
  const second = createAgency();
  const recipient = uniqueEmail('cross-tab');
  await page.goto(`${WEB}/staff`);
  await signIn(page, first.email);
  await page.getByRole('button', { name: 'Invite staff' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill('Jordan Lee');
  await dialog.getByLabel('Email').fill(recipient);

  // Hold the first tab's request until its sign-in has been revoked. Both
  // the 401 and the refresh then come from the real API.
  const other = await context.newPage();
  await other.goto(`${WEB}/staff`);
  await expect(other.getByRole('cell', { name: first.email })).toBeVisible();
  let writes = 0;
  let release!: () => void;
  const resume = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/v1/identity/accounts', async (route) => {
    if (route.request().method() === 'POST') {
      writes++;
      await resume;
    }
    await route.continue();
  });
  await dialog.getByRole('button', { name: 'Send invite' }).click();
  await expect.poll(() => writes).toBe(1);
  try {
    await other.getByRole('button', { name: 'Sign out' }).click();
    await signIn(other, second.email);
    await expect(other.getByText(`Alex Owner · ${second.agency}`)).toBeVisible();
  } finally {
    release();
  }
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  expect(writes).toBe(1);
  await other.goto(`${WEB}/staff`);
  await expect(other.getByRole('cell', { name: second.email })).toBeVisible();
  await expect(other.getByRole('cell', { name: recipient })).toHaveCount(0);
});

test('invites, activates, changes permissions and deactivates', async ({ page, browser }) => {
  const owner = createAgency();
  const email = uniqueEmail('scheduler');
  await page.goto(`${WEB}/staff`);
  await signIn(page, owner.email);

  await page.getByRole('button', { name: 'Invite staff' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill('Jordan Lee');
  await dialog.getByLabel('Email').fill(email);
  await dialog.getByRole('button', { name: 'Send invite' }).click();
  const row = page.getByRole('row').filter({ hasText: email });
  await expect(row).toContainText('Invited');

  const staff = await (await browser.newContext()).newPage();
  await staff.goto(await mailedLink(email));
  await expect(staff.getByText(`${owner.agency} · ${email}`)).toBeVisible();
  await staff.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await staff.getByLabel('Confirm password').fill(PASSWORD);
  await staff.getByRole('button', { name: 'Activate account' }).click();

  await expect(mainNav(staff).getByRole('link', { name: 'Schedule' })).toBeVisible();
  await expect(mainNav(staff).getByRole('link', { name: 'Staff' })).toHaveCount(0);
  await staff.goto(`${WEB}/staff`);
  await expect(staff.getByText('You don’t have access')).toBeVisible();

  await page.getByRole('link', { name: 'Jordan Lee' }).click();
  const identity = page.getByRole('group', { name: 'Identity' });
  await identity.getByLabel('Accounts: read').check();
  await page.getByRole('button', { name: 'Save permissions' }).click();
  await expect(page.getByText('Permissions saved')).toBeVisible();
  await expect(identity.getByLabel('Accounts: read')).toBeChecked();

  await staff.reload();
  await expect(staff.getByRole('cell', { name: email })).toBeVisible();

  await page.getByRole('button', { name: 'Deactivate' }).click();
  await page.getByRole('button', { name: 'Deactivate account' }).click();
  await expect(page.getByRole('button', { name: 'Reactivate' })).toBeVisible();

  await staff.reload();
  await expect(staff.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await staff.context().close();
});

test('resets a forgotten password', async ({ page }) => {
  const { email } = createAgency();
  await page.goto(`${WEB}/login`);
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  // The sign-in page has an Email field too, so wait for the new page.
  await expect(page.getByRole('heading', { name: 'Reset password' })).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByText('a reset link is on its way')).toBeVisible();

  await page.goto(await mailedLink(email));
  await page.getByLabel('New password').fill('a-brand-new-password');
  await page.getByLabel('Confirm password').fill('a-brand-new-password');
  await page.getByRole('button', { name: 'Change password' }).click();
  await expect(page.getByText('Your password was changed')).toBeVisible();

  await page.getByRole('link', { name: 'Back to sign in' }).click();
  await signIn(page, email, 'a-brand-new-password');
  await expect(page.getByRole('heading', { name: 'Operations home' })).toBeVisible();
});

test('rejects a broken invitation link', async ({ page }) => {
  await page.goto(`${WEB}/accept-invite#token=this-token-does-not-exist-at-all`);

  await expect(page.getByText('This link is no longer valid')).toBeVisible();
});

test('works at phone width without sideways scrolling', async ({ page }) => {
  const { email } = createAgency();
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`${WEB}/login`);
  await signIn(page, email);

  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('dialog').getByRole('link', { name: 'Staff' }).click();
  await expect(page.getByRole('cell', { name: email })).toBeVisible();
  await page.getByRole('link', { name: 'Alex Owner' }).click();
  await expect(page.getByRole('button', { name: 'Save permissions' })).toBeVisible();

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});

test('an Owner confirms sign-in with a 6-digit code', async ({ page }) => {
  const { email } = createAgency();

  await page.goto(`${WEB}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  const code = (await page
    .getByText(/Demo mode: your code is/)
    .locator('strong')
    .textContent())!;
  const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
  await page.getByLabel('Sign-in code').fill(wrong);
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'tries left' })).toBeVisible();

  await page.getByLabel('Sign-in code').fill(code);
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
});

test('filters staff, renames an invitee, and restores a pending invitation', async ({ page }) => {
  const owner = createAgency();
  const email = uniqueEmail('pending');
  await page.goto(`${WEB}/staff`);
  await signIn(page, owner.email);
  await page.getByRole('link', { name: 'Alex Owner' }).click();
  await expect(page.getByRole('checkbox', { name: 'Owner', exact: true })).toBeDisabled();
  await page.getByRole('link', { name: 'Back to staff' }).click();
  await page.getByRole('button', { name: 'Invite staff' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill('Robin Lee');
  await dialog.getByLabel('Email').fill(email);
  await dialog.getByRole('button', { name: 'Send invite' }).click();
  await expect(page.getByRole('link', { name: 'Robin Lee' })).toBeVisible();
  await page.getByLabel('Account status').selectOption('invited');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Alex Owner' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Robin Lee' }).click();
  await page.getByRole('button', { name: 'Edit name' }).click();
  await dialog.getByLabel('Full name').fill('Robin Smith');
  await dialog.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByRole('heading', { name: 'Robin Smith' })).toBeVisible();
  await page.getByRole('button', { name: 'Deactivate', exact: true }).click();
  await dialog.getByRole('button', { name: 'Deactivate account' }).click();
  await page.getByRole('button', { name: 'Reactivate and invite', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Send invitation again' })).toBeVisible();
  await page.getByLabel('Search permissions').fill('identity.accounts.read');
  await expect(page.getByLabel('Accounts: read')).toBeVisible();
  await expect(page.getByLabel('Accounts: update')).toHaveCount(0);
});

test('permission search requires an explicit save and invitation access keeps the directory private', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const owner = createAgency();
  const email = uniqueEmail('inviter');
  await page.goto(`${WEB}/staff`);
  await signIn(page, owner.email);
  await page.getByRole('button', { name: 'Invite staff' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill('Sam Inviter');
  await dialog.getByLabel('Email').fill(email);
  await dialog.getByRole('button', { name: 'Send invite' }).click();
  await page.getByRole('link', { name: 'Sam Inviter' }).click();
  const search = page.getByLabel('Search permissions');
  await search.fill('identity.accounts.invite');
  await page.getByLabel('Accounts: invite').check();
  let grantsWrites = 0;
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().endsWith('/grants')) grantsWrites += 1;
  });
  await search.press('Enter');
  await expect(search).toBeFocused();
  expect(grantsWrites).toBe(0);
  const save = page.getByRole('button', { name: 'Save permissions' });
  await save.focus();
  await save.press('Enter');
  await expect(page.getByText('Permissions saved')).toBeVisible();
  expect(grantsWrites).toBe(1);

  const context = await browser.newContext();
  try {
    const delegate = await context.newPage();
    let directoryReads = 0;
    delegate.on('request', (request) => {
      if (
        request.method() === 'GET' &&
        new URL(request.url()).pathname === '/api/v1/identity/accounts'
      )
        directoryReads += 1;
    });
    await delegate.goto(await mailedLink(email));
    await delegate.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await delegate.getByLabel('Confirm password').fill(PASSWORD);
    await delegate.getByRole('button', { name: 'Activate account' }).click();
    await mainNav(delegate).getByRole('link', { name: 'Staff' }).click();
    await delegate.getByRole('button', { name: 'Invite staff' }).click();
    await expect(delegate.getByLabel('Role', { exact: true })).toBeVisible();
    await expect(delegate.getByRole('table')).toHaveCount(0);
    expect(directoryReads).toBe(0);
  } finally {
    await context.close();
  }
});

test('an Admin sees protected Owners and loses the directory after demotion', async ({
  page,
  browser,
}) => {
  const owner = createAgency();
  const email = uniqueEmail('admin');
  await page.goto(`${WEB}/staff`);
  await signIn(page, owner.email);
  await page.getByRole('button', { name: 'Invite staff' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill('Sam Admin');
  await dialog.getByLabel('Email').fill(email);
  await dialog.getByLabel('Role', { exact: true }).selectOption('admin');
  await dialog.getByRole('button', { name: 'Send invite' }).click();
  const context = await browser.newContext();
  try {
    const admin = await context.newPage();
    await admin.goto(await mailedLink(email));
    await admin.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await admin.getByLabel('Confirm password').fill(PASSWORD);
    await admin.getByRole('button', { name: 'Activate account' }).click();
    await mainNav(admin).getByRole('link', { name: 'Staff' }).click();
    await admin.getByRole('link', { name: 'Alex Owner' }).click();
    await expect(admin.getByText('Only an Owner can change this account.')).toBeVisible();
    await expect(admin.getByRole('button', { name: 'Save permissions' })).toHaveCount(0);
    await expect(admin.getByRole('button', { name: 'Deactivate' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Sam Admin' }).click();
    await page.getByRole('checkbox', { name: 'Scheduler', exact: true }).check();
    await page.getByRole('checkbox', { name: 'Admin', exact: true }).uncheck();
    await page.getByRole('button', { name: 'Save permissions' }).click();
    await expect(page.getByText('Permissions saved')).toBeVisible();
    await admin.bringToFront();
    await admin.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(admin.getByText('You don’t have access')).toBeVisible();
    await expect(mainNav(admin).getByRole('link', { name: 'Staff' })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
