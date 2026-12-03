import { expect, test, type Page } from '@playwright/test';

// 탭 하나만 켜기 (설정의 `tab.show`: both / apps / links. docs/02-ux-spec.md 1·8절).
// 꺼 둔 서랍은 탭도 단축키도 트레이 메뉴도 쓰지 않는다. 여기서는 화면이 따르는 것을 본다:
// 탭 창의 탭, 서랍의 탭 열, 다른 서랍 결과 안내, 설정 창.
// 탭 창의 높이와 단축키·트레이는 Rust 테스트(placement.rs, settings.rs)와 진짜 프로그램 확인으로 본다.

const shots = 'test-results/screens';

const set = (page: Page, patch: unknown) =>
  page.evaluate((p) => (window as unknown as { __seolhapMock: { invoke(c: string, a: unknown): Promise<unknown> } }).__seolhapMock.invoke('settings_set', { patch: p }), patch);

const shownTabs = (page: Page, selector: string) => page.locator(selector).evaluateAll((els) => els.filter((el) => (el as HTMLElement).offsetParent !== null).map((el) => el.textContent?.trim()));

test('탭 창: 꺼 둔 탭은 보이지 않고, 남은 탭이 첫 자리에 온다', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-03T09:00:00') });
  await page.goto('/tab.html');
  await page.waitForFunction(() => '__seolhapMock' in window);
  await page.mouse.move(700, 600);
  await page.clock.pauseAt(new Date('2026-12-03T10:00:00'));
  expect(await shownTabs(page, '.edge-tab')).toEqual(['앱', '링크']);

  await set(page, { tab: { show: 'links' } });
  await expect.poll(() => shownTabs(page, '.edge-tab')).toEqual(['링크']);
  // 링크 탭이 앱 탭의 자리(위에서 96)에 온다.
  const tab = (await page.locator('.edge-tab[data-kind="links"]').boundingBox())!;
  expect([tab.y, tab.height]).toEqual([96, 112]);
  // 안내 말풍선도 그 탭의 높이에 뜬다 (탭 창의 높이가 112뿐이라 아래 자리에 두면 잘린다).
  await page.mouse.move(1435, 150);
  await expect(page.locator('.edge-tab.is-out')).toHaveCount(1);
  await expect.poll(async () => (await page.locator('.tab-hint').boundingBox())!.y).toBe(96 + 12);
  await page.screenshot({ path: `${shots}/tab-show-links.png`, clip: { x: 1040, y: 60, width: 400, height: 320 } });

  // 나와 있던 탭을 끄면 그 탭은 쉬는 상태로 돌아간다 (마우스 아래에 온 앱 탭이 대신 나온다).
  await set(page, { tab: { show: 'apps' } });
  await expect.poll(() => shownTabs(page, '.edge-tab')).toEqual(['앱']);
  await expect(page.locator('.edge-tab[data-kind="links"]')).not.toHaveClass(/is-out/);

  await set(page, { tab: { show: 'both' } });
  await expect.poll(() => shownTabs(page, '.edge-tab')).toEqual(['앱', '링크']);
});

test('서랍: 탭 열에 켜 둔 탭만 있고, 꺼 둔 서랍의 결과는 알리지 않는다', async ({ page }) => {
  await page.goto('/drawer-apps.html');
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');
  // 다 미끄러져 나온 뒤에 만진다 (나오는 중에 검색창에 글자를 넣으면 브라우저가 그쪽으로 화면을 넘긴다).
  await expect.poll(() => page.locator('.drawer').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  await expect(page.locator('.drawer-tab')).toHaveText(['앱', '링크']);

  // 앱 서랍에 없고 링크 서랍에 있는 것을 찾으면 알려 준다.
  await page.locator('.search-input').fill('나이스');
  await expect(page.getByText('‘나이스’에 맞는 앱이 없어요')).toBeVisible();
  await expect(page.getByRole('button', { name: '링크 서랍에 1건 있어요' })).toBeVisible();

  // 링크 서랍을 꺼 두면 탭도, 안내도 없다.
  await set(page, { tab: { show: 'apps' } });
  await expect(page.locator('.drawer-tab')).toHaveText(['앱']);
  await expect(page.getByText('‘나이스’에 맞는 앱이 없어요')).toBeVisible();
  await expect(page.getByRole('button', { name: /링크 서랍에/ })).toHaveCount(0);
  await page.screenshot({ path: `${shots}/tab-show-apps-drawer.png` });
});

test('설정 창: 켜 둘 탭을 고르고, 꺼 둔 서랍의 단축키에는 까닭을 적는다', async ({ page }) => {
  await page.goto('/settings.html');
  await page.waitForFunction(() => '__seolhapMock' in window);
  const group = page.getByRole('group', { name: '켜 둘 탭' });
  await expect(group.getByRole('radio', { name: '둘 다' })).toBeChecked();

  await group.getByRole('radio', { name: '링크만' }).check();
  const patches = await page.evaluate(() =>
    (window as unknown as { __seolhapMock: { calls: { command: string; args: { patch: unknown } }[] } }).__seolhapMock.calls.filter((c) => c.command === 'settings_set').map((c) => c.args.patch),
  );
  expect(patches.at(-1)).toEqual({ tab: { show: 'links' } });
  await expect(group.getByRole('radio', { name: '링크만' })).toBeChecked();

  // 꺼 둔 앱 서랍의 단축키: 다른 프로그램 탓으로 적지 않고, 꺼 두었다고 적는다.
  const apps = page.getByTestId('hotkey-apps');
  await expect(apps.getByText('꺼 둔 서랍이에요. 다시 켜면 이 단축키를 들어요.')).toBeVisible();
  await expect(apps.getByRole('alert')).toHaveCount(0);
  await expect(page.getByTestId('hotkey-links').getByText('꺼 둔 서랍이에요')).toHaveCount(0);
  await group.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${shots}/tab-show-settings.png` });
});
