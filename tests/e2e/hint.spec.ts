import { expect, test, type Page } from '@playwright/test';

// 처음 사용 안내 말풍선 (docs/02-ux-spec.md 1절, 시안의 "닫힌 상태").
// 서랍을 세 번 열 때까지, 탭이 나와 있는 동안 그 옆에 보인다. 몇 번 열었는지는 Rust가 센다
// (src-tauri/src/settings.rs의 `count_hint_open`). 여기서는 그 값에 따라 탭 창이 그리는 것을 본다.
// 진짜 창에서 탭 창이 말풍선 자리만큼 넓어지는 것은 Rust 테스트(placement.rs)와 손 확인으로 본다.

const shots = 'test-results/screens';

// 탭 페이지에서 탭이 놓인 자리 (화면 1440×900, 위에서 96)
const APPS_TAB = { x: 1435, y: 150 };
const LINKS_TAB = { x: 1435, y: 270 };
const AWAY = { x: 700, y: 600 };

const set = (page: Page, patch: unknown) =>
  page.evaluate((p) => (window as unknown as { __seolhapMock: { invoke(c: string, a: unknown): Promise<unknown> } }).__seolhapMock.invoke('settings_set', { patch: p }), patch);

const shown = (page: Page) => page.locator('.tab-hint').evaluate((el) => getComputedStyle(el).opacity === '1' && getComputedStyle(el).visibility === 'visible');
const hidden = (page: Page) => page.locator('.tab-hint').evaluate((el) => getComputedStyle(el).visibility === 'hidden');

/**
 * 탭 페이지를 띄우고 페이지의 시계를 멈춘다. 머무는 시간이 차면 서랍 페이지로 넘어가 버리므로,
 * 타이머는 테스트가 돌리는 만큼만 가게 한다 (`page.clock.runFor`). CSS의 움직임은 시계와 상관없이 흐른다.
 */
async function tabPage(page: Page, query = ''): Promise<void> {
  await page.clock.install({ time: new Date('2026-12-01T09:00:00') });
  await page.goto(`/tab.html${query}`);
  await expect(page.locator('.edge-tab')).toHaveCount(2);
  // mock은 탭 창의 스크립트가 처음 명령을 부를 때 읽힌다. 그 뒤에 마우스를 움직인다.
  await page.waitForFunction(() => '__seolhapMock' in window);
  await page.mouse.move(AWAY.x, AWAY.y);
  await page.clock.pauseAt(new Date('2026-12-01T10:00:00'));
}

test('탭에 마우스를 올리면 그 옆에 안내 말풍선이 뜨고, 떠나면 들어간다', async ({ page }) => {
  await tabPage(page);
  const hint = page.locator('.tab-hint');
  expect(await hidden(page)).toBe(true);

  await page.mouse.move(LINKS_TAB.x, LINKS_TAB.y);
  await expect.poll(() => shown(page)).toBe(true);
  await expect(hint.locator('.tab-hint-title')).toHaveText('0.5초 머무르면 열려요');
  await expect(hint.locator('.tab-hint-body')).toContainText('스쳐 지나가면 반응하지 않아요.');
  await expect(hint.locator('.tab-hint-body')).toContainText('클릭하면 바로 열려요.');
  // 시안의 자리: 오른쪽에서 62, 위에서 228, 폭 270.
  const box = (await hint.boundingBox())!;
  expect([box.x, box.y, box.width]).toEqual([1440 - 62 - 270, 228, 270]);
  // 글자는 15px 이상이고 Pretendard다.
  for (const part of ['.tab-hint-title', '.tab-hint-body']) {
    const style = await hint.locator(part).evaluate((el) => [parseFloat(getComputedStyle(el).fontSize), getComputedStyle(el).fontFamily]);
    expect(style[0]).toBeGreaterThanOrEqual(15);
    expect(style[1]).toContain('Pretendard');
  }
  // 0.15초 뒤부터 진행 링이 돈다. 시안의 "닫힌 상태"와 같은 모습이다 (reference/screenshots/closed.png).
  await page.clock.runFor(200);
  await expect(page.locator('.edge-tab.is-counting')).toHaveCount(1);
  await page.screenshot({ path: `${shots}/closed-hint.png` });

  // 머무는 시간은 설정을 따른다.
  await set(page, { open: { dwellMs: 1500 } });
  await expect(hint.locator('.tab-hint-title')).toHaveText('1.5초 머무르면 열려요');

  // 앱 탭으로 옮기면 그 탭의 높이로 간다.
  await page.mouse.move(APPS_TAB.x, APPS_TAB.y);
  await expect.poll(async () => (await hint.boundingBox())!.y).toBe(96 + 12);

  await page.mouse.move(AWAY.x, AWAY.y);
  await expect.poll(() => hidden(page)).toBe(true);
});

test('서랍을 세 번 열고 나면 말풍선이 나오지 않는다', async ({ page }) => {
  await tabPage(page);
  await set(page, { hints: { dwellHintShown: 2 } });
  await page.mouse.move(LINKS_TAB.x, LINKS_TAB.y);
  await expect.poll(() => shown(page)).toBe(true);

  // 세 번째로 열렸다 (Rust가 세어 설정을 바꾸고 창들에 알린다). 떠 있던 말풍선도 바로 거둔다.
  await set(page, { hints: { dwellHintShown: 3 } });
  await expect.poll(() => hidden(page)).toBe(true);
  await page.mouse.move(AWAY.x, AWAY.y);
  await page.mouse.move(APPS_TAB.x, APPS_TAB.y);
  await expect(page.locator('.edge-tab.is-out')).toHaveCount(1);
  expect(await hidden(page)).toBe(true);

  // 설정 창의 "다시 보기"가 0으로 되돌리면 다시 나온다.
  await set(page, { hints: { dwellHintShown: 0 } });
  await page.mouse.move(AWAY.x, AWAY.y);
  await page.mouse.move(APPS_TAB.x, APPS_TAB.y);
  await expect.poll(() => shown(page)).toBe(true);
});

test('클릭으로만 열 때는 말이 다르고, 왼쪽 가장자리에서는 탭의 오른쪽에 뜬다', async ({ page }) => {
  await tabPage(page);
  await set(page, { open: { mode: 'click' } });
  await page.mouse.move(APPS_TAB.x, APPS_TAB.y);
  await expect.poll(() => shown(page)).toBe(true);
  await expect(page.locator('.tab-hint-title')).toHaveText('클릭하면 열려요');

  await tabPage(page, '?edge=left');
  await expect(page.locator('html')).toHaveAttribute('data-edge', 'left');
  await page.mouse.move(5, 150);
  await expect.poll(() => shown(page)).toBe(true);
  expect((await page.locator('.tab-hint').boundingBox())!.x).toBe(62);
  await page.screenshot({ path: `${shots}/closed-hint-left.png`, clip: { x: 0, y: 60, width: 420, height: 320 } });
});

test('설정 창: 안내를 다 본 뒤에는 "다시 보기"로 되돌릴 수 있다', async ({ page }) => {
  await page.goto('/settings.html');
  await page.waitForFunction(() => '__seolhapMock' in window);
  const again = page.getByRole('button', { name: '처음 사용 안내 다시 보기' });
  // 아직 한 번도 열지 않았으면 되돌릴 것이 없다.
  await expect(again).toBeDisabled();
  await set(page, { hints: { dwellHintShown: 3 } });
  await expect(again).toBeEnabled();
  await again.click();
  await expect(again).toBeDisabled();
  const patches = await page.evaluate(() =>
    (window as unknown as { __seolhapMock: { calls: { command: string; args: { patch: unknown } }[] } }).__seolhapMock.calls.filter((c) => c.command === 'settings_set').map((c) => c.args.patch),
  );
  expect(patches.at(-1)).toEqual({ hints: { dwellHintShown: 0 } });
});
