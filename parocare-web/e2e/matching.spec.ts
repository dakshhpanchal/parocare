import { expect, test, type Page } from '@playwright/test';

import { activateClient, createAgency, signIn, uniqueEmail, WEB } from './support';

const dialog = (page: Page, name: string) => page.getByRole('dialog', { name });
const nav = (page: Page, name: string | RegExp) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name });

async function addArea(page: Page, name: string) {
  await page.getByRole('button', { name: 'Add area' }).click();
  const form = dialog(page, 'Add area');
  await form.getByLabel('Area name').fill(name);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
}

async function addCaregiver(page: Page, name: string) {
  await nav(page, 'Caregivers').click();
  await page.getByRole('button', { name: 'New caregiver' }).click();
  const form = dialog(page, 'New caregiver');
  await form.getByLabel('Full name').fill(name);
  await form.getByLabel('Email').fill(uniqueEmail(name.toLowerCase()));
  await form.getByLabel('Phone').fill('604-555-0110');
  await form.getByLabel('West').check();
  await form.getByLabel('Gender').selectOption('male');
  await form.getByLabel('Allergic to pets').check();
  await form.getByRole('button', { name: 'Add caregiver' }).click();
  await page.getByRole('link', { name }).click();
  await expect(page.getByText('Allergic to pets')).toBeVisible();
  await page.getByRole('tab', { name: 'Engagement' }).click();
  await page.getByRole('button', { name: 'Add engagement' }).click();
  const engagement = dialog(page, 'Add engagement');
  await engagement.getByLabel('Type').selectOption('employee');
  await engagement.getByLabel('Starts').fill('2026-01-01');
  await engagement.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name: 'Ongoing' })).toBeVisible();
}

async function addClient(page: Page, name: string, area: string) {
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
  await place.getByLabel('Area').selectOption({ label: area });
  await place.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name: area, exact: true })).toBeVisible();
  await activateClient(page);
}

async function setRequirements(
  page: Page,
  client: string,
  fill: (form: ReturnType<typeof dialog>) => Promise<void>,
) {
  await nav(page, 'Clients').click();
  await page.getByRole('link', { name: client }).click();
  await page.getByRole('tab', { name: 'Requirements' }).click();
  await page.getByRole('button', { name: 'Edit requirements' }).click();
  const form = dialog(page, 'Edit care requirements');
  await fill(form);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Requirements saved')).toBeVisible();
}

async function newVisit(page: Page, client: string, caregiver: RegExp | null) {
  await nav(page, 'Schedule').click();
  await page.getByRole('button', { name: 'Next week' }).click();
  await page.getByRole('button', { name: 'New visit' }).click();
  const form = dialog(page, 'New visit');
  await form.getByLabel('Client', { exact: true }).selectOption({ label: client });
  await expect(form.getByLabel('Service location')).toContainText('1412 Oak Street');
  if (caregiver) {
    const option = await form.getByRole('option', { name: caregiver }).getAttribute('value');
    await form.getByLabel('Caregiver', { exact: true }).selectOption(option);
  }
  await form.getByLabel('Service', { exact: true }).fill('Personal care');
  await form.getByRole('button', { name: 'Create visit' }).click();
  return form;
}

test('areas, matching rules, EP0 first and moving an EP1 visit', async ({ page }) => {
  test.setTimeout(150_000);
  const { email } = createAgency();
  await page.goto(`${WEB}/settings`);
  await signIn(page, email);

  await addArea(page, 'West');
  await addArea(page, 'East');
  const minutes = page.getByRole('textbox', { name: 'Minutes between East and West' });
  await minutes.fill('30');
  await minutes.blur();
  await expect(page.getByText('Travel time saved')).toBeVisible();

  await addCaregiver(page, 'Ben');
  await nav(page, 'Caregivers').click();
  await page.getByRole('button', { name: 'Skills', exact: true }).click();
  await page.getByRole('button', { name: 'Add skill' }).click();
  const skill = dialog(page, 'Add skill');
  await skill.getByLabel('Skill name').fill('Lifting');
  await skill.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Rename Lifting' })).toBeVisible();
  await page.keyboard.press('Escape');
  await addClient(page, 'Margaret Chen', 'West');
  await addClient(page, 'James Wong', 'East');
  await setRequirements(page, 'Margaret Chen', async (form) => {
    await form.getByLabel('Priority').selectOption('EP0');
    await form.getByLabel('Lifting').check();
    await form.getByLabel('Caregiver gender').selectOption('female');
    await form.getByLabel('Only this gender').check();
  });
  await expect(page.getByText('Female caregiver only')).toBeVisible();
  await setRequirements(page, 'James Wong', async (form) => {
    await form.getByLabel('There are pets in the home').check();
  });

  // Ben lacks the skill and the gender Margaret insists on: no override is offered.
  const blocked = await newVisit(page, 'Margaret Chen', /^Ben/);
  await expect(blocked.getByText('Assignment blocked')).toBeVisible();
  await expect(blocked).toContainText('doesn’t have that skill');
  await expect(blocked.getByRole('button', { name: 'Override and save' })).toHaveCount(0);
  await blocked.getByRole('button', { name: 'Cancel' }).click();

  // Two open visits: Margaret's (EP0) is listed first.
  await newVisit(page, 'James Wong', null);
  await expect(dialog(page, 'New visit')).toHaveCount(0);
  await newVisit(page, 'Margaret Chen', null);
  await expect(dialog(page, 'New visit')).toHaveCount(0);
  await nav(page, 'Coverage').click();
  const rows = page.getByRole('row');
  await expect(rows.nth(1)).toContainText('EP0');
  await expect(rows.nth(1)).toContainText('Margaret Chen');

  await page.getByRole('link', { name: /James Wong/ }).click();
  const ben = page.getByRole('listitem').filter({ hasText: 'Ben' }).first();
  await expect(ben).toContainText('Areas: West');
  await expect(ben).toContainText('About 30 min drive from their area');
  await expect(ben).toContainText('allergic');

  await page.getByRole('button', { name: 'Move to another day' }).click();
  const move = dialog(page, 'Move to another day');
  await move.getByLabel('Start').fill('16:30');
  await move.getByLabel('End', { exact: true }).fill('17:30');
  await move.getByRole('button', { name: 'Move visit' }).click();
  await expect(move.getByText('Enter what the family agreed')).toBeVisible();
  await move.getByLabel('What the family agreed').fill('Spoke to his son, later is fine');
  await move.getByRole('button', { name: 'Move visit' }).click();
  await expect(page.getByText('Visit moved')).toBeVisible();
  await expect(page.getByText(/Moved from .* Spoke to his son/)).toBeVisible();

  await nav(page, 'Coverage').click();
  await page.getByRole('link', { name: /Margaret Chen/ }).click();
  await expect(page.getByText('EP0: never miss')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Move to another day' })).toHaveCount(0);
});

test('a postal prefix fills the area of a new address, and addresses without one are flagged', async ({
  page,
}) => {
  const { email } = createAgency();
  await page.goto(`${WEB}/login`);
  await signIn(page, email);
  await nav(page, 'Settings').click();
  await page.getByRole('button', { name: 'Add area' }).click();
  const form = dialog(page, 'Add area');
  await form.getByLabel('Area name').fill('Kitsilano');
  await form.getByLabel('Postal prefixes').fill('v6k, V6J');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name: 'V6J, V6K' })).toBeVisible();

  await nav(page, 'Clients').click();
  await page.getByRole('button', { name: 'New client' }).click();
  const client = dialog(page, 'New client');
  await client.getByLabel('Full name').fill('Doris Campbell');
  await client.getByRole('button', { name: 'Add client' }).click();
  await page.getByRole('link', { name: 'Doris Campbell' }).click();
  await page.getByRole('tab', { name: 'Locations' }).click();
  for (const [label, postal] of [
    ['Home', 'V6K 3B3'],
    ['Daughter', 'V5L 1A1'],
  ]) {
    await page.getByRole('button', { name: 'Add location' }).click();
    const place = dialog(page, 'Add location');
    await place.getByLabel('Label').fill(label!);
    await place.getByLabel('Street address').fill('4105 Dunbar Street');
    await place.getByLabel('City').fill('Vancouver');
    await place.getByLabel('Postal code').fill(postal!);
    await place.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('cell', { name: new RegExp(`^${label}`) })).toBeVisible();
  }
  await expect(page.getByRole('cell', { name: 'Kitsilano', exact: true })).toBeVisible();
  await expect(page.getByText('No area: travel unknown')).toBeVisible();

  // A new postal code outside the saved area waits for a choice.
  await page.getByRole('button', { name: 'Edit Home' }).click();
  const edit = dialog(page, 'Edit location');
  await edit.getByLabel('Postal code').fill('V5L 2B2');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(edit.getByText('Choose the area for the new postal code')).toBeVisible();
  await edit.getByLabel('Keep Kitsilano').check();
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(edit).toBeHidden();
  await expect(page.getByRole('cell', { name: 'Kitsilano', exact: true })).toBeVisible();

  // Removing the area says what it touches, then leaves nothing in it.
  await nav(page, 'Settings').click();
  await page.getByRole('button', { name: 'Remove Kitsilano' }).click();
  const removal = dialog(page, 'Remove Kitsilano?');
  await expect(removal.getByText('Addresses that will have no area: 1')).toBeVisible();
  await removal.getByRole('button', { name: 'Remove area' }).click();
  await expect(page.getByText('Area removed')).toBeVisible();
  await nav(page, 'Clients').click();
  await page.getByRole('link', { name: 'Doris Campbell' }).click();
  await page.getByRole('tab', { name: 'Locations' }).click();
  await expect(page.getByText('No area: travel unknown')).toHaveCount(2);
});
