import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

const tag = `R${Date.now().toString(36).slice(-5).toUpperCase()}`;

// All API traffic runs inside the page context (browser Origin + cookies + double-submit CSRF),
// which is the convention the other online specs use. Playwright's page.request has no Origin
// header, so the CSRF origin guard answers 403 for state-changing calls.
async function send(page: Page, path: string, method: string, body?: object) {
  const result = await page.evaluate(async ({ apiPath, apiMethod, payload }) => {
    const base = 'http://localhost:8100/api/v1';
    const csrf = await fetch(`${base}/auth/csrf`, { credentials: 'include' });
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrf.headers.get('X-CSRF-Token') ?? '',
    };
    const response = await fetch(`${base}${apiPath}`, {
      method: apiMethod,
      credentials: 'include',
      headers,
      body: apiMethod === 'DELETE' || payload === null ? undefined : JSON.stringify(payload),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }, { apiPath: path, apiMethod: method, payload: body ?? null });
  if (result.status >= 400) throw new Error(`${method} ${path} -> ${result.status} ${JSON.stringify(result.body).slice(0, 200)}`);
  return result.body as Record<string, never>;
}

async function familyId(page: Page, name: string) {
  const id = await page.evaluate(async ({ familyName }) => {
    const families = await (await fetch('http://localhost:8100/api/v1/families', { credentials: 'include' })).json();
    return families.find((row: { name: string }) => row.name === familyName)?.id ?? null;
  }, { familyName: name });
  expect(id).toBeTruthy();
  return id as string;
}

test('family admin renames a person, links a marriage and assigns a lineage through the console', async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  const family = await familyId(page, 'E2E Family');
  const base = `/families/${family}`;
  const first = await send(page, `${base}/persons`, 'POST', { first_name: `WfFirst${tag}` });
  const second = await send(page, `${base}/persons`, 'POST', { first_name: `WfSecond${tag}` });
  const lineage = await send(page, `${base}/lineages`, 'POST', { name: `Lineage${tag}` });

  await page.goto(`/admin/people?family=${family}`);
  await page.getByLabel('Хүн хайх').fill(`WfFirst${tag}`);
  const row = page.locator('li').filter({ hasText: `WfFirst${tag}` });
  await expect(row).toBeVisible();

  // Rename through the console form; the paged directory must reflect the API write.
  await row.getByRole('button', { name: 'Засах' }).click();
  const editor = page.getByRole('form', { name: 'Профайл засах' });
  await expect(editor).toBeVisible();
  await editor.getByLabel('Нэр', { exact: true }).fill(`WfRenamed${tag}`);
  await editor.getByLabel('Овог', { exact: true }).fill(`Fam${tag}`);
  await editor.getByLabel('Хүйс').selectOption('male');
  await editor.getByRole('button', { name: 'Хадгалах' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Профайл шинэчлэгдлээ' })).toBeVisible();
  await page.getByLabel('Хүн хайх').fill(`WfRenamed${tag}`);
  const renamed = page.locator('li').filter({ hasText: `Fam${tag} WfRenamed${tag}` });
  await expect(renamed).toBeVisible();

  // The pickers are fed by the current directory page, so clear the search filter first.
  await page.getByLabel('Хүн хайх').fill('');
  await expect(page.locator('li').filter({ hasText: `WfSecond${tag}` })).toBeVisible();

  // Marriage edge: create it, then move it out of the active state.
  const marriageForm = page.getByRole('form', { name: 'Гэрлэлт холбох' });
  await marriageForm.getByLabel('Нэгдүгээр хүн').selectOption({ value: first.id });
  await marriageForm.getByLabel('Хоёрдугаар хүн').selectOption({ value: second.id });
  await marriageForm.getByLabel('Гэрлэсэн огноо').fill('1975-06-01');
  await marriageForm.getByRole('button', { name: 'Гэрлэлт хадгалах' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Гэрлэлтийн холбоо хадгалагдлаа' })).toBeVisible();
  const pair = page.locator('li').filter({ hasText: `WfRenamed${tag}` }).filter({ hasText: `WfSecond${tag}` });
  await expect(pair.getByText('Идэвхтэй')).toBeVisible();
  await pair.getByRole('button', { name: 'Төлөв цуцлах' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Гэрлэлтийн төлөв шинэчлэгдлээ' })).toBeVisible();
  await expect(pair.getByText('Цуцалсан')).toBeVisible();
  await expect(pair.getByRole('button', { name: 'Төлөв цуцлах' })).toHaveCount(0);

  // Lineage assignment shows up in the same directory row the console lists.
  const assign = page.getByRole('form', { name: 'Удам угсаанд оноох' });
  await assign.getByLabel('Хүн').selectOption({ value: first.id });
  await assign.getByLabel('Удам угсаа').selectOption({ value: lineage.id });
  await assign.getByRole('button', { name: 'Оноох' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Удам угсааны оноолт хадгалагдлаа' })).toBeVisible();
  await page.getByLabel('Хүн хайх').fill(`WfRenamed${tag}`);
  await expect(page.locator('li').filter({ hasText: `WfRenamed${tag} · Lineage${tag}` })).toBeVisible();
});

test('household connects and disconnects a clan link without exposing the other family', async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  const household = await familyId(page, 'E2E Family');
  let clan = await page.evaluate(async () => {
    const families = await (await fetch('http://localhost:8100/api/v1/families', { credentials: 'include' })).json();
    return families.find((row: { name: string }) => row.name === 'E2E Clan')?.id ?? null;
  });
  if (!clan) clan = (await send(page, '/families', 'POST', { name: 'E2E Clan' })).id;
  const member = await send(page, `/families/${household}/persons`, 'POST', { first_name: `BridgeMember${tag}` });
  const anchor = await send(page, `/families/${clan}/persons`, 'POST', { first_name: `BridgeAnchor${tag}` });
  // The legacy /families/clan screen was retired. Check the API using real browser sessions.
  const path = `/families/${household}/clan-link`;
  const link = { clan_family_id: clan, household_person_id: member.id, clan_anchor_person_id: anchor.id, relation: 'child_of' };
  expect(await send(page, path, 'PUT', link)).toMatchObject({ linked: true, unchanged: false });
  expect(await send(page, path, 'GET')).toMatchObject({ ...link, linked: true, clan_family_name: 'E2E Clan' });
  const other = await page.context().browser()!.newPage();
  try {
    await login(other, 'delegate');
    expect(await send(other, path, 'GET')).toMatchObject({
      linked: true, household_person_id: member.id, clan_family_id: null,
      clan_family_name: null, clan_anchor_person_id: null, clan_anchor_person_name: null,
    });
  } finally {
    await other.close();
  }
  await send(page, path, 'DELETE');
  expect(await send(page, path, 'GET')).toEqual({ linked: false });
});

test('trash console reaches records past its first page without duplicates', async ({ page }) => {
  test.setTimeout(240_000);
  await login(page);
  const family = await familyId(page, 'E2E Family');
  const names: string[] = [];
  for (let index = 0; index < 27; index += 1) {
    const label = `Tr${tag}${String(index).padStart(2, '0')}`;
    const person = await send(page, `/families/${family}/persons`, 'POST', { first_name: label });
    await send(page, `/families/${family}/persons/${person.id}`, 'DELETE');
    names.push(label);
  }

  await page.goto(`/admin/trash?family=${family}`);
  const nav = page.getByRole('navigation', { name: 'Хогийн савны хуудас' });
  const rows = page.locator('li');
  // Row text also carries the timestamp and the restore button, so membership is checked on the
  // name cell (<strong>) while page size is checked on the row count.
  const nameCells = () => page.locator('li strong');
  await expect(rows).toHaveCount(25);
  const newest = names[names.length - 1];
  const oldest = names[0];
  const firstPage = (await nameCells().allInnerTexts()).map((text) => text.trim());
  expect(firstPage).toContain(newest);
  expect(firstPage.join('\n')).not.toContain(oldest);

  const pages: string[][] = [firstPage];
  for (let index = 2; ; index += 1) {
    const next = nav.getByRole('button', { name: 'Дараах' });
    if (await next.isDisabled()) break;
    const before = pages[pages.length - 1].join('|');
    await next.click();
    await expect(nav).toContainText(`${index} / `);
    // The row set must actually change, otherwise the pager could be read mid-request.
    await expect.poll(async () => (await nameCells().allInnerTexts()).map((text) => text.trim()).join('|'))
      .not.toBe(before);
    const pageRows = (await nameCells().allInnerTexts()).map((text) => text.trim());
    expect(pageRows.length).toBeLessThanOrEqual(25);
    pages.push(pageRows);
  }
  expect(pages.length).toBeGreaterThanOrEqual(2);
  for (const pageRows of pages.slice(0, -1)) expect(pageRows).toHaveLength(25);
  const lastPage = pages[pages.length - 1].join('|');
  await nav.getByRole('button', { name: 'Өмнөх' }).click();
  await expect(rows).toHaveCount(25);
  await expect.poll(async () => (await nameCells().allInnerTexts()).map((text) => text.trim()).join('|'))
    .not.toBe(lastPage);
  const backToFirst = (await nameCells().allInnerTexts()).map((text) => text.trim());
  expect(backToFirst).toContain(newest);
  expect(backToFirst.join('\n')).not.toContain(oldest);
});
