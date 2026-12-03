import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';

// 에셋 적용 (docs/05-assets.md, docs/06-implementation-plan.md 7단계).
// 에셋이 없으면 CSS 표현으로, 하나 넣으면 그것만, 다 넣어도 9분할·3분할과 색 입히기가 깨지지 않는지 본다.
// 임시 이미지는 `node tools/make-temp-assets.mjs`가 tests/fixtures/assets/에 만든 것이고,
// 주소의 `?assets=`로 있는 것처럼 친다 (src/lib/assets.ts의 `fixtureFiles`).
// 스크린샷은 test-results/screens/assets-*.png에 남긴다.

const shots = 'test-results/screens';

/** 진짜 에셋 폴더에 파일이 들어 있는가. 들어 있으면 "에셋이 없을 때"는 볼 수 없다 */
const realAssets = ['common', 'walnut'].some((group) => {
  const dir = `assets/processed/${group}`;
  return existsSync(dir) && readdirSync(dir).some((name) => /\.(webp|png|ogg)$/.test(name));
});

async function watchErrors(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('response', (r) => r.status() >= 400 && errors.push(`${r.status()} ${r.url()}`));
  return errors;
}

async function opened(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');
  await expect.poll(() => page.locator('.drawer').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  await page.evaluate(() => document.fonts.ready);
}

/** 뒤 카드 그림(card-back, guide-back)만 뺀 나머지 그림 전부. 그 둘이 있으면 카드와 탭을 그리는 방식이 달라진다 */
const withoutBacks = (JSON.parse(readFileSync('assets/manifest.json', 'utf8')) as { assets: { id: string; kind: string }[] }).assets
  .filter((asset) => asset.kind !== 'sound' && asset.kind !== 'icon' && !['card-back', 'guide-back'].includes(asset.id))
  .map((asset) => asset.id)
  .join(',');

const hasClasses = (page: Page) => page.evaluate(() => [...document.documentElement.classList].filter((name) => name.startsWith('has-')).sort());

/** 요소(또는 그 가상 요소)의 계산된 스타일 값 */
const styleOf = (target: Locator, property: string, pseudo?: string) =>
  target.first().evaluate((el, [name, part]) => getComputedStyle(el, part || undefined).getPropertyValue(name), [property, pseudo ?? '']);

/** 화면의 한 점의 색 [r, g, b]. 스크린샷을 찍어 페이지의 캔버스로 읽는다 */
async function pixel(page: Page, x: number, y: number): Promise<number[]> {
  const png = await page.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 } });
  return page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  }, png.toString('base64'));
}

const near = (a: number[], b: number[], tolerance: number) => a.every((value, i) => Math.abs(value - b[i]) <= tolerance);

test('에셋이 없으면 CSS 표현으로 그린다', async ({ page }) => {
  test.skip(realAssets, 'assets/processed/에 진짜 에셋이 들어 있어요');
  const errors = await watchErrors(page);
  await opened(page, '/drawer-links.html');
  expect(await hasClasses(page)).toEqual([]);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'walnut');
  // 나무와 종이는 그림 없이 색과 그라디언트다.
  expect(await styleOf(page.locator('.drawer-inside'), 'background-image')).not.toContain('url(');
  expect(await styleOf(page.locator('.drawer-body'), 'background-image')).not.toContain('url(');
  expect(await styleOf(page.locator('.card-tab-paper'), 'background-color')).toBe('rgb(246, 240, 228)');
  expect(await styleOf(page.locator('.card-tab-paper'), 'content', '::before')).toBe('none');
  expect(await styleOf(page.locator('.guide-tab'), 'background-color')).toBe('rgb(239, 230, 212)');
  // 꺼낸 카드의 꽃 클립은 코드로 그린 꽃이다.
  await page.locator('.card-tab').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '카드 꺼내기' }).click();
  const clip = page.locator('.card-face .face-clip');
  await expect(clip.locator('svg')).toBeVisible();
  expect(await styleOf(clip, 'background-image')).toBe('none');
  const faceBox = (await page.locator('.card-face').boundingBox())!;
  await page.screenshot({ path: `${shots}/assets-none-face.png`, clip: { x: faceBox.x - 20, y: faceBox.y - 40, width: faceBox.width + 40, height: faceBox.height + 60 } });

  await opened(page, '/drawer-apps.html');
  expect(await hasClasses(page)).toEqual([]);
  expect(await styleOf(page.locator('.app-icon'), 'background-image')).toBe('none');
  expect(errors).toEqual([]);
});

test('에셋을 하나 넣으면 그것만 바뀌고 나머지는 그대로다', async ({ page }) => {
  test.skip(realAssets, 'assets/processed/에 진짜 에셋이 들어 있어요');
  const errors = await watchErrors(page);
  await opened(page, '/drawer-links.html');
  const tab = page.locator('.card-tab').first();
  const before = { card: await tab.boundingBox(), guide: await page.locator('.guide-tab').first().boundingBox() };

  await opened(page, '/drawer-links.html?assets=card-tab');
  expect(await hasClasses(page)).toEqual(['has-card-tab']);
  // 카드 탭은 그림으로 바뀐다.
  expect(await styleOf(page.locator('.card-tab-paper'), 'border-image-source', '::before')).toContain('/common/card-tab.webp');
  expect(await styleOf(page.locator('.card-tab-paper'), 'background-color')).toBe('rgba(0, 0, 0, 0)');
  // 나머지는 CSS 표현 그대로다: 가이드 카드 탭, 서랍 바닥과 벽, 카드 몸통.
  expect(await styleOf(page.locator('.guide-tab'), 'background-color')).toBe('rgb(239, 230, 212)');
  expect(await styleOf(page.locator('.guide-tab'), 'content', '::before')).toBe('none');
  expect(await styleOf(page.locator('.drawer-inside'), 'background-image')).not.toContain('url(');
  expect(await styleOf(page.locator('.card-tray'), 'background-image')).not.toContain('url(');
  expect(await styleOf(page.locator('.card-edge'), 'background-image')).toBe('none');
  // 자리와 크기는 달라지지 않는다.
  expect(await tab.boundingBox()).toEqual(before.card);
  expect(await page.locator('.guide-tab').first().boundingBox()).toEqual(before.guide);
  await page.screenshot({ path: `${shots}/assets-one-card-tab.png` });

  // 나무 타일 하나만: 서랍 바닥만 바뀐다.
  await opened(page, '/drawer-apps.html?assets=wood-floor');
  expect(await hasClasses(page)).toEqual(['has-wood-floor']);
  expect(await styleOf(page.locator('.drawer-inside'), 'background-image')).toContain('/walnut/wood-floor.webp');
  expect(await styleOf(page.locator('.drawer-inside'), 'background-size')).toBe('512px 512px');
  expect(await styleOf(page.locator('.drawer-body'), 'background-image')).not.toContain('url(');
  expect(await styleOf(page.locator('.app-icon'), 'background-image')).toBe('none');
  await page.screenshot({ path: `${shots}/assets-one-wood-floor.png` });
  expect(errors).toEqual([]);
});

test('링크 서랍: 임시 이미지를 다 넣어도 3분할과 색 입히기가 깨지지 않는다', async ({ page }) => {
  const errors = await watchErrors(page);
  await opened(page, '/drawer-links.html');
  // 고정한 카드는 압정 그림이 클립으로 바뀌며 폭이 조금 달라지므로, 고정하지 않은 카드로 견준다.
  const loose = '.card-tab:not(:has(.card-pin))';
  const plain = {
    card: await page.locator(loose).first().boundingBox(),
    guide: await page.locator('.guide-tab').first().boundingBox(),
    rows: await page.locator('.card-row').count(),
  };

  // 뒤 카드 그림은 뺀다 (그것이 있으면 탭을 3분할 그림으로 그리지 않는다. 아래 "카드 한 장을 한 요소로" 테스트).
  await opened(page, `/drawer-links.html?assets=${withoutBacks}`);
  expect(await hasClasses(page)).toEqual(expect.arrayContaining(['has-card-tab', 'has-guide-tab', 'has-paper-tile', 'has-wood-wall', 'has-drawer-frame', 'has-card-stack']));
  expect(await hasClasses(page)).not.toContain('has-card-back');

  // 가로 3분할: 양 끝(파일에서 28, 화면에서 14)은 그대로 두고 가운데만 늘린다. 위아래는 자르지 않는다.
  const paper = page.locator('.card-tab-paper');
  expect(await styleOf(paper, 'border-image-slice', '::before')).toBe('0 28 fill');
  expect(await styleOf(paper, 'border-image-width', '::before')).toBe('0 14px');
  expect(await styleOf(paper, 'border-image-repeat', '::before')).toBe('stretch');
  const guide = page.locator('.guide-tab');
  expect(await styleOf(guide, 'border-image-slice', '::before')).toBe('0 32 fill');
  expect(await styleOf(guide, 'border-image-width', '::before')).toBe('0 16px');

  // 색 입히기: 그림 위에 곱하고, 그림의 모양대로 잘라낸다.
  expect(await styleOf(guide, 'mix-blend-mode', '::after')).toBe('multiply');
  expect(await styleOf(guide, '-webkit-mask-box-image-source', '::after')).toContain('/common/guide-tab.webp');
  expect(await styleOf(paper, '-webkit-mask-box-image-source', '::after')).toContain('/common/card-tab.webp');

  // 자리와 크기는 에셋이 없을 때와 같다.
  expect(await page.locator(loose).first().boundingBox()).toEqual(plain.card);
  expect(await page.locator('.guide-tab').first().boundingBox()).toEqual(plain.guide);
  await expect(page.locator('.card-row')).toHaveCount(plain.rows);

  // 눈으로 보는 대신 점을 찍어 본다. 가이드 카드 탭의 가운데 아래쪽은 종이(#ece9e2)에 카테고리 색을 곱한 색이고,
  // 탭 상자의 왼쪽 위 귀퉁이는 그림의 둥근 모서리 밖이라 색이 묻지 않는다 (뒤의 나무가 보인다).
  const first = guide.first();
  const color = await first.evaluate((el) => getComputedStyle(el).getPropertyValue('--category-color').trim());
  const rgb = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  const tinted = [236, 233, 226].map((p, i) => Math.round((p * rgb[i]) / 255));
  const box = (await first.boundingBox())!;
  const inside = await pixel(page, box.x + box.width - 30, box.y + box.height - 4);
  expect(near(inside, tinted, 14), `탭 안 ${inside} ≒ ${tinted}`).toBe(true);
  const corner = await pixel(page, box.x + 1, box.y + 1);
  expect(near(corner, tinted, 30), `둥근 모서리 밖 ${corner}`).toBe(false);
  // 글자색은 색을 입힌 뒤의 밝기로 고른 것이라 대비가 남는다 (밝은 글자).
  expect(await styleOf(guide, 'color')).toBe('rgb(246, 240, 228)');

  // 색 표시 방식 "탭 전체"에서도 카드 탭이 그림의 모양대로 칠해진다.
  await page.evaluate(() =>
    (window as unknown as { __seolhapMock: { invoke(c: string, a: unknown): Promise<unknown> } }).__seolhapMock.invoke('settings_set', { patch: { links: { colorMark: 'tab' } } }),
  );
  await expect(page.locator('.card-tray')).toHaveAttribute('data-mark', 'tab');
  const cardBox = (await paper.first().boundingBox())!;
  const cardCorner = await pixel(page, cardBox.x + 1, cardBox.y + 1);
  const cardInside = await pixel(page, cardBox.x + cardBox.width - 20, cardBox.y + cardBox.height - 4);
  expect(near(cardCorner, cardInside, 30), `모서리 밖 ${cardCorner}, 탭 안 ${cardInside}`).toBe(false);
  await page.screenshot({ path: `${shots}/assets-links-mark-tab.png` });
  await page.evaluate(() =>
    (window as unknown as { __seolhapMock: { invoke(c: string, a: unknown): Promise<unknown> } }).__seolhapMock.invoke('settings_set', { patch: { links: { colorMark: 'stripe' } } }),
  );
  await expect(page.locator('.card-tray')).toHaveAttribute('data-mark', 'stripe');
  await page.screenshot({ path: `${shots}/assets-links.png` });

  // 카드 앞면: 낱장 그림을 제 크기(340×204)로 깔고, 코드로 그리던 구멍은 뺀다.
  await page.locator('.card-tab').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '카드 꺼내기' }).click();
  const face = page.locator('.card-face');
  await expect(face).toBeVisible();
  expect(await styleOf(face, 'background-image')).toContain('/common/card-face.webp');
  expect(await face.evaluate((el) => [(el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight])).toEqual([340, 204]);
  await expect(face.locator('.face-hole')).toBeHidden();
  // 꽃 클립도 그림으로 바뀌고(코드로 그린 꽃은 숨는다) 크기는 그대로다.
  const clip = face.locator('.face-clip');
  expect(await styleOf(clip, 'background-image')).toContain('/common/flower-clip.webp');
  await expect(clip.locator('svg')).toBeHidden();
  expect(await clip.evaluate((el) => [(el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight])).toEqual([40, 72]);
  await page.screenshot({ path: `${shots}/assets-links-face.png` });

  // 고칠 때는 카드가 길어지므로 낱장 대신 종이 타일을 깔고 구멍을 코드로 그린다.
  await page.getByRole('button', { name: '고치기' }).click();
  const editing = page.locator('.card-face.is-editing');
  await expect(editing).toBeVisible();
  expect(await styleOf(editing, 'background-image')).toContain('/common/paper-tile.webp');
  expect(await styleOf(editing, 'background-image')).not.toContain('card-face.webp');
  await expect(editing.locator('.face-hole')).toBeVisible();
  await page.screenshot({ path: `${shots}/assets-links-edit.png` });
  expect(errors).toEqual([]);
});

test('링크 서랍: 뒤 카드 그림이 있으면 카드 한 장을 한 요소로 그리고 탭을 카드에 잇는다', async ({ page }) => {
  const errors = await watchErrors(page);
  await opened(page, '/drawer-links.html');
  const plain = {
    card: await page.locator('.card-tab').first().boundingBox(),
    guide: await page.locator('.guide-tab').first().boundingBox(),
  };

  await opened(page, '/drawer-links.html?assets=all');
  expect(await hasClasses(page)).toEqual(expect.arrayContaining(['has-card-back', 'has-guide-back', 'has-card-tab', 'has-guide-tab']));
  const rows = page.locator('.card-list > li');
  const before = (row: Locator, property: string) => styleOf(row, property, '::before');

  // 맨 위 가이드 카드 앞에는 카드가 없다.
  expect(await before(rows.nth(0), 'content')).toBe('none');
  // 가이드 카드의 면(판지)은 다음 줄이 통째로 그린다: 띠 12 + 틈 2 위에서 시작해 이 줄의 띠 위까지.
  expect(await before(rows.nth(1), 'background-image')).toContain('/common/guide-back.webp');
  expect(await before(rows.nth(1), 'top')).toBe('-14px');
  expect(await before(rows.nth(1), 'height')).toBe('40px');
  expect(await before(rows.nth(1), 'z-index')).toBe('-1');
  // 카드의 면도 마찬가지 (띠 10 + 틈 2).
  expect(await before(rows.nth(2), 'background-image')).toContain('/common/card-back.webp');
  expect(await before(rows.nth(2), 'top')).toBe('-12px');
  expect(await before(rows.nth(2), 'height')).toBe('38px');
  // 다음 줄이 면을 그리는 동안 가이드 카드의 띠는 숨는다 (조각을 이으면 화면 배율이 소수일 때 선이 보인다).
  // 카드의 띠는 같은 그림의 윗부분으로 제 면 위에 겹쳐 두고 아래 끝을 흐린다 (올라오고 내려갈 때 켜고 끄지 않는다).
  await expect(page.locator('.guide-edge').first()).toHaveCSS('opacity', '0');
  const edge = page.locator('.card-edge').first();
  await expect(edge).toHaveCSS('opacity', '1');
  expect(await styleOf(edge, 'background-image')).toContain('/common/card-back.webp');
  expect(await styleOf(edge, 'mask-image')).toContain('linear-gradient');
  expect(await styleOf(edge, 'box-shadow')).toBe('none');

  // 탭은 같은 그림으로 칠하고(3분할 탭 그림을 쓰지 않는다) 탭 아래로 5px 더 내려 끝 4px을 흐린다.
  const paper = page.locator('.card-tab-paper').first();
  expect(await styleOf(paper, 'background-image', '::before')).toContain('/common/card-back.webp');
  expect(await styleOf(paper, 'border-image-source', '::before')).toBe('none');
  expect(await styleOf(paper, 'bottom', '::before')).toBe('-5px');
  expect(await styleOf(paper, 'mask-image', '::before')).toContain('linear-gradient');
  const guide = page.locator('.guide-row .guide-tab').first();
  expect(await styleOf(guide, 'background-image', '::before')).toContain('/common/guide-back.webp');
  expect(await styleOf(guide, 'border-image-source', '::before')).toBe('none');
  expect(await styleOf(guide, 'mix-blend-mode', '::after')).toBe('multiply');
  expect(await styleOf(guide, 'bottom', '::after')).toBe('-5px');

  // 누르는 자리와 크기는 그대로다.
  expect(await page.locator('.card-tab').first().boundingBox()).toEqual(plain.card);
  expect(await guide.boundingBox()).toEqual(plain.guide);

  // 가이드 탭의 가운데는 밝힌 판지(#c5c2bc × 1.2 = #ece9e2)에 카테고리 색을 곱한 색이다.
  const color = await guide.evaluate((el) => getComputedStyle(el).getPropertyValue('--category-color').trim());
  const rgb = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  const tinted = [236, 233, 226].map((p, i) => Math.round((p * rgb[i]) / 255));
  const box = (await guide.boundingBox())!;
  const inside = await pixel(page, box.x + box.width - 30, box.y + 6);
  expect(near(inside, tinted, 16), `탭 안 ${inside} ≒ ${tinted}`).toBe(true);

  // 꺼낸 카드의 테두리는 아랫변을 긋지 않는다 (탭과 카드 사이에 선이 생긴다).
  await page.locator('.card-tab').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '카드 꺼내기' }).click();
  const ring = await styleOf(page.locator('.card-row.is-out .card-tab-paper'), 'box-shadow');
  expect(ring.match(/rgb\(61, 107, 140\)/g)).toHaveLength(5);
  expect(ring).not.toContain('0px 0px 0px 2px');
  await page.keyboard.press('Escape');
  await page.mouse.move(5, 5);
  await page.screenshot({ path: `${shots}/assets-links-back.png` });
  expect(errors).toEqual([]);
});

test('앱 서랍: 임시 이미지를 다 넣어도 9분할이 깨지지 않는다', async ({ page }) => {
  const errors = await watchErrors(page);
  await opened(page, '/drawer-apps.html');
  const plain = {
    body: await page.locator('.drawer-body').boundingBox(),
    inside: await page.locator('.drawer-inside').boundingBox(),
    handle: await page.locator('.drawer-handle').boundingBox(),
    tile: await page.locator('.app-icon').first().boundingBox(),
  };

  await opened(page, '/drawer-apps.html?assets=all');
  // 서랍 틀 (9분할): 네 변을 파일에서 70씩 자르고 (진짜 그림의 벽 두께), 벽 두께(위아래 22, 앞판 44)에 맞춰 얹는다.
  // 가장자리 쪽 벽은 그리지 않고, 가운데는 채우지 않아 바닥이 보인다.
  const body = page.locator('.drawer-body');
  expect(await styleOf(body, 'border-image-source', '::before')).toContain('/walnut/drawer-frame.webp');
  expect(await styleOf(body, 'border-image-slice', '::before')).toBe('70');
  expect(await styleOf(body, 'border-image-width', '::before')).toBe('22px 0 22px 44px');
  expect(await styleOf(body, 'background-image')).toBe('none');
  expect(await styleOf(page.locator('.drawer-inside'), 'background-image')).toContain('/walnut/wood-floor.webp');

  // 라벨꽂이 (9분할, 가운데 뚫림): 이름표의 테두리에 얹는다.
  const label = page.locator('.compartment-label');
  expect(await styleOf(label, 'border-image-source')).toContain('/common/label-holder.webp');
  expect(await styleOf(label, 'border-image-slice')).toBe('20');
  expect(await label.first().evaluate((el) => (el as HTMLElement).offsetHeight)).toBe(32);

  // 낱장들: 손잡이, 아이콘 받침
  expect(await styleOf(page.locator('.drawer-handle'), 'background-image')).toContain('/common/brass-handle.webp');
  expect(await styleOf(page.locator('.app-icon'), 'background-image')).toContain('/common/icon-plate.webp');

  // 틀과 손잡이, 아이콘의 크기는 에셋이 없을 때와 같다 (이름표가 커져 서랍 높이는 조금 늘 수 있다).
  const now = { body: (await body.boundingBox())!, inside: (await page.locator('.drawer-inside').boundingBox())! };
  expect([now.body.x, now.body.y, now.body.width]).toEqual([plain.body!.x, plain.body!.y, plain.body!.width]);
  expect([now.inside.x - now.body.x, now.inside.y - now.body.y]).toEqual([44, 22]);
  expect((await page.locator('.drawer-handle').boundingBox())!.width).toBe(plain.handle!.width);
  const tile = (await page.locator('.app-icon').first().boundingBox())!;
  expect([tile.width, tile.height]).toEqual([plain.tile!.width, plain.tile!.height]);

  // 앞판(왼쪽 벽) 한가운데는 틀 그림의 나무이고, 바닥 한가운데는 바닥 타일이다. 틀의 가운데가 바닥을 덮지 않는다.
  const front = await pixel(page, now.body.x + 22, now.body.y + now.body.height / 2);
  expect(front[0] < 140, `앞판 ${front}`).toBe(true);
  const floor = await pixel(page, now.inside.x + now.inside.width - 6, now.inside.y + now.inside.height - 6);
  expect(floor[0] > 120, `바닥 ${floor}`).toBe(true);
  await page.screenshot({ path: `${shots}/assets-apps.png` });

  // 왼쪽 가장자리: 틀 그림을 좌우로 뒤집는다.
  await opened(page, '/drawer-apps.html?assets=all&edge=left');
  expect(await styleOf(page.locator('.drawer-body'), 'transform', '::before')).toBe('matrix(-1, 0, 0, 1, 0, 0)');
  await page.screenshot({ path: `${shots}/assets-apps-left.png` });
  expect(errors).toEqual([]);
});

test('탭 창: 탭 그림을 세로 3분할로 얹는다', async ({ page }) => {
  const errors = await watchErrors(page);
  await page.goto('/tab.html?assets=all');
  const tab = page.locator('.edge-tab').first();
  await expect(page.locator('html')).toHaveClass(/has-edge-tab/);
  // 위아래 끝(파일에서 24, 화면에서 12)은 그대로 두고 가운데만 늘린다.
  expect(await styleOf(tab, 'border-image-slice', '::before')).toBe('24 0 fill');
  expect(await styleOf(tab, 'border-image-width', '::before')).toBe('12px 0');
  expect(await styleOf(tab, 'background-image')).toBe('none');
  // 크기와 쉬는 두께는 그대로다.
  const box = (await tab.boundingBox())!;
  expect([1440 - box.x, box.width, box.height]).toEqual([12, 46, 112]);

  // 좌표로 올린다 (hover()는 화면 밖에 걸친 탭을 보이게 하려고 페이지를 옆으로 민다).
  await page.mouse.move(1435, 150);
  await expect(tab).toHaveClass(/is-out/);
  await expect.poll(() => page.locator('.tab-label').first().evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  await expect.poll(() => page.locator('.tab-hint').evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  await page.screenshot({ path: `${shots}/assets-tab.png`, clip: { x: 1040, y: 60, width: 400, height: 320 } });
  expect(errors).toEqual([]);
});

test('진짜 창의 모습: 서랍 그림자가 창 끝에서 잘리지 않는다', async ({ page }) => {
  // 진짜 서랍 창은 서랍과 크기가 같다 (760×820). 브라우저 모드 표시를 떼면 창 안에서와 같은 규칙으로 그려진다.
  await page.setViewportSize({ width: 760, height: 820 });
  await opened(page, '/drawer-links.html');
  await page.evaluate(() => document.documentElement.classList.remove('browser-mode'));
  const body = page.locator('.drawer-body');
  expect(await body.boundingBox()).toEqual({ x: 56, y: 0, width: 704, height: 820 });
  // 몸체에는 윗면의 밝은 선만 남고, 바닥에 떨구는 그림자는 ::after가 앞판 쪽으로만 그린다.
  expect(await styleOf(body, 'box-shadow')).toBe('rgba(255, 255, 255, 0.18) 0px 1px 0px 0px inset');
  const cast = await body.evaluate((el) => {
    const style = getComputedStyle(el, '::after');
    const [, x, , blur] = style.boxShadow.match(/(-?\d+)px (-?\d+)px (\d+)px/)!.map(Number);
    return { left: -x + blur, top: parseFloat(style.top) - blur, bottom: parseFloat(style.bottom) - blur };
  });
  // 왼쪽으로는 탭 열(56) 안에서, 위아래로는 창 안에서 끝난다.
  expect(cast.left).toBeLessThanOrEqual(56);
  expect(cast.top).toBeGreaterThanOrEqual(0);
  expect(cast.bottom).toBeGreaterThanOrEqual(0);
  await page.screenshot({ path: `${shots}/window-shadow.png` });
});
