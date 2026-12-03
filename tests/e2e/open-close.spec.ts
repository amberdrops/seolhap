import { expect, test, type Page } from '@playwright/test';

// 1단계의 여닫기를 브라우저 모드에서 확인한다 (docs/06-implementation-plan.md 1단계 완료 기준).
// 브라우저 모드에는 창이 따로 없어서, 탭 페이지에서 서랍을 열면 그 서랍의 페이지로 옮겨 간다.
// 진짜 창에서의 동작(포커스, 창 숨김)은 `npm run tauri dev`로 따로 본다.

const shots = 'test-results/screens';

// 탭 페이지에서 탭이 놓인 자리 (화면 1440×900, 위에서 96)
const APPS_TAB = { x: 1435, y: 150 };
const LINKS_TAB = { x: 1435, y: 270 };
const AWAY = { x: 700, y: 600 };

interface MockCall {
  command: string;
  args: Record<string, unknown>;
}

function calls(page: Page, command: string): Promise<MockCall[]> {
  return page.evaluate(
    (name) => (window as unknown as { __seolhapMock: { calls: MockCall[] } }).__seolhapMock.calls.filter((c) => c.command === name),
    command,
  );
}

// 탭이 서랍을 열라고 한 순간(서랍 페이지를 요청한 순간)을 기다린다. 걸린 시간은 여기까지만 잰다.
// 서랍 페이지를 다 읽는 시간은 개발 서버 사정이라(새로 띄운 직후에는 몇 초) 탭의 반응 시간이 아니다.
function openRequested(page: Page, kind: 'apps' | 'links') {
  return page.waitForRequest((r) => r.isNavigationRequest() && new URL(r.url()).pathname === `/drawer-${kind}.html`, {
    timeout: 3000,
  });
}

test.describe('탭 창', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/tab.html');
    await expect(page.locator('.edge-tab')).toHaveCount(2);
    // 탭 단추는 HTML에 있어서 스크립트보다 먼저 보인다. 스크립트가 듣기 시작한 뒤에 마우스를 움직인다
    // (mock은 탭 창의 스크립트가 처음 명령을 부를 때 읽힌다).
    await page.waitForFunction(() => '__seolhapMock' in window);
    await page.mouse.move(AWAY.x, AWAY.y);
  });

  test('0.5초 머무르면 열린다', async ({ page }) => {
    const requested = openRequested(page, 'links');
    const started = Date.now();
    await page.mouse.move(LINKS_TAB.x, LINKS_TAB.y);
    await requested;
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(480);
    expect(took).toBeLessThan(1500);
    await page.waitForURL('**/drawer-links.html');
    await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');
  });

  test('머무는 동안 그 탭만 나오고 진행 링이 돈다', async ({ page }) => {
    // 머무는 시간이 차면 서랍 페이지로 넘어가 버린다. 화면을 찍는 동안 넘어가지 않게 페이지의 시계를 멈추고
    // 필요한 만큼만 돌린다 (PC가 바쁘면 화면을 찍는 데만 1초가 넘게 걸린다. CSS의 움직임은 시계와 상관없이 흐른다).
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 60_000);
    // 머무는 시간은 가장 길게(1500) 잡는다. 설정이 바뀌면 탭 창이 바로 따른다.
    await page.evaluate(() =>
      (window as unknown as { __seolhapMock: { invoke(c: string, a: unknown): Promise<unknown> } }).__seolhapMock.invoke(
        'settings_set',
        { patch: { open: { dwellMs: 1500 } } },
      ),
    );
    const links = page.getByRole('button', { name: '링크 서랍' });
    const apps = page.getByRole('button', { name: '앱 서랍' });

    await page.mouse.move(LINKS_TAB.x, LINKS_TAB.y);
    await expect(links).toHaveClass(/is-out/);
    await expect(apps).not.toHaveClass(/is-out/);
    // 0.15초 뒤부터 진행 링이 돈다.
    await expect(links).not.toHaveClass(/is-counting/);
    await page.clock.runFor(200);
    await expect(links).toHaveClass(/is-counting/);
    await expect(links.locator('.tab-label')).toHaveCSS('opacity', '1');

    // 시안의 "닫힌 상태"와 비교할 화면: 링크 탭이 46까지 나와 있고 앱 탭은 쉬는 두께다.
    await expect.poll(async () => (await links.boundingBox())!.x).toBe(1440 - 46);
    expect((await apps.boundingBox())!.x).toBe(1440 - 12);
    await page.clock.runFor(600);
    await page.screenshot({ path: `${shots}/tab-dwell.png` });
    // 0.8초가 지났다. 머무는 시간(1.5초)이 차기 전이라 아직 열리지 않았다.
    expect(page.url()).toContain('tab.html');
    expect(await calls(page, 'drawer_open')).toEqual([]);

    // 나머지 시간이 차면 열린다.
    await page.clock.runFor(800);
    await page.waitForURL('**/drawer-links.html', { timeout: 4000 });
  });

  test('스쳐 지나가면 열리지 않는다', async ({ page }) => {
    await page.mouse.move(APPS_TAB.x, APPS_TAB.y);
    await page.waitForTimeout(250);
    await page.mouse.move(AWAY.x, AWAY.y);
    await page.waitForTimeout(800);

    expect(page.url()).toContain('tab.html');
    expect(await calls(page, 'drawer_open')).toEqual([]);
    await expect(page.getByRole('button', { name: '앱 서랍' })).not.toHaveClass(/is-out/);
    // 탭이 다 들어간 뒤에 창 폭을 되돌린다
    expect((await calls(page, 'tab_pointer')).map((c) => c.args.phase)).toEqual(['enter', 'leave']);
  });

  test('클릭하면 바로 열린다', async ({ page }) => {
    const requested = openRequested(page, 'apps');
    const started = Date.now();
    await page.mouse.click(APPS_TAB.x, APPS_TAB.y);
    await requested;
    expect(Date.now() - started).toBeLessThan(450);
    await page.waitForURL('**/drawer-apps.html');
  });

  test('탭을 위아래로 끌면 세로 위치가 바뀌고 서랍은 열리지 않는다', async ({ page }) => {
    await page.mouse.move(APPS_TAB.x, APPS_TAB.y);
    await page.mouse.down();
    await page.mouse.move(APPS_TAB.x, APPS_TAB.y + 60, { steps: 6 });
    await page.mouse.move(APPS_TAB.x, APPS_TAB.y + 120, { steps: 6 });
    await page.waitForTimeout(100);
    await page.mouse.up();
    await page.waitForTimeout(700);

    const offsets = (await calls(page, 'tab_set_offset')).map((c) => c.args.offsetY);
    expect(offsets.at(-1)).toBe(96 + 120);
    expect(await calls(page, 'drawer_open')).toEqual([]);
    expect(page.url()).toContain('tab.html');
    expect((await page.getByRole('button', { name: '앱 서랍' }).boundingBox())!.y).toBe(96 + 120);
  });
});

test.describe('서랍 창', () => {
  const INSIDE = { x: 1100, y: 300 };
  const drawer = (page: Page) => page.locator('.drawer');

  test.beforeEach(async ({ page }) => {
    await page.goto('/drawer-apps.html');
    await expect(drawer(page)).toHaveAttribute('data-state', 'open');
    await page.mouse.move(INSIDE.x, INSIDE.y);
  });

  test('마우스가 나가고 0.4초 뒤에 닫힌다', async ({ page }) => {
    await page.mouse.move(200, 300);
    await page.mouse.move(-5, 300); // 창 밖으로
    await page.waitForTimeout(250);
    await expect(drawer(page)).toHaveAttribute('data-state', 'open');
    await expect(drawer(page)).toHaveAttribute('data-state', 'closed', { timeout: 1000 });
  });

  test('닫히기 전에 돌아오면 닫히지 않는다', async ({ page }) => {
    await page.mouse.move(-5, 300);
    await page.waitForTimeout(200);
    await page.mouse.move(INSIDE.x, INSIDE.y);
    await page.waitForTimeout(600);
    await expect(drawer(page)).toHaveAttribute('data-state', 'open');
  });

  test('Esc로 닫힌다', async ({ page }) => {
    await page.keyboard.press('Escape');
    await expect(drawer(page)).toHaveAttribute('data-state', 'closing');
    await expect(drawer(page)).toHaveAttribute('data-state', 'closed');
  });

  test('서랍 바깥을 누르면 바로 닫힌다', async ({ page }) => {
    await page.mouse.click(300, 700);
    await expect(drawer(page)).toHaveAttribute('data-state', 'closed', { timeout: 350 });
  });

  test('다른 탭을 누르면 서랍이 바뀐다', async ({ page }) => {
    await page.getByRole('navigation', { name: '서랍' }).getByRole('button', { name: '링크 서랍' }).click();
    await page.waitForURL('**/drawer-links.html');
    await expect(page.getByRole('heading', { name: '링크', exact: true })).toBeVisible();
    await expect(drawer(page)).toHaveAttribute('data-state', 'open');
  });

  test('열린 쪽 탭을 다시 누르면 닫힌다', async ({ page }) => {
    await page.getByRole('navigation', { name: '서랍' }).getByRole('button', { name: '앱 서랍' }).click();
    await expect(drawer(page)).toHaveAttribute('data-state', 'closed');
  });

  test('고정해 두면 마우스가 나가도 닫히지 않는다', async ({ page }) => {
    const pin = page.getByRole('button', { name: '서랍 고정' });
    await pin.click();
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: `${shots}/drawer-apps-pinned.png` });

    await page.mouse.move(-5, 300);
    await page.waitForTimeout(900);
    await expect(drawer(page)).toHaveAttribute('data-state', 'open');

    // 고정을 풀면 다시 닫힘 지연을 센다
    await pin.click();
    await page.mouse.move(-5, 300);
    await expect(drawer(page)).toHaveAttribute('data-state', 'closed', { timeout: 1500 });
  });
});
