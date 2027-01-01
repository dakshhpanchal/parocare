import { expect, test, type Browser, type Page } from '@playwright/test';

import {
  activateClient,
  createAgency,
  mailedLink,
  PASSWORD,
  signIn,
  uniqueEmail,
  WEB,
} from './support';

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name });
const nav = (page: Page, name: string | RegExp) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name });

async function addCaregiver(
  page: Page,
  name: string,
  type: 'employee' | 'contractor',
): Promise<string> {
  const email = uniqueEmail(name.toLowerCase());
  await nav(page, 'Caregivers').click();
  await page.getByRole('button', { name: 'New caregiver' }).click();
  const form = dialog(page, 'New caregiver');
  await form.getByLabel('Full name').fill(name);
  await form.getByLabel('Email').fill(email);
  await form.getByLabel('Phone').fill('604-555-0110');
  await form.getByRole('button', { name: 'Add caregiver' }).click();
  await page.getByRole('link', { name }).click();
  await page.getByRole('tab', { name: 'Engagement' }).click();
  await page.getByRole('button', { name: 'Add engagement' }).click();
  const engagement = dialog(page, 'Add engagement');
  await engagement.getByLabel('Type').selectOption(type);
  await engagement.getByLabel('Starts').fill('2026-01-01');
  await engagement.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name: 'Ongoing' })).toBeVisible();
  return email;
}

/** Invites from the open caregiver page and signs them in on a phone. */
async function signInCaregiver(page: Page, browser: Browser, email: string): Promise<Page> {
  await page.getByRole('tab', { name: 'Profile' }).click();
  await page.getByRole('button', { name: 'Invite to sign in' }).click();
  await expect(page.getByText(`${email} · invited`)).toBeVisible();
  const context = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const phone = await context.newPage();
  await phone.goto(await mailedLink(email));
  await phone.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await phone.getByLabel('Confirm password').fill(PASSWORD);
  await phone.getByRole('button', { name: 'Activate account' }).click();
  await expect(phone.getByRole('heading', { name: 'My schedule' })).toBeVisible();
  return phone;
}

async function addClient(page: Page, name: string) {
  await nav(page, 'Clients').click();
  await page.getByRole('button', { name: 'New client' }).click();
  const form = dialog(page, 'New client');
  await form.getByLabel('Full name').fill(name);
  await form.getByRole('button', { name: 'Add client' }).click();
  await page.getByRole('link', { name }).click();
  await page.getByRole('tab', { name: 'Locations' }).click();
  await page.getByRole('button', { name: 'Add location' }).click();
  const place = dialog(page, 'Add location');
  await place.getByLabel('Label').fill('Home');
  await place.getByLabel('Street address').fill('1412 Oak Street');
  await place.getByLabel('City').fill('Vancouver');
  await place.getByLabel('Postal code').fill('V6H 1C1');
  await place.getByLabel('Access instructions').fill('Key under mat');
  await place.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name: /1412 Oak Street/ })).toBeVisible();
  await activateClient(page);
}

async function openSchedule(page: Page) {
  await nav(page, 'Schedule').click();
  await expect(page.getByRole('heading', { name: 'Schedule', exact: true })).toBeVisible();
}

const block = (page: Page, text: RegExp) => page.getByRole('button', { name: text });

async function fillVisit(page: Page, client: string, caregiver: string | RegExp | null) {
  await page.getByRole('button', { name: 'New visit' }).click();
  const form = dialog(page, 'New visit');
  await form.getByLabel('Client', { exact: true }).selectOption({ label: client });
  await expect(form.getByLabel('Service location')).toContainText('1412 Oak Street');
  if (caregiver) {
    const option = await form.getByRole('option', { name: caregiver }).getAttribute('value');
    await form.getByLabel('Caregiver', { exact: true }).selectOption(option);
  }
  await form.getByLabel('Service', { exact: true }).fill('Personal care');
  return form;
}

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
}

test('Staff directs a caregiver invitation through the profile and My schedule follows its link', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const owner = createAgency();
  const email = uniqueEmail('caregiver');
  await page.goto(`${WEB}/staff`);
  await signIn(page, owner.email);
  await page.getByRole('button', { name: 'Invite staff' }).click();
  const invite = dialog(page, 'Invite staff member');
  await invite.getByLabel('Role', { exact: true }).selectOption('caregiver');
  await expect(invite.getByRole('button', { name: 'Send invite' })).toHaveCount(0);
  await invite.getByRole('link', { name: 'Open caregivers' }).click();
  await page.getByRole('button', { name: 'New caregiver' }).click();
  const form = dialog(page, 'New caregiver');
  await form.getByLabel('Full name').fill('Jess Lee');
  await form.getByLabel('Email').fill(email);
  await form.getByLabel('Phone').fill('604-555-0110');
  await form.getByRole('button', { name: 'Add caregiver' }).click();
  await page.getByRole('link', { name: 'Jess Lee' }).click();
  const phone = await signInCaregiver(page, browser, email);
  try {
    const empty = phone.getByText('No visits in these two weeks');
    await expect(empty).toBeVisible();
    await phone.getByRole('button', { name: 'Sign out' }).click();
    await signIn(phone, email);
    await expect(phone).toHaveURL(`${WEB}/`);
    await expect(empty).toBeVisible();

    await page.getByRole('button', { name: 'Unlink account' }).click();
    const link = page.getByRole('button', { name: 'Link existing account' });
    await expect(link).toBeVisible();
    await phone.reload();
    await expect(phone.getByText(/link your sign-in account/)).toBeVisible();
    await expect(phone.getByText('Something went wrong')).toHaveCount(0);
    await nav(page, 'Staff').click();
    await page.getByRole('link', { name: 'Jess Lee' }).click();
    await page.getByRole('link', { name: 'caregiver profile' }).click();
    await page.getByRole('link', { name: 'Jess Lee' }).click();
    await link.click();
    const picker = dialog(page, 'Link an existing account');
    const confirm = picker.getByRole('button', { name: 'Link account' });
    await expect(confirm).toBeDisabled();
    await picker
      .getByLabel('Account', { exact: true })
      .selectOption({ label: `Jess Lee (${email})` });
    await confirm.click();
    await expect(page.getByText(`${email} · active`)).toBeVisible();
    await phone.getByRole('button', { name: 'Check again' }).click();
    await expect(empty).toBeVisible();

    await page.getByRole('button', { name: 'Edit profile' }).click();
    const edit = dialog(page, 'Edit profile');
    await edit.getByLabel('Status').selectOption('inactive');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(/My schedule is unavailable/)).toBeVisible();
    await phone.reload();
    await expect(phone.getByText(/profile is not active/)).toBeVisible();
    await expect(empty).toHaveCount(0);
    await noSidewaysScroll(phone);
  } finally {
    await phone.context().close();
  }
});

async function openPublishedVisit(page: Page, browser: Browser) {
  const { email } = createAgency();
  await page.goto(`${WEB}/caregivers`);
  await signIn(page, email);
  const asha = await addCaregiver(page, 'Asha', 'employee');
  const phone = await signInCaregiver(page, browser, asha);
  const profileUrl = page.url();
  await addClient(page, 'Margaret Chen');
  await openSchedule(page);

  const form = await fillVisit(page, 'Margaret Chen', /^Asha/);
  // All day, so the clock can be pressed whenever the test runs.
  await form.getByLabel('Start time').fill('00:00');
  await form.getByLabel('End time').fill('23:59');
  await form.getByRole('button', { name: 'Create visit' }).click();
  // No availability is recorded, so it asks first.
  await expect(form.getByText('No availability is recorded')).toBeVisible();
  await form.getByRole('button', { name: 'Save anyway' }).click();
  await expect(block(page, /Asha.*Assigned · Draft/)).toBeVisible();

  await phone.reload();
  await expect(phone.getByText('No visits in these two weeks')).toBeVisible();

  await page.getByRole('button', { name: 'Publish week' }).click();
  const publish = dialog(page, 'Publish week');
  await expect(publish).toContainText('1 assigned visit ready');
  await expect(publish).toContainText('Will be told by email and in the app: Asha');
  await publish.getByRole('button', { name: 'Publish and notify' }).click();
  await expect(page.getByText('Week published')).toBeVisible();
  await expect(publish).toContainText('Being told by email and in the app: Asha');
  await publish.getByRole('button', { name: 'Done' }).click();

  await phone.reload();
  await phone.getByRole('link', { name: /Margaret Chen/ }).click();
  await expect(phone.getByText('Key under mat')).toBeVisible();
  return { phone, profileUrl, asha };
}

test('an open visit hides client details on unlink and deactivation without reloading', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const { phone, profileUrl, asha } = await openPublishedVisit(page, browser);
  const expectRevoked = async (message: RegExp) => {
    await phone.bringToFront();
    await expect(phone.getByText(message)).toBeVisible({ timeout: 25_000 });
    await expect(phone.getByText('Key under mat')).toHaveCount(0);
    await expect(phone.getByText('Margaret Chen')).toHaveCount(0);
    await expect(phone.getByRole('button', { name: 'Clock in' })).toHaveCount(0);
  };
  try {
    await page.goto(profileUrl);
    await page.getByRole('button', { name: 'Unlink account' }).click();
    await expectRevoked(/link your sign-in account/);

    await page.getByRole('button', { name: 'Link existing account' }).click();
    const picker = dialog(page, 'Link an existing account');
    await picker.getByLabel('Account', { exact: true }).selectOption({ label: `Asha (${asha})` });
    await picker.getByRole('button', { name: 'Link account' }).click();
    await expect(page.getByText(`${asha} · active`)).toBeVisible();
    await phone.getByRole('button', { name: 'Check again' }).click();
    await expect(phone.getByText('Key under mat')).toBeVisible();

    await page.getByRole('button', { name: 'Edit profile' }).click();
    const edit = dialog(page, 'Edit profile');
    await edit.getByLabel('Status').selectOption('inactive');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(/My schedule is unavailable/)).toBeVisible();
    await expectRevoked(/profile is not active/);
  } finally {
    await phone.context().close();
  }
});

test('an offline phone hides an open visit after five minutes and brings it back once online', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const { phone } = await openPublishedVisit(page, browser);
  const details = phone.getByText('Key under mat');
  const note = dialog(phone, 'Add note').getByLabel('Note');
  try {
    // Time still runs by itself; the test can also skip ahead, as a sleeping phone does.
    await phone.clock.install();
    await phone.reload();
    await expect(details).toBeVisible();
    await phone.getByRole('button', { name: 'Add note' }).click();
    await note.fill('Arrived, all well');

    await phone.context().setOffline(true);
    await phone.clock.fastForward('04:00');
    await expect(details).toBeVisible();
    await phone.clock.fastForward('01:00');
    await expect(phone.getByText('We can’t confirm your access right now')).toBeVisible();
    await expect(details).toHaveCount(0);
    await expect(phone.getByText('Margaret Chen')).toHaveCount(0);
    await expect(note).toHaveCount(0);
    await expect(phone.getByRole('button', { name: 'Clock in' })).toHaveCount(0);
    await expect(phone.getByRole('link', { name: 'Back to my schedule' })).toBeVisible();
    await noSidewaysScroll(phone);

    await phone.context().setOffline(false);
    await expect(details).toBeVisible({ timeout: 20_000 });
    await expect(note).toHaveValue('Arrived, all well');
  } finally {
    await phone.context().close();
  }
});

test('schedules a visit, publishes it, and the caregiver works it on a phone', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const { phone } = await openPublishedVisit(page, browser);
  await noSidewaysScroll(phone);
  await phone.getByRole('button', { name: 'Clock in' }).click();
  await expect(phone.getByText(/^Clocked in: \d{1,2} [A-Z][a-z]{2} \d{4}, \d{1,2}:\d\d [AP]M$/)).toBeVisible();
  await phone.getByRole('button', { name: 'Add note' }).click();
  await dialog(phone, 'Add note').getByLabel('Note').fill('Arrived, all well');
  await dialog(phone, 'Add note').getByRole('button', { name: 'Save' }).click();
  await phone.getByRole('button', { name: 'Clock out' }).click();
  // Before the booked end, the phone asks why; the reason is optional.
  const leaving = phone.getByRole('dialog', { name: 'Leaving before the visit ends?' });
  if (await leaving.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
    await leaving.getByLabel('Reason').fill('Client asked me to leave early');
    await leaving.getByRole('button', { name: 'Clock out' }).click();
  }
  await expect(phone.getByText('Completed')).toBeVisible();
  await expect(phone.getByText('Key under mat')).toHaveCount(0);

  await page.reload();
  await block(page, /Asha.*Started or done/).click();
  const drawer = dialog(page, 'Visit details');
  await expect(drawer).toContainText('Arrived, all well');
  await expect(drawer).toContainText('0 min');
  await expect(drawer.getByRole('button', { name: 'Edit visit' })).toHaveCount(0);

  // An office page is closed to them, whatever they type.
  await phone.goto(`${WEB}/schedule`);
  await expect(phone.getByText('You don’t have access')).toBeVisible();
  await phone.context().close();
});

test('repeats weekly, edits one and all, and cancels the rest', async ({ page }) => {
  test.setTimeout(60_000);
  const { email } = createAgency();
  await page.goto(`${WEB}/clients`);
  await signIn(page, email);
  await addClient(page, 'James Wong');
  await openSchedule(page);
  await page.getByRole('button', { name: 'Next week' }).click();

  const form = await fillVisit(page, 'James Wong', null);
  await form.getByLabel('Repeat every week').check();
  await form.getByRole('button', { name: 'Create series' }).click();
  await expect(form.getByText('Choose the days it repeats on')).toBeVisible();
  for (const day of ['Mon', 'Wed', 'Fri']) {
    await form.getByLabel(day).check();
  }
  await form.getByRole('button', { name: 'Create series' }).click();
  await expect(page.getByText('Series created')).toBeVisible();
  await expect(block(page, /9:00 AM–11:00 AM.*Open/)).toHaveCount(3);

  await block(page, /9:00 AM–11:00 AM/)
    .first()
    .click();
  await dialog(page, 'Visit details').getByRole('button', { name: 'Edit visit' }).click();
  let edit = dialog(page, 'Edit visit');
  await edit.getByLabel('Start time').fill('08:00');
  await edit.getByRole('button', { name: 'Save visit' }).click();
  await expect(block(page, /8:00 AM–11:00 AM/)).toHaveCount(1);

  await block(page, /9:00 AM–11:00 AM/)
    .first()
    .click();
  await dialog(page, 'Visit details').getByRole('button', { name: 'Edit visit' }).click();
  edit = dialog(page, 'Edit visit');
  await edit.getByLabel('End time').fill('12:00');
  await edit.getByLabel('Apply changes to').selectOption('all');
  await edit.getByRole('button', { name: 'Save visit' }).click();
  await expect(block(page, /9:00 AM–12:00 PM/)).toHaveCount(2);
  await expect(block(page, /8:00 AM–11:00 AM/)).toHaveCount(1);

  await page.getByRole('button', { name: 'Next week' }).click();
  await expect(block(page, /9:00 AM–12:00 PM/)).toHaveCount(3);
  await block(page, /9:00 AM–12:00 PM/)
    .nth(1)
    .click();
  await dialog(page, 'Visit details').getByRole('button', { name: 'Cancel visit' }).click();
  const cancel = dialog(page, 'Cancel visit');
  await cancel.getByLabel('Reason').fill('Moved away');
  await cancel.getByLabel('Cancel', { exact: true }).selectOption('future');
  await cancel.getByRole('button', { name: 'Confirm cancellation' }).click();
  await expect(page.getByText(/^\d+ visits cancelled$/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(block(page, /9:00 AM–12:00 PM.*Cancelled/)).toHaveCount(2);

  await page.getByRole('button', { name: 'Previous week' }).click();
  await expect(block(page, /Cancelled/)).toHaveCount(0);
  await expect(block(page, /–1[12]:00/)).toHaveCount(3);
});

test('cancels an entire series from its first part after it was split', async ({ page }) => {
  test.setTimeout(60_000);
  const { email } = createAgency();
  await page.goto(`${WEB}/clients`);
  await signIn(page, email);
  await addClient(page, 'James Wong');
  await openSchedule(page);
  await page.getByRole('button', { name: 'Next week' }).click();
  const form = await fillVisit(page, 'James Wong', null);
  await form.getByLabel('Repeat every week').check();
  for (const day of ['Mon', 'Wed', 'Fri']) {
    await form.getByLabel(day).check();
  }
  await form.getByRole('button', { name: 'Create series' }).click();
  await expect(block(page, /9:00 AM–11:00 AM/)).toHaveCount(3);

  await page.getByRole('button', { name: 'Next week' }).click();
  await block(page, /9:00 AM–11:00 AM/)
    .first()
    .click();
  await dialog(page, 'Visit details').getByRole('button', { name: 'Edit visit' }).click();
  const edit = dialog(page, 'Edit visit');
  await edit.getByLabel('End time').fill('12:00');
  await edit.getByLabel('Apply changes to').selectOption('future');
  await edit.getByRole('button', { name: 'Save visit' }).click();
  await expect(page.getByText(/^\d+ visits changed$/)).toBeVisible();
  await expect(block(page, /9:00 AM–12:00 PM/)).toHaveCount(3);

  await page.getByRole('button', { name: 'Previous week' }).click();
  await block(page, /9:00 AM–11:00 AM/)
    .first()
    .click();
  await dialog(page, 'Visit details').getByRole('button', { name: 'Cancel visit' }).click();
  const cancel = dialog(page, 'Cancel visit');
  await cancel.getByLabel('Reason').fill('Moved away');
  await cancel.getByLabel('Cancel', { exact: true }).selectOption('all');
  await cancel.getByRole('button', { name: 'Confirm cancellation' }).click();
  await expect(page.getByText(/^\d+ visits cancelled$/)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(block(page, /9:00 AM–11:00 AM.*Cancelled/)).toHaveCount(3);
  await page.getByRole('button', { name: 'Next week' }).click();
  await expect(block(page, /9:00 AM–12:00 PM.*Cancelled/)).toHaveCount(3);
});

test('previews both linked ranges and saves only after explicit confirmation', async ({ page }) => {
  test.setTimeout(90_000);
  const { email } = createAgency();
  await page.goto(`${WEB}/clients`);
  await signIn(page, email);
  await addClient(page, 'James Wong');
  await openSchedule(page);
  await page.getByRole('button', { name: 'Next week' }).click();
  const form = await fillVisit(page, 'James Wong', null);
  await form.getByLabel('Repeat every week').check();
  for (const day of ['Mon', 'Wed', 'Fri']) await form.getByLabel(day).check();
  await form.getByRole('button', { name: 'Create series' }).click();
  await expect(block(page, /9:00 AM–11:00 AM/)).toHaveCount(3);
  const edit = dialog(page, 'Edit visit');
  const startEdit = async (index: number) => {
    await block(page, /9:00 AM–11:00 AM/)
      .nth(index)
      .click();
    await dialog(page, 'Visit details').getByRole('button', { name: 'Edit visit' }).click();
  };
  await startEdit(1);
  await edit.getByLabel('Start time').fill('14:00');
  await edit.getByLabel('End time').fill('16:00');
  await edit.getByLabel('Apply changes to').selectOption('future');
  await edit.getByRole('button', { name: 'Save visit' }).click();
  await expect(block(page, /2:00 PM–4:00 PM/)).toHaveCount(2);
  await startEdit(0);
  await edit.getByLabel('Start time').fill('08:00');
  await edit.getByLabel('Apply changes to').selectOption('all');
  await edit.getByRole('button', { name: 'Save visit' }).click();
  await expect(edit).toContainText('9:00 AM to 11:00 AM, 2 hours');
  await expect(edit).toContainText('2:00 PM to 4:00 PM, 2 hours');
  await expect(edit).toContainText('8:00 AM to 11:00 AM, 3 hours');
  await edit.getByRole('button', { name: 'Back to editing' }).click();
  await edit.getByRole('button', { name: 'Cancel' }).click();
  await expect(block(page, /9:00 AM–11:00 AM/)).toHaveCount(1);
  await expect(block(page, /2:00 PM–4:00 PM/)).toHaveCount(2);
  await startEdit(0);
  await edit.getByLabel('Start time').fill('08:00');
  await edit.getByLabel('Apply changes to').selectOption('all');
  await edit.getByRole('button', { name: 'Save visit' }).click();
  await edit.getByRole('button', { name: 'Apply this time range' }).click();
  await expect(block(page, /8:00 AM–11:00 AM/)).toHaveCount(3);
  await page.getByRole('button', { name: 'Next week' }).click();
  await expect(block(page, /8:00 AM–11:00 AM/)).toHaveCount(3);
});

test('R3 a competing booking requires a new review before a published series loses cover', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const { email } = createAgency();
  await page.goto(`${WEB}/caregivers`);
  await signIn(page, email);
  await addCaregiver(page, 'Asha', 'employee');
  await addClient(page, 'James Wong');
  await openSchedule(page);
  await page.getByRole('button', { name: 'Next week' }).click();
  const form = await fillVisit(page, 'James Wong', /^Asha/);
  await form.getByLabel('Repeat every week').check();
  for (const day of ['Mon', 'Wed']) await form.getByLabel(day).check();
  await form.getByRole('button', { name: 'Create series' }).click();
  await form.getByRole('button', { name: 'Save anyway' }).click();
  await expect(block(page, /9:00 AM–11:00 AM/)).toHaveCount(2);

  const edit = dialog(page, 'Edit visit');
  const begin = async (index: number) => {
    await block(page, /9:00 AM–11:00 AM/)
      .nth(index)
      .click();
    await dialog(page, 'Visit details').getByRole('button', { name: 'Edit visit' }).click();
  };
  const review = async () => {
    await edit.getByRole('button', { name: 'Save visit' }).click();
    await edit.getByRole('button', { name: 'Save anyway' }).click();
  };
  await begin(1);
  const later = await edit.getByLabel('Date', { exact: true }).inputValue();
  await edit.getByLabel('Start time').fill('14:00');
  await edit.getByLabel('End time').fill('16:00');
  await edit.getByLabel('Apply changes to').selectOption('future');
  await review();
  await expect(block(page, /2:00 PM–4:00 PM/)).toHaveCount(1);
  await page.getByRole('button', { name: 'Publish week' }).click();
  const publish = dialog(page, 'Publish week');
  await publish.getByRole('button', { name: 'Publish and notify' }).click();
  await publish.getByRole('button', { name: 'Done' }).click();
  await begin(0);
  await edit.getByLabel('Start time').fill('08:00');
  await edit.getByLabel('Apply changes to').selectOption('all');
  await edit.getByLabel('Reason for the change').fill('New routine');
  await review();
  const apply = edit.getByRole('button', { name: 'Apply this time range' });
  await expect(apply).toBeVisible();
  await expect(edit).not.toContainText('will become open');

  const other = await browser.newPage();
  try {
    await other.goto(`${WEB}/clients`);
    await signIn(other, email);
    await openSchedule(other);
    await other.getByRole('button', { name: 'Next week' }).click();
    const booking = await fillVisit(other, 'James Wong', /^Asha/);
    await booking.getByLabel('Date', { exact: true }).fill(later);
    await booking.getByLabel('Start time').fill('08:30');
    await booking.getByLabel('End time').fill('09:30');
    await booking.getByRole('button', { name: 'Create visit' }).click();
    await booking.getByRole('button', { name: 'Save anyway' }).click();
    await expect(block(other, /8:30 AM–9:30 AM/)).toHaveCount(1);
  } finally {
    await other.close();
  }

  await apply.click();
  await expect(edit).toContainText('Review the times and affected assignments again');
  await expect(apply).toHaveCount(0);
  await edit.getByRole('button', { name: 'Save anyway' }).click();
  const impact = edit.getByRole('alert');
  const laterText = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${later}T00:00:00Z`));
  await expect(impact).toContainText(laterText);
  await expect(impact).toContainText(/Asha.*Already assigned/);
  await apply.click();
  await expect(block(page, /8:00 AM–11:00 AM.*Open shift/)).toHaveCount(1);
  await expect(block(page, /8:00 AM–11:00 AM.*Asha/)).toHaveCount(1);
});

test('an overnight visit is booked on purpose, published, changed with a reason and called off by mistake', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { email } = createAgency();
  await page.goto(`${WEB}/caregivers`);
  await signIn(page, email);
  // Without a sign-in account, so nothing can reach them but a phone call.
  await addCaregiver(page, 'Asha', 'employee');
  await addClient(page, 'Margaret Chen');
  await openSchedule(page);

  // Any date can be reached directly, by day and by week.
  const later = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  const label = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })
    .format(new Date(later))
    .replace(',', '');
  await page.getByLabel('Show').selectOption('day');
  await page.getByLabel('Go to date').fill(later);
  await page.getByRole('button', { name: 'Go', exact: true }).click();
  await expect(page.getByText(label, { exact: true })).toBeVisible();
  await page.getByLabel('Show').selectOption('week');

  const form = await fillVisit(page, 'Margaret Chen', /^Asha/);
  await form.getByLabel('Service', { exact: true }).fill('');
  await form.getByRole('button', { name: 'Create visit' }).click();
  await expect(form.getByRole('alert')).toHaveText('Enter the service');
  await form.getByLabel('Service', { exact: true }).fill('Night care');
  await form.getByLabel('Start time').fill('22:00');
  await form.getByLabel('End time').fill('06:00');
  await form.getByRole('button', { name: 'Create visit' }).click();
  await expect(form.getByRole('alert')).toContainText('The end is before the start');
  await form.getByLabel('Ends next day').check();
  await expect(form).toContainText('10:00 PM to 6:00 AM the next day, 8 hours');
  await form.getByRole('button', { name: 'Create visit' }).click();
  await form.getByRole('button', { name: 'Save anyway' }).click();
  await expect(block(page, /10:00 PM–6:00 AM \(next day\).*Asha/)).toBeVisible();

  await page.getByRole('button', { name: 'Publish week' }).click();
  const publish = dialog(page, 'Publish week');
  await expect(publish).toContainText('No new email or app notifications for this publication.');
  await expect(publish).toContainText('please phone: Asha');
  await publish.getByRole('button', { name: 'Publish and notify' }).click();
  await expect(publish).toContainText('No new email or app notifications for this publication.');
  await expect(publish).toContainText('please phone: Asha');
  await publish.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Publish week' }).click();
  await expect(publish).toContainText('1 already published');
  await expect(publish).toContainText('please phone: Asha');
  await publish.getByRole('button', { name: 'Publish and notify' }).click();
  await expect(publish.getByRole('button', { name: 'Done' })).toBeVisible();
  await expect(publish).toContainText('please phone: Asha');
  await publish.getByRole('button', { name: 'Done' }).click();

  await block(page, /10:00 PM–6:00 AM/).click();
  const drawer = dialog(page, 'Visit details');
  await drawer.getByRole('button', { name: 'Edit visit' }).click();
  const edit = dialog(page, 'Edit visit');
  await edit.getByLabel('Start time').fill('21:00');
  await edit.getByRole('button', { name: 'Save visit' }).click();
  await edit.getByRole('button', { name: 'Save anyway' }).click();
  await expect(edit.getByRole('alert')).toContainText('This changes a published visit');
  await edit.getByLabel('Reason for the change').fill('Her daughter leaves earlier');
  await edit.getByRole('button', { name: 'Save anyway' }).click();
  await expect(page.getByText(/Visit saved.*Please phone Asha/)).toBeVisible();
  await block(page, /9:00 PM–6:00 AM/).click();
  const changes = drawer.getByRole('region', { name: 'Changes' });
  await expect(changes).toContainText('Her daughter leaves earlier');
  await expect(changes).toContainText('10:00 PM–6:00 AM (next day) → 9:00 PM–6:00 AM (next day)');

  await drawer.getByRole('button', { name: 'Record call-off' }).click();
  const callOff = dialog(page, 'Record call-off');
  await callOff.getByLabel('Reason').fill('Sick');
  await callOff.getByLabel('When was the call received?').selectOption('earlier');
  await callOff.getByLabel('Time received').fill('00:00');
  await callOff.getByRole('button', { name: 'Record call-off' }).click();
  await expect(page.getByText('Call-off recorded')).toBeVisible();
  await drawer.getByRole('link', { name: 'Find cover' }).click();

  // They can't be put back until the call-off turns out to be a mistake.
  await expect(page.getByText('Alex Owner is finding cover')).toBeVisible();
  const assign = page.getByRole('button', { name: 'Assign Asha' });
  await page.getByText(/^Not eligible — why/).click();
  await expect(page.getByText('This caregiver called off this visit')).toBeVisible();
  await expect(assign).toHaveCount(0);
  await expect(page.getByText(/^Call received \d{1,2} [A-Z][a-z]{2} \d{4}, 12:00 AM · Entered/)).toBeVisible();
  await page.getByRole('button', { name: 'Correct call-off by Asha' }).click();
  const correct = dialog(page, 'Correct call-off');
  await correct.getByLabel('What was wrong').fill('Another Asha called');
  await correct.getByRole('button', { name: 'Correct call-off' }).click();
  await expect(page.getByText(/Corrected .* by Alex Owner: Another Asha called/)).toBeVisible();
  await assign.click();
  await expect(page.getByText('Covered by Asha')).toBeVisible();
});

test('blocks an expired credential and records an override', async ({ page }) => {
  test.setTimeout(60_000);
  const { email } = createAgency();
  await page.goto(`${WEB}/caregivers`);
  await signIn(page, email);
  await page.getByRole('button', { name: 'Credential types' }).click();
  await page.getByRole('button', { name: 'Add credential type' }).click();
  const type = dialog(page, 'Add credential type');
  await type.getByLabel('Credential name').fill('First Aid');
  await type.getByLabel('Required of every caregiver').check();
  await type.getByRole('button', { name: 'Save' }).click();
  await expect(type).toHaveCount(0);
  await page.keyboard.press('Escape');
  await addCaregiver(page, 'Asha', 'employee');
  await addClient(page, 'Margaret Chen');
  await openSchedule(page);
  await page.getByRole('button', { name: 'Next week' }).click();

  const form = await fillVisit(page, 'Margaret Chen', /^Asha/);
  await form.getByRole('button', { name: 'Create visit' }).click();
  await expect(form.getByText('Assignment blocked')).toBeVisible();
  await expect(form).toContainText('First Aid is required and not recorded');
  const override = form.getByRole('button', { name: 'Override and save' });
  await expect(override).toBeDisabled();
  await form.getByLabel('Override reason').fill('Course booked for Friday');
  await override.click();
  await block(page, /Asha.*Assigned/).click();
  await expect(dialog(page, 'Visit details')).toContainText('Course booked for Friday');
});

test('covers a call-off through a contractor’s offer', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { email } = createAgency();
  await page.goto(`${WEB}/caregivers`);
  await signIn(page, email);
  await addCaregiver(page, 'Asha', 'employee');
  const priya = await addCaregiver(page, 'Priya', 'contractor');
  const phone = await signInCaregiver(page, browser, priya);
  await addClient(page, 'Margaret Chen');
  await openSchedule(page);
  await page.getByRole('button', { name: 'Next week' }).click();

  let form = await fillVisit(page, 'Margaret Chen', /^Priya/);
  await form.getByRole('button', { name: 'Create visit' }).click();
  await expect(form).toContainText('send an offer from Coverage');
  await form.getByRole('button', { name: 'Cancel' }).click();
  form = await fillVisit(page, 'Margaret Chen', /^Asha/);
  await form.getByRole('button', { name: 'Create visit' }).click();
  await form.getByRole('button', { name: 'Save anyway' }).click();

  await block(page, /Asha/).click();
  await dialog(page, 'Visit details').getByRole('button', { name: 'Record call-off' }).click();
  const callOff = dialog(page, 'Record call-off');
  await callOff.getByLabel('Reason').fill('Sick');
  await callOff.getByRole('button', { name: 'Record call-off' }).click();
  await expect(page.getByText('Call-off recorded')).toBeVisible();

  await page.keyboard.press('Escape');
  await nav(page, 'Coverage').click();
  await expect(page.getByRole('row').filter({ hasText: 'Call-off: Sick' })).toContainText(
    'Uncovered',
  );
  await page.getByRole('link', { name: /Margaret Chen/ }).click();
  // People who can't take it are listed, closed, below the suitable ones.
  await page.getByText(/^Not eligible — why/).click();
  await expect(page.getByText('This caregiver called off this visit')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Assign Asha' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Send offer to Priya' }).click();
  const offer = dialog(page, 'Offer to Priya');
  await offer.getByRole('button', { name: 'Send offer' }).click();
  // The deadline is the agency's to choose, so it starts blank.
  await expect(offer.getByText('Enter the hours to answer')).toBeVisible();
  await offer.getByLabel('Hours to answer').fill('4');
  await offer.getByRole('button', { name: 'Send offer' }).click();
  // Asked once: what came of it takes the place of the button.
  await expect(page.getByText('Offer: waiting')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Send .*offer to Priya$/ })).toHaveCount(0);

  await phone.goto(`${WEB}/my/offers`);
  await expect(phone.getByText('Vancouver')).toBeVisible();
  await expect(phone.getByText('Margaret')).toHaveCount(0);
  await noSidewaysScroll(phone);
  await phone.getByRole('button', { name: 'Accept' }).click();
  await expect(phone.getByText('Accepted, not confirmed yet')).toBeVisible();

  await page.reload();
  await expect(page.getByText('Offer: accepted')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Send .*offer to Priya$/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Confirm Priya' }).click();
  await expect(page.getByText('Covered by Priya')).toBeVisible();
  await phone.reload();
  await expect(phone.getByText('Confirmed, on your schedule')).toBeVisible();
  await nav(page, 'Coverage').click();
  await expect(page.getByText('Everything is covered')).toBeVisible();

  await phone.goto(`${WEB}/my/time-off`);
  await phone.getByRole('button', { name: 'Request time off' }).click();
  const off = dialog(phone, 'Request time off');
  await off.getByLabel('First day').fill('2027-03-01');
  await off.getByLabel('Last day').fill('2027-03-02');
  await off.getByRole('button', { name: 'Send request' }).click();
  await expect(phone.getByText('Waiting')).toBeVisible();
  await phone.context().close();
});
