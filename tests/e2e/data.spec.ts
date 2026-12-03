import { expect, test, type Page } from '@playwright/test';

// 2단계의 데이터 층을 브라우저 모드에서 확인한다 (docs/06-implementation-plan.md 2단계).
// 브라우저 모드에서는 mock이 Rust와 같은 명령 이름으로 답한다. 파일에 저장되는 것과
// 진짜 깨진 파일은 Rust 테스트(src-tauri/src/library.rs)와 `npm run tauri dev`로 본다.

const shots = 'test-results/screens';

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return errors;
}

function invoke<T>(page: Page, command: string, args?: Record<string, unknown>): Promise<T> {
  return page.evaluate(
    ([name, input]) =>
      (window as unknown as { __seolhapMock: { invoke(c: string, a?: unknown): Promise<unknown> } }).__seolhapMock.invoke(name as string, input),
    [command, args] as const,
  ) as Promise<T>;
}

/** 글자가 든 모든 요소가 15px 이상이고 Pretendard인지 본다. */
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
}

async function settled(page: Page): Promise<void> {
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');
  await expect.poll(() => page.locator('.drawer').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
}

test('명령으로 카드를 추가하면 열려 있는 서랍이 바로 따라온다', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/drawer-links.html');
  await expect(page.locator('.guide-row')).toHaveCount(3);
  await expect(page.getByTestId('count')).toHaveText('카드 30장');
  await expect(page.getByTestId('library-notice')).toHaveCount(0);

  const library = await invoke<{ links: { categories: { id: string }[] } }>(page, 'library_get');
  const card = await invoke<{ title: string }>(page, 'link_add', { url: 'https://example.com/hello', categoryId: library.links.categories[0].id });
  expect(card.title).toBe('example.com');
  await expect(page.getByTestId('count')).toHaveText('카드 31장');
  await expect(page.locator('.card-title', { hasText: 'example.com' })).toBeVisible();

  // 같은 주소는 다시 들어가지 않는다.
  const again = await page.evaluate(
    (categoryId) =>
      (window as unknown as { __seolhapMock: { invoke(c: string, a?: unknown): Promise<unknown> } }).__seolhapMock
        .invoke('link_add', { url: 'https://EXAMPLE.com/hello/', categoryId })
        .then(
          () => 'ok',
          (error: { code: string }) => error.code,
        ),
    library.links.categories[0].id,
  );
  expect(again).toBe('duplicate');
  await expect(page.getByTestId('count')).toHaveText('카드 31장');
  expect(errors).toEqual([]);
});

test('데이터 파일을 읽지 못하면 백업에서 읽을지 묻는다', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/drawer-apps.html?library=broken');
  await settled(page);

  const notice = page.getByTestId('library-notice');
  await expect(notice).toBeVisible();
  await expect(notice.getByRole('heading', { name: '데이터 파일을 읽지 못했어요' })).toBeVisible();
  await expect(notice).toContainText('library.broken-2026-11-30T10-00-00.json');
  await expect(notice).toContainText('11월 29일 오전 9:00에 만든 것이고, 앱 12개와 링크 30개가 들어 있어요. 이 백업을 읽을까요?');
  // 정하기 전에는 서랍 내용을 보이지 않는다 (빈 데이터를 진짜처럼 보이지 않는다).
  await expect(page.locator('.compartment')).toHaveCount(0);
  await expect(page.getByTestId('count')).toHaveText('');

  const restore = notice.getByRole('button', { name: '백업에서 읽기' });
  const empty = notice.getByRole('button', { name: '빈 서랍으로 시작하기' });
  await expect(restore).toBeVisible();
  await expect(empty).toBeVisible();
  // 쪽지는 서랍 바닥 안에 들어가 있다.
  const box = (await notice.boundingBox())!;
  const inside = (await page.locator('.drawer-inside').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(inside.x);
  expect(box.x + box.width).toBeLessThanOrEqual(inside.x + inside.width);
  expect(box.y + box.height).toBeLessThanOrEqual(inside.y + inside.height);

  await checkText(page);
  await page.screenshot({ path: `${shots}/library-broken.png` });

  await restore.click();
  await expect(notice).toHaveCount(0);
  await expect(page.locator('.compartment')).toHaveCount(4);
  await expect(page.getByTestId('count')).toHaveText('실행파일 12개');
  expect(errors).toEqual([]);
});

test('백업이 없으면 빈 서랍으로 시작하는 단추만 보인다', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/drawer-links.html?library=broken-nobackup');
  await settled(page);

  const notice = page.getByTestId('library-notice');
  await expect(notice).toContainText('읽을 수 있는 백업이 없어요. 빈 서랍으로 시작할까요?');
  await expect(notice.getByRole('button')).toHaveCount(1);
  await checkText(page);
  await page.screenshot({ path: `${shots}/library-broken-nobackup.png` });

  await notice.getByRole('button', { name: '빈 서랍으로 시작하기' }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.locator('.guide-row')).toHaveCount(1);
  await expect(page.getByTestId('count')).toHaveText('카드 0장');
  expect(errors).toEqual([]);
});

test('더 새 버전의 데이터는 볼 수만 있다고 알린다', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/drawer-apps.html?library=newer');
  await settled(page);

  await expect(page.getByTestId('library-notice')).toHaveText('더 새 버전의 설합에서 만든 데이터예요. 볼 수만 있고, 바꾼 내용은 저장되지 않아요.');
  await expect(page.locator('.compartment')).toHaveCount(4);
  await expect(page.getByTestId('count')).toHaveText('실행파일 12개');
  await checkText(page);
  await page.screenshot({ path: `${shots}/library-newer.png` });
  expect(errors).toEqual([]);
});
