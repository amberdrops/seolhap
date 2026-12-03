import { expect, test, type Page } from '@playwright/test';

// 네 페이지가 브라우저 모드에서 뜨고, UI 규칙(Pretendard, 글자 15px 이상)을 지키는지 본다.
// 스크린샷은 test-results/screens/에 남긴다. reference/screenshots/와 눈으로 비교한다.

const shots = 'test-results/screens';

async function watchErrors(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  return errors;
}

/** 글자가 든 모든 요소의 글꼴과 크기를 확인한다. */
async function checkText(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  const bad = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
      const hasText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
      if (!hasText) continue;
      const style = getComputedStyle(el);
      if (parseFloat(style.fontSize) < 15) out.push(`${el.tagName} ${style.fontSize}`);
      if (!style.fontFamily.includes('Pretendard')) out.push(`${el.tagName} ${style.fontFamily}`);
    }
    return out;
  });
  expect(bad).toEqual([]);
  expect(await page.evaluate(() => document.fonts.check("600 15px 'Pretendard'", '설합'))).toBe(true);
}

test('탭 창: 오른쪽 끝에 쉬는 두께의 탭 두 개', async ({ page }) => {
  const errors = await watchErrors(page);
  await page.goto('/tab.html');
  const tabs = page.locator('.edge-tab');
  await expect(tabs).toHaveCount(2);
  await expect(page.getByRole('button', { name: '앱 서랍' })).toBeVisible();
  await expect(page.getByRole('button', { name: '링크 서랍' })).toBeVisible();

  // 탭은 나온 두께(46)로 그려 두고, 쉬는 동안에는 쉬는 두께(12)만 화면 안에 남긴다.
  const first = (await tabs.nth(0).boundingBox())!;
  const second = (await tabs.nth(1).boundingBox())!;
  expect(1440 - first.x).toBe(12);
  expect(first.width).toBe(46);
  expect(first.height).toBe(112);
  expect(first.y).toBe(96);
  expect(second.y - (first.y + first.height)).toBe(8);

  await page.screenshot({ path: `${shots}/tab.png` });
  expect(errors).toEqual([]);
});

/** 서랍 틀이 시안의 자리와 크기대로 놓였는지 본다 (reference/mockup.html: 왼쪽 680, 위 40, 폭 760). */
async function checkFrame(page: Page, kind: 'apps' | 'links', height: number, handleTop: number, handleHeight = 140): Promise<void> {
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');
  // 미끄러져 들어오는 움직임이 끝나기를 기다린다 (첫 화면은 글꼴을 읽느라 늦게 시작하기도 한다)
  await expect.poll(() => page.locator('.drawer').evaluate((el) => getComputedStyle(el).transform)).toBe('none');

  expect(await page.locator('.drawer-body').boundingBox()).toEqual({ x: 736, y: 40, width: 704, height });

  const active = kind === 'apps' ? '앱 서랍' : '링크 서랍';
  const other = kind === 'apps' ? '링크 서랍' : '앱 서랍';
  const nav = page.getByRole('navigation', { name: '서랍' });
  const activeBox = (await nav.getByRole('button', { name: active }).boundingBox())!;
  const otherBox = (await nav.getByRole('button', { name: other }).boundingBox())!;
  // 열린 쪽 탭은 56, 다른 쪽은 46. 둘 다 몸체에 붙어 있다.
  expect(activeBox.width).toBe(56);
  expect(otherBox.width).toBe(46);
  expect(activeBox.x + activeBox.width).toBe(736);
  expect(otherBox.x + otherBox.width).toBe(736);
  expect(Math.min(activeBox.y, otherBox.y)).toBe(96);

  expect(await page.locator('.drawer-handle').boundingBox()).toEqual({ x: 724, y: 40 + handleTop, width: 16, height: handleHeight });
}

test('앱 서랍: 예시 데이터를 읽어 서랍 틀과 칸을 그린다', async ({ page }) => {
  const errors = await watchErrors(page);
  await page.goto('/drawer-apps.html');
  await expect(page.getByRole('heading', { name: '앱', exact: true })).toBeVisible();
  await expect(page.getByTestId('count')).toContainText('실행파일');
  await expect(page.locator('.compartment')).toHaveCount(4);
  // 높이는 내용에 맞춘다: 검색창과 칸 두 줄이면 496 (시안은 520).
  // 손잡이는 시안의 자리(300)에 시안의 길이(140)로 놓인다. 칸과 아이콘은 apps.spec.ts가 본다.
  await checkFrame(page, 'apps', 496, 300);
  await checkText(page);
  await page.screenshot({ path: `${shots}/drawer-apps.png` });
  expect(errors).toEqual([]);
});

test('링크 서랍: 예시 데이터를 읽어 서랍 틀과 카드 목록을 그린다', async ({ page }) => {
  const errors = await watchErrors(page);
  await page.goto('/drawer-links.html');
  // 가이드 카드와 카드는 links.spec.ts가 본다.
  await expect(page.locator('.guide-row')).toHaveCount(3);
  await expect(page.getByRole('heading', { name: '링크', exact: true })).toBeVisible();
  await expect(page.getByTestId('count')).toContainText('카드');
  await checkFrame(page, 'links', 820, 580);
  await checkText(page);
  await page.screenshot({ path: `${shots}/drawer-links.png` });
  expect(errors).toEqual([]);
});

test('설정: 예시 설정을 읽어 일곱 묶음을 그린다', async ({ page }) => {
  const errors = await watchErrors(page);
  await page.goto('/settings.html');
  await expect(page.getByRole('heading', { name: '설정', level: 1 })).toBeVisible();
  // docs/02-ux-spec.md 8절의 묶음. 항목과 동작은 settings.spec.ts가 본다.
  for (const name of ['위치', '여닫기', '단축키', '링크', '동작', '모양', '데이터']) {
    await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByLabel('머무는 시간')).toHaveValue('500');
  await expect(page.getByLabel('닫힘 지연')).toHaveValue('400');
  await checkText(page);
  await page.screenshot({ path: `${shots}/settings.png`, fullPage: true });
  expect(errors).toEqual([]);
});

test('왼쪽 가장자리: 탭과 서랍 틀을 좌우로 뒤집어 그린다', async ({ page }) => {
  const errors = await watchErrors(page);
  // 탭: 화면 왼쪽 끝에 쉬는 두께(12)만 남는다.
  await page.goto('/tab.html?edge=left');
  const tab = page.locator('.edge-tab').first();
  await expect(page.locator('html')).toHaveAttribute('data-edge', 'left');
  await expect.poll(async () => (await tab.boundingBox())!.x).toBe(12 - 46);
  await page.screenshot({ path: `${shots}/tab-left.png` });

  // 서랍: 몸체가 화면 왼쪽 끝에 붙고, 탭 열과 손잡이는 오른쪽(화면 안쪽)에 온다.
  await page.goto('/drawer-apps.html?edge=left');
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');
  await expect(page.locator('.drawer')).toHaveAttribute('data-edge', 'left');
  await expect.poll(() => page.locator('.drawer').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  const body = (await page.locator('.drawer-body').boundingBox())!;
  expect([body.x, body.width]).toEqual([0, 704]);
  const nav = page.getByRole('navigation', { name: '서랍' });
  const active = (await nav.getByRole('button', { name: '앱 서랍' }).boundingBox())!;
  const other = (await nav.getByRole('button', { name: '링크 서랍' }).boundingBox())!;
  expect([active.x, active.width]).toEqual([704, 56]);
  expect([other.x, other.width]).toEqual([704, 46]);
  const handle = (await page.locator('.drawer-handle').boundingBox())!;
  expect(handle.x).toBe(704 + 12 - 16);
  await page.screenshot({ path: `${shots}/drawer-apps-left.png` });

  await page.goto('/drawer-links.html?edge=left');
  await expect(page.locator('.drawer')).toHaveAttribute('data-edge', 'left');
  await expect.poll(() => page.locator('.drawer').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  await page.screenshot({ path: `${shots}/drawer-links-left.png` });
  expect(errors).toEqual([]);
});
