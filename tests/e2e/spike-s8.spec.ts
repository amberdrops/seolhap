import { expect, test, type Page } from '@playwright/test';

// 스파이크 S8: 종이 탭 이미지 위에 색을 곱하기로 입히고 탭 모양대로 잘라낼 수 있는가.
// Edge는 WebView2와 같은 엔진이다. 화면에 그려진 픽셀을 직접 읽어 확인한다.

type Rgb = [number, number, number];

const FLOOR: Rgb = [0xca, 0xa0, 0x77]; // --wood-floor
const PAPER: Rgb = [0xf4, 0xef, 0xe2]; // 임시 탭 이미지의 종이색
const BLUE: Rgb = [0x3d, 0x6b, 0x8c];

const multiply = (a: Rgb, b: Rgb): Rgb => a.map((v, i) => Math.round((v * b[i]) / 255)) as Rgb;
const distance = (a: Rgb, b: Rgb): number => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

/** 요소 안의 (dx, dy) 자리에 실제로 그려진 색. dx가 음수면 오른쪽 끝에서 센다. */
async function pixel(page: Page, testId: string, dx: number, dy: number): Promise<Rgb> {
  const box = (await page.getByTestId(testId).boundingBox())!;
  const x = Math.round(dx < 0 ? box.x + box.width + dx : box.x + dx);
  const y = Math.round(box.y + dy);
  const shot = await page.screenshot({ clip: { x, y, width: 1, height: 1 } });
  return page.evaluate(async (base64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${base64}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const g = canvas.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2]] as [number, number, number];
  }, shot.toString('base64'));
}

test('S8: 곱하기로 색을 입히고 탭 이미지 모양대로 잘라낸다', async ({ page }) => {
  await page.goto('/spikes/s8-tint.html');
  await expect(page.locator('body[data-ready="true"]')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  // 속성을 엔진이 알아듣는가
  const support = await page.evaluate(() => {
    const after = getComputedStyle(document.querySelector('[data-testid="full"]')!, '::after');
    return {
      blend: after.mixBlendMode,
      mask: after.getPropertyValue('-webkit-mask-box-image-source').slice(0, 8),
      slice: after.getPropertyValue('-webkit-mask-box-image-slice'),
    };
  });
  expect(support.blend).toBe('multiply');
  expect(support.mask).toBe('url("dat');
  expect(support.slice).toContain('28');

  const tinted = multiply(PAPER, BLUE);
  const report: Record<string, Rgb> = {};

  // 1. 색 없는 탭: 가운데는 종이색, 왼쪽 위 모서리 밖은 바닥색 (이미지의 투명한 부분)
  report.plainCenter = await pixel(page, 'plain', 104, 4);
  report.plainCorner = await pixel(page, 'plain', 1, 1);
  expect(distance(report.plainCenter, PAPER)).toBeLessThanOrEqual(16);
  expect(distance(report.plainCorner, FLOOR)).toBeLessThanOrEqual(2);

  // 2. 탭 전체: 가운데는 종이 × 색, 모서리 밖은 물들지 않고 바닥색 그대로 (잘라내기가 됨)
  report.fullCenter = await pixel(page, 'full', 100, 26);
  report.fullCornerLeft = await pixel(page, 'full', 1, 1);
  report.fullCornerRight = await pixel(page, 'full', -2, 1);
  expect(distance(report.fullCenter, tinted)).toBeLessThanOrEqual(16);
  expect(distance(report.fullCornerLeft, FLOOR)).toBeLessThanOrEqual(2);
  expect(distance(report.fullCornerRight, FLOOR)).toBeLessThanOrEqual(2);

  // 3. 대조군: 자르지 않으면 모서리 밖에 색이 그대로 칠해진다 (위 결과가 우연이 아님).
  //    탭에 isolation: isolate가 있어 바닥과는 섞이지 않고 색 원래 값이 나온다.
  report.nomaskCorner = await pixel(page, 'nomask', 1, 1);
  expect(distance(report.nomaskCorner, BLUE)).toBeLessThanOrEqual(4);

  // 4. 늘인 탭: 가운데와 오른쪽 끝 모양이 그대로
  report.wideCenter = await pixel(page, 'wide', 190, 26);
  report.wideCornerRight = await pixel(page, 'wide', -2, 1);
  report.wideEdgeRight = await pixel(page, 'wide', -3, 26);
  expect(distance(report.wideCenter, tinted)).toBeLessThanOrEqual(16);
  expect(distance(report.wideCornerRight, FLOOR)).toBeLessThanOrEqual(2);
  expect(distance(report.wideEdgeRight, tinted)).toBeLessThanOrEqual(16);

  // 5. 띠 (대안): 왼쪽 6px만 물들고 그 오른쪽은 종이색. 왼쪽 위 모서리는 탭 모양대로 잘린다
  report.stripeIn = await pixel(page, 'stripe', 3, 26);
  report.stripeOut = await pixel(page, 'stripe', 9, 26);
  report.stripeCorner = await pixel(page, 'stripe', 1, 1);
  expect(distance(report.stripeIn, tinted)).toBeLessThanOrEqual(16);
  expect(distance(report.stripeOut, PAPER)).toBeLessThanOrEqual(16);
  expect(distance(report.stripeCorner, FLOOR)).toBeLessThanOrEqual(2);

  // 6. 띠 (05 문서 방식): 결과를 기록만 한다. 판단은 PROGRESS에 적는다.
  report.stripeDocIn = await pixel(page, 'stripe-doc', 3, 26);
  report.stripeDocTop = await pixel(page, 'stripe-doc', 5, 1);

  // 7. 점: 가운데는 물들고 점 밖은 종이색
  report.dotIn = await pixel(page, 'dot', 13, 15);
  report.dotOut = await pixel(page, 'dot', 13, 4);
  expect(distance(report.dotIn, tinted)).toBeLessThanOrEqual(16);
  expect(distance(report.dotOut, PAPER)).toBeLessThanOrEqual(16);

  console.log('S8 픽셀:', JSON.stringify(report));
  await page.locator('.floor').screenshot({ path: 'test-results/screens/spike-s8.png' });
});
