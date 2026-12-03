import { expect, test, type Page } from '@playwright/test';

// 서랍 크기를 내용에 맞추기 (2026-12-03): 앱 서랍은 칸이 하나뿐이면 한 열 폭으로 좁아지고,
// 링크 서랍은 카드가 놓인 만큼만 높다 (520~820). 맨 끝 카드는 면이 길게 보인다.
// 앱 서랍의 칸은 링크 서랍의 카드 칸과 같은 진한 나무다.
// 진짜 창의 크기는 Rust 테스트(placement.rs의 `fit_width`, `fit_height`)가 본다.

const shots = 'test-results/screens';

interface MockCall {
  command: string;
  args: Record<string, unknown>;
}

async function open(page: Page, path: string): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(path);
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');
  await expect.poll(() => page.locator('.drawer').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  await page.evaluate(() => document.fonts.ready);
  return errors;
}

const calls = (page: Page, command: string): Promise<MockCall[]> =>
  page.evaluate((name) => (window as unknown as { __seolhapMock: { calls: MockCall[] } }).__seolhapMock.calls.filter((c) => c.command === name), command);

const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;

/** "rgb(94, 61, 38)" → 밝기 (0~255) */
const light = (color: string): number => {
  const [r, g, b] = color.match(/\d+/g)!.map(Number);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test('앱 서랍: 칸이 하나뿐이면 한 열 폭으로 좁아지고, 칸이 늘면 제 폭으로 돌아온다', async ({ page }) => {
  const errors = await open(page, '/drawer-apps.html?library=empty');
  await expect(page.locator('.compartment')).toHaveCount(1);

  // 서랍 760 → 449 (칸 한 열 301과 열 사이 10을 뺀다). 화면 오른쪽 끝에 붙어 있다.
  const drawer = await box(page, '.drawer');
  expect([drawer.x + drawer.width, drawer.width]).toEqual([1440, 449]);
  // 칸은 좁아진 서랍을 꽉 채우고, 폭은 두 열일 때와 같다.
  expect((await box(page, '.compartment')).width).toBe(301);
  expect((await calls(page, 'drawer_set_height')).at(-1)!.args).toMatchObject({ width: 449 });
  // 제목 줄의 것들이 서랍 밖으로 나가지 않는다.
  const head = await box(page, '.drawer-head');
  for (const part of ['.drawer-title', '.pin-button']) {
    const b = await box(page, part);
    expect(b.x).toBeGreaterThanOrEqual(head.x);
    expect(b.x + b.width).toBeLessThanOrEqual(head.x + head.width);
  }
  await page.screenshot({ path: `${shots}/apps-narrow.png`, clip: { x: 900, y: 0, width: 540, height: 620 } });

  // 칸을 하나 더 만들면 두 열이 되고 서랍도 제 폭이다.
  // 좁은 서랍에서도 쪽지 창이 서랍 안에 다 들어온다.
  await page.getByRole('button', { name: '칸 더하기' }).click();
  const dialog = (await page.getByRole('dialog').boundingBox())!;
  const body = await box(page, '.drawer-body');
  expect(dialog.x).toBeGreaterThanOrEqual(body.x);
  expect(dialog.x + dialog.width).toBeLessThanOrEqual(body.x + body.width);
  await page.screenshot({ path: `${shots}/apps-narrow-dialog.png`, clip: { x: 900, y: 0, width: 540, height: 620 } });
  await page.getByLabel('새 칸의 이름').fill('둘째');
  await page.getByRole('button', { name: '더하기', exact: true }).click();
  await expect(page.locator('.compartment')).toHaveCount(2);
  await expect.poll(async () => (await box(page, '.drawer')).width).toBe(760);
  expect((await calls(page, 'drawer_set_height')).at(-1)!.args).toMatchObject({ width: 760 });
  expect(errors).toEqual([]);
});

test('앱 서랍: 칸은 링크 서랍의 카드 칸과 같은 진한 나무이고, 그 위의 글자는 밝다', async ({ page }) => {
  const errors = await open(page, '/drawer-apps.html');
  const compartment = page.locator('.compartment').first();
  const style = await compartment.evaluate((el) => {
    const s = getComputedStyle(el);
    return { border: s.borderTopColor, width: s.borderTopWidth, radius: s.borderTopLeftRadius, shadow: s.boxShadow };
  });
  expect(style).toMatchObject({ border: 'rgb(122, 82, 54)', width: '5px', radius: '4px' });
  expect(style.shadow).toContain('inset');

  // 앱 이름과 넣기 단추는 밝은 글자, 이름표(종이)는 어두운 글자다.
  const name = await page.locator('.app-name').first().evaluate((el) => getComputedStyle(el).color);
  const add = await page.locator('.compartment-add').first().evaluate((el) => getComputedStyle(el).color);
  const label = await page.locator('.compartment-label').first().evaluate((el) => getComputedStyle(el).color);
  expect(light(name)).toBeGreaterThan(220);
  expect(light(add)).toBeGreaterThan(220);
  expect(light(label)).toBeLessThan(60);
  await page.screenshot({ path: `${shots}/apps-dark-compartments.png` });

  // 링크 서랍의 카드 칸과 같은 테두리다.
  await open(page, '/drawer-links.html');
  const tray = await page.locator('.card-tray').evaluate((el) => {
    const s = getComputedStyle(el);
    return { border: s.borderTopColor, width: s.borderTopWidth, radius: s.borderTopLeftRadius };
  });
  expect(tray).toEqual({ border: style.border, width: style.width, radius: style.radius });
  expect(errors).toEqual([]);
});

test('링크 서랍: 카드가 놓인 만큼만 높고(520~820), 맨 끝 카드는 면이 길게 보인다', async ({ page }) => {
  const height = async () => (await box(page, '.drawer-body')).height;
  const invoke = (command: string, args: unknown) =>
    page.evaluate(([c, a]) => (window as unknown as { __seolhapMock: { invoke(c: string, a: unknown): Promise<unknown> } }).__seolhapMock.invoke(c as string, a), [command, args] as const);

  // 예시 데이터(가이드 3, 카드 11, 더미 1)는 시안의 높이를 다 쓴다.
  const errors = await open(page, '/drawer-links.html');
  expect(await height()).toBe(820);
  expect((await calls(page, 'drawer_set_height')).at(-1)!.args).toEqual({ height: 820 });

  // 카드가 한 장도 없으면 가장 낮은 높이다. 꺼낸 카드(270)가 들어갈 만큼은 남긴다.
  await open(page, '/drawer-links.html?library=empty');
  expect(await height()).toBe(520);
  await page.screenshot({ path: `${shots}/links-fit-empty.png` });

  // 카드를 넣으면 줄이 는 만큼 서랍이 커진다 (카드 한 줄은 36 + 틈 2).
  const categoryId = await page.locator('.guide-row').first().getAttribute('data-category-id');
  // 접힌 카테고리는 다섯 장까지만 보이므로 펼쳐 둔다.
  if ((await page.locator('.guide-tab').first().getAttribute('aria-expanded')) === 'false') await page.locator('.guide-tab').first().click();
  for (let i = 1; i <= 9; i += 1) await invoke('link_add', { url: `https://example.com/fit-${i}`, title: `맞춤 ${i}`, categoryId });
  await expect(page.locator('.card-row')).toHaveCount(9);
  await expect.poll(height).toBeGreaterThan(520);
  const nine = await height();
  await invoke('link_add', { url: 'https://example.com/fit-10', title: '맞춤 10', categoryId });
  await expect.poll(height).toBe(nine + 38);
  expect((await calls(page, 'drawer_set_height')).at(-1)!.args).toEqual({ height: nine + 38 });

  // 맨 끝 카드는 앞을 가릴 카드가 없어 면이 길게 보인다 (띠 10 + 38). 다른 카드는 띠만이다.
  const last = page.locator('.card-row.is-last');
  await expect(last).toHaveCount(1);
  await expect(last.locator('.card-title')).toHaveText('맞춤 10');
  expect((await last.locator('.card-edge').boundingBox())!.height).toBe(48);
  expect((await page.locator('.card-row:not(.is-last) .card-edge').first().boundingBox())!.height).toBe(10);
  // 늘어난 면은 목록 안에 들어 있어 넘겨야 보이는 일이 없다.
  const scroll = await page.getByTestId('card-scroll').evaluate((el) => [el.scrollHeight, el.clientHeight]);
  expect(scroll[0]).toBeLessThanOrEqual(scroll[1]);
  await page.screenshot({ path: `${shots}/links-fit.png` });
  expect(errors).toEqual([]);
});
