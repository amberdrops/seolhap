import { expect, test, type Page } from '@playwright/test';

// 설정 창 (docs/02-ux-spec.md 8절). 브라우저 모드에서 mock을 상대로 본다.
// 고친 것이 그 자리에서 `settings_set`으로 가는지, 자리·단축키·백업 화면이 맞는지를 확인한다.
// 진짜 창에서 실제로 반영되는지(탭 두께, 단축키 다시 잡기, 자리 옮기기)는 tools/real-settings.mjs가 본다.

interface Call {
  command: string;
  args: Record<string, unknown>;
}

const calls = (page: Page, command: string): Promise<Call[]> =>
  page.evaluate((name) => (window as unknown as { __seolhapMock: { calls: Call[] } }).__seolhapMock.calls.filter((c) => c.command === name), command);

const lastPatch = async (page: Page): Promise<unknown> => (await calls(page, 'settings_set')).at(-1)?.args.patch;

test('켜고 끄는 항목과 고르는 항목은 누르는 대로 저장된다', async ({ page }) => {
  await page.goto('/settings.html');

  const close = page.getByRole('switch', { name: '실행 후 닫기' });
  await expect(close).toBeChecked();
  await close.click();
  await expect(close).not.toBeChecked();
  expect(await lastPatch(page)).toEqual({ open: { closeAfterLaunch: false } });

  await page.getByRole('radio', { name: '클릭만' }).check();
  expect(await lastPatch(page)).toEqual({ open: { mode: 'click' } });
  // 클릭만으로 열 때는 머무는 시간이 쓰이지 않는다.
  await expect(page.getByLabel('머무는 시간')).toBeDisabled();

  await page.getByRole('radio', { name: '두 번 클릭' }).check();
  expect(await lastPatch(page)).toEqual({ open: { launchClick: 'double' } });
  await page.getByRole('radio', { name: '탭 전체' }).check();
  expect(await lastPatch(page)).toEqual({ links: { colorMark: 'tab' } });

  for (const [name, patch] of [
    ['인터넷에서 사이트 아이콘 받기', { links: { fetchFaviconOnline: true } }],
    ['전체화면과 발표 중에 숨기기', { behavior: { hideOnFullscreen: false } }],
    ['Windows 시작 시 실행', { behavior: { autostart: true } }],
  ] as const) {
    await page.getByRole('switch', { name }).click();
    expect(await lastPatch(page)).toEqual(patch);
  }
  // 소리 파일(에셋)이 없으면 켤 수 없게 해 둔다. 나무 종류는 manifest에 있는 것만 고를 수 있다.
  await expect(page.getByRole('switch', { name: '소리' })).toBeDisabled();
  await expect(page.getByLabel('나무 종류').locator('option')).toHaveText(['호두']);
  await expect(page.getByLabel('나무 종류')).toHaveValue('walnut');
});

test('막대는 움직인 값을 보여 주고 잠깐 뒤에 저장한다', async ({ page }) => {
  await page.goto('/settings.html');
  const delay = page.getByLabel('닫힘 지연');
  await delay.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(delay).toHaveValue('500');
  await expect(page.locator('output', { hasText: '500ms' }).last()).toBeVisible();
  await expect.poll(() => lastPatch(page)).toEqual({ open: { closeDelayMs: 500 } });
  // 누를 때마다가 아니라 멈춘 뒤 한 번만 보낸다.
  expect(await calls(page, 'settings_set')).toHaveLength(1);

  const rest = page.getByLabel('쉬는 탭의 두께');
  await rest.focus();
  await page.keyboard.press('End');
  await expect(rest).toHaveValue('24');
  await expect.poll(() => lastPatch(page)).toEqual({ tab: { restThickness: 24 } });
});

test('움직임 줄이기를 켜면 창에 바로 입힌다', async ({ page }) => {
  await page.goto('/settings.html');
  await expect(page.locator('html')).not.toHaveClass(/reduce-motion/);
  await page.getByRole('switch', { name: '움직임 줄이기' }).click();
  await expect(page.locator('html')).toHaveClass(/reduce-motion/);
});

test('모니터가 하나면 양쪽 가장자리를, 둘이면 바깥 가장자리 두 곳만 보여 준다', async ({ page }) => {
  await page.goto('/settings.html');
  const options = page.getByTestId('anchor-options').getByRole('radio');
  await expect(options).toHaveCount(2);
  await expect(page.getByRole('radio', { name: '화면 오른쪽' })).toBeChecked();

  await page.goto('/settings.html?monitors=2');
  await expect(options).toHaveCount(2);
  await expect(page.getByRole('radio', { name: '오른쪽 모니터의 오른쪽' })).toBeChecked();
  // 맞닿은 안쪽 가장자리(왼쪽 모니터의 오른쪽, 오른쪽 모니터의 왼쪽)는 없다.
  await expect(page.getByTestId('anchor-options')).toHaveText('왼쪽 모니터의 왼쪽오른쪽 모니터의 오른쪽');

  await page.getByRole('radio', { name: '왼쪽 모니터의 왼쪽' }).check();
  expect((await calls(page, 'anchor_set')).at(-1)?.args).toEqual({ monitor: '\\\\.\\DISPLAY1', edge: 'left' });
  // 자리가 바뀌었다는 알림을 받아 목록을 다시 읽는다.
  await expect(page.getByRole('radio', { name: '왼쪽 모니터의 왼쪽' })).toBeChecked();
  await page.screenshot({ path: 'test-results/screens/settings-dual.png' });
});

test('단축키: 누른 조합을 받아 적고, 지우거나 기본값으로 되돌린다', async ({ page }) => {
  await page.goto('/settings.html');
  const row = page.getByTestId('hotkey-apps');
  const field = row.getByRole('button', { name: /앱 서랍 단축키 바꾸기/ });
  await expect(field).toHaveText('Ctrl+Alt+Space');
  await expect(row.getByRole('button', { name: '기본값' })).toBeDisabled();

  await field.click();
  await expect(field).toHaveText('누를 조합…');
  await expect(row.getByRole('status')).toContainText('쓸 조합을 눌러 주세요');
  // Ctrl이나 Alt 없이 누른 글쇠는 받지 않는다.
  await page.keyboard.press('KeyK');
  await expect(row.getByRole('status')).toContainText('Ctrl이나 Alt와 함께');
  await page.keyboard.press('Control+Alt+Shift+KeyK');
  await expect(field).toHaveText('Ctrl+Alt+Shift+K');
  expect(await lastPatch(page)).toEqual({ hotkeys: { apps: 'Ctrl+Alt+Shift+K' } });

  // Esc는 받던 것을 그만둔다.
  await field.click();
  await page.keyboard.press('Escape');
  await expect(field).toHaveText('Ctrl+Alt+Shift+K');

  await row.getByRole('button', { name: '지우기' }).click();
  await expect(field).toHaveText('없음');
  await expect(row).toContainText('단축키 없이 써요');
  await row.getByRole('button', { name: '기본값' }).click();
  await expect(field).toHaveText('Ctrl+Alt+Space');
  expect(await lastPatch(page)).toEqual({ hotkeys: { apps: null } });
});

test('단축키를 다른 프로그램이 쓰고 있으면 알리고 다른 조합을 권한다', async ({ page }) => {
  await page.goto('/settings.html?hotkeys=busy');
  const row = page.getByTestId('hotkey-links');
  await expect(row.getByRole('alert')).toContainText('다른 프로그램이 쓰고 있어서 이 단축키는 지금 쓸 수 없어요');
  const field = row.getByRole('button', { name: /링크 서랍 단축키 바꾸기/ });
  await expect(field).toHaveCSS('text-decoration-line', 'line-through');
  await page.screenshot({ path: 'test-results/screens/settings-hotkeys-busy.png' });
});

test('기본 색 목록: 바꾸고 빼고 더하고 처음 색으로 되돌린다', async ({ page }) => {
  await page.goto('/settings.html');
  const colors = page.getByTestId('palette').locator('input[type=color]');
  await expect(colors).toHaveCount(8);
  // 노란색이 없다 (R과 G가 모두 높고 B가 낮은 색).
  const values = await colors.evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));
  for (const hex of values) {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    expect(r > 180 && g > 160 && b < 120, hex).toBe(false);
  }

  await page.getByRole('button', { name: '1번째 색 빼기' }).click();
  await expect(colors).toHaveCount(7);
  await page.getByRole('button', { name: '색 더하기' }).click();
  await expect(colors).toHaveCount(8);
  await colors.first().fill('#123456');
  await expect.poll(async () => ((await lastPatch(page)) as { appearance: { palette: string[] } }).appearance.palette[0]).toBe('#123456');
  await page.getByRole('button', { name: '처음 색으로' }).click();
  await expect(colors.first()).toHaveValue(values[0]);
});

test('데이터: 지금 백업하고, 물어본 뒤에 백업에서 되돌린다', async ({ page }) => {
  await page.goto('/settings.html');
  const data = page.getByRole('region', { name: '데이터' });
  await data.getByRole('button', { name: '데이터 폴더 열기' }).click();
  expect(await calls(page, 'data_dir_open')).toHaveLength(1);

  const before = await data.getByTestId('backups').locator('li').count();
  await data.getByRole('button', { name: '지금 백업' }).click();
  await expect(data.getByRole('status')).toHaveText('지금 상태를 백업했어요');
  const items = data.getByTestId('backups').locator('li');
  await expect(items).toHaveCount(before + 1);
  await expect(items.first()).toContainText(/앱 \d+개 · 링크 \d+개/);

  // 한 번 더 묻는다. 그만두면 아무 일도 없다.
  await items.first().getByRole('button', { name: '되돌리기' }).click();
  await expect(items.first()).toContainText('이 백업으로 바꿀까요?');
  await items.first().getByRole('button', { name: '그만두기' }).click();
  expect(await calls(page, 'backup_restore')).toHaveLength(0);

  await items.first().getByRole('button', { name: '되돌리기' }).click();
  await items.first().getByRole('button', { name: '되돌리기' }).click();
  await expect(data.getByRole('status')).toContainText('백업으로 되돌렸어요');
  expect(await calls(page, 'backup_restore')).toHaveLength(1);
  await page.screenshot({ path: 'test-results/screens/settings-data.png', fullPage: true });
});

test('즐겨찾기 가져오기를 설정 창에서도 할 수 있다', async ({ page }) => {
  await page.goto('/settings.html');
  await page.getByRole('region', { name: '링크' }).getByRole('button', { name: '가져오기' }).click();
  const dialog = page.getByRole('dialog', { name: '즐겨찾기 가져오기' });
  await expect(dialog).toBeVisible();
  // 설정 창에는 닫힘을 막을 서랍이 없다.
  expect(await calls(page, 'drawer_hold')).toHaveLength(0);
  await dialog.getByLabel('모두 고르기').first().check();
  await dialog.getByRole('button', { name: /개 가져오기/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('region', { name: '링크' }).locator('.settings-note')).toContainText(/카드 \d+장을 넣었어요|새로 넣을 것이 없었어요/);

  // Esc로 닫는다.
  await page.getByRole('region', { name: '링크' }).getByRole('button', { name: '가져오기' }).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('서랍의 톱니바퀴 단추로 설정 창을 연다', async ({ page }) => {
  await page.goto('/drawer-apps.html');
  await page.getByRole('button', { name: '설정', exact: true }).click();
  expect(await calls(page, 'settings_open')).toHaveLength(1);
});
