import { expect, test, type Locator, type Page } from '@playwright/test';

// 링크 서랍 (4단계). 브라우저 모드의 mock으로 화면과 동작을 본다.
// 진짜 브라우저 열기·즐겨찾기 파일 읽기·Ctrl+V 받기는 Rust 테스트와 tools/real-links.mjs가 본다.
// 스크린샷은 test-results/screens/에 남기고 reference/screenshots/links.png와 눈으로 비교한다.

const shots = 'test-results/screens';

interface MockCall {
  command: string;
  args: Record<string, unknown>;
}

interface Card {
  id: string;
  title: string;
  url: string;
  memo: string;
  badge: string;
  browser: string;
  pinned: boolean;
  openCount: number;
}
interface Category {
  id: string;
  name: string;
  color: string;
  collapsed: boolean;
  sort: string;
  cards: Card[];
}

async function open(page: Page, query = ''): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`/drawer-links.html${query}`);
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');
  await expect.poll(() => page.locator('.drawer').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('.guide-row').first()).toBeVisible();
  return errors;
}

const calls = (page: Page, command: string): Promise<MockCall[]> =>
  page.evaluate((name) => (window as unknown as { __seolhapMock: { calls: MockCall[] } }).__seolhapMock.calls.filter((c) => c.command === name), command);

const categories = (page: Page): Promise<Category[]> =>
  page.evaluate(async () => {
    const mock = (window as unknown as { __seolhapMock: { invoke(c: string): Promise<{ links: { categories: unknown[] } }> } }).__seolhapMock;
    return (await mock.invoke('library_get')).links.categories as never;
  });

/** 글자가 든 모든 요소가 15px 이상이고 Pretendard인지 본다. 어긋난 것의 목록을 돌려준다 */
const badText = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
      const typed = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
      if (!typed && ![...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())) continue;
      const style = getComputedStyle(el);
      if (parseFloat(style.fontSize) < 15 || !style.fontFamily.includes('Pretendard')) out.push(`${el.tagName}.${el.className} ${style.fontSize} ${style.fontFamily}`);
    }
    return out;
  });

const guide = (page: Page, name: string): Locator => page.locator('.guide-tab', { hasText: name });
const card = (page: Page, title: string): Locator => page.locator('.card-tab', { has: page.locator('.card-title', { hasText: new RegExp(`^${title}$`) }) });
const titles = (page: Page): Promise<string[]> => page.locator('.card-title').allTextContents();
const toastText = (page: Page): Locator => page.locator('.toast');

async function pick(page: Page, target: Locator, item: string): Promise<void> {
  await target.click({ button: 'right' });
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

/** 붙여넣기 흉내: 웹의 paste 이벤트 */
async function paste(page: Page, text: string): Promise<void> {
  await page.evaluate((value) => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

/** 브라우저 주소창에서 끌어다 놓는 흉내: 주소는 text/uri-list, 제목은 파일 이름 (S4) */
async function dropLink(page: Page, x: number, y: number, url: string, fileName?: string, fileBody = ''): Promise<void> {
  await page.evaluate(
    ({ x, y, url, fileName, fileBody }) => {
      const data = new DataTransfer();
      if (url) {
        data.setData('text/uri-list', url);
        data.setData('text/plain', url);
      }
      if (fileName) data.items.add(new File([fileBody], fileName));
      for (const type of ['dragenter', 'dragover', 'drop']) {
        window.dispatchEvent(new DragEvent(type, { dataTransfer: data, clientX: x, clientY: y, bubbles: true, cancelable: true }));
      }
    },
    { x, y, url, fileName, fileBody },
  );
}

async function drag(page: Page, from: Locator, to: { x: number; y: number }): Promise<void> {
  const box = (await from.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 4, box.y + box.height / 2 + 8, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

test('시안대로 가이드 카드 셋, 카드, 더미를 그린다', async ({ page }) => {
  const errors = await open(page);

  await expect(page.getByTestId('count')).toHaveText('카드 30장');
  await expect(page.locator('.guide-row')).toHaveCount(3);
  // 카테고리마다 5장까지만 보인다: 3 + 3 + 5. 나머지 19장은 더미다.
  await expect(page.locator('.card-row')).toHaveCount(11);
  await expect(page.locator('.card-stack')).toHaveCount(1);
  await expect(page.locator('.stack-label')).toContainText('그 외 19장');

  // 서랍 틀: 시안의 자리와 크기 (왼쪽 736, 위 40, 폭 704, 높이 820)
  expect(await page.locator('.drawer-body').boundingBox()).toEqual({ x: 736, y: 40, width: 704, height: 820 });

  // 행 높이: 가이드 카드 42, 카드 36, 줄 사이 2
  const guideBoxes = await page.locator('.guide-row').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
  const cardBoxes = await page.locator('.card-row').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
  expect(guideBoxes[0].height).toBe(42);
  expect(cardBoxes[0].height).toBe(36);
  expect(cardBoxes[0].y - (guideBoxes[0].y + 42)).toBe(2);
  expect(cardBoxes[1].y - cardBoxes[0].y).toBe(38);
  // 목록 안쪽의 왼쪽 끝은 823 (736 + 앞판 44 + 여백 24 + 칸막이 5 + 여백 14)
  expect(guideBoxes[0].x).toBe(823);

  // 탭의 가로 자리: 가이드 카드는 맨 왼쪽, 카드는 150·280·410을 차례로 돈다
  const tabX = await page.locator('.card-tab').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().x - 823));
  expect(tabX).toEqual([150, 280, 410, 150, 280, 410, 150, 280, 410, 150, 280]);
  expect((await guide(page, '업무 시스템').boundingBox())!.x).toBe(823);
  // 탭 폭은 96~220
  const widths = await page.locator('.card-tab').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
  for (const width of widths) {
    expect(width).toBeGreaterThanOrEqual(96);
    expect(width).toBeLessThanOrEqual(220);
  }

  // 순서: 고정한 카드가 맨 앞, 세 번째 카테고리는 최근에 연 순서
  expect((await titles(page)).slice(0, 9)).toEqual(['업무포털', 'K-에듀파인', '나이스', '연수원 누리집', '구글 설문', '강사 섭외 시트', 'Claude', '교행 위키', 'gaihub.net']);

  // 맨 끝의 더미가 남는 높이를 채워 목록이 한 화면에 꼭 맞는다
  const scroll = await page.getByTestId('card-scroll').evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
  expect(scroll.scroll).toBe(scroll.client);

  // 글자는 15px 이상, Pretendard
  expect(await badText(page)).toEqual([]);

  await page.screenshot({ path: `${shots}/links.png` });
  expect(errors).toEqual([]);
});

test('카테고리 색: 가이드 카드 탭 전체와 카드의 띠·배지에 입혀지고, 글자색은 대비로 고른다', async ({ page }) => {
  await open(page);

  const vars = (target: Locator) =>
    target.evaluate((el) => {
      const row = el.closest('li')!;
      const style = getComputedStyle(row);
      return { color: style.getPropertyValue('--category-color').trim(), ink: style.getPropertyValue('--tint-ink').trim() };
    });
  expect(await vars(guide(page, '업무 시스템'))).toEqual({ color: '#3d6b8c', ink: '#f6f0e4' });
  expect((await vars(card(page, '업무포털'))).color).toBe('#3d6b8c');

  // 곱하기로 얹는다 (종이 결이 비친다)
  const blend = await guide(page, '업무 시스템').evaluate((el) => {
    const after = getComputedStyle(el, '::after');
    return { mode: after.mixBlendMode, color: after.backgroundColor, isolation: getComputedStyle(el).isolation };
  });
  expect(blend).toEqual({ mode: 'multiply', color: 'rgb(61, 107, 140)', isolation: 'isolate' });
  // 띠는 탭 왼쪽 6px만 칠한다
  const stripe = await card(page, '업무포털')
    .locator('.card-tab-paper')
    .evaluate((el) => getComputedStyle(el, '::after').backgroundImage);
  expect(stripe).toContain('rgb(61, 107, 140) 0px, rgb(61, 107, 140) 6px');
  await expect(card(page, '업무포털').locator('.card-badge')).toHaveCSS('background-color', 'rgb(61, 107, 140)');

  // 색 바꾸기: 가이드 카드 메뉴 → 기본 색에서 고른다
  await pick(page, guide(page, '업무 시스템'), '색 바꾸기');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('‘업무 시스템’의 색 바꾸기');
  await expect(dialog.getByRole('group', { name: '기본 색' }).getByRole('button')).toHaveCount(8);
  await dialog.getByRole('button', { name: '올리브' }).click();
  expect(await badText(page)).toEqual([]);
  await page.screenshot({ path: `${shots}/links-color.png` });
  await dialog.getByRole('button', { name: '바꾸기' }).click();
  await expect(dialog).toHaveCount(0);

  // 가이드 카드와 그 안의 카드 띠·배지가 모두 바뀐다. 다른 카테고리는 그대로다.
  await expect.poll(() => vars(guide(page, '업무 시스템'))).toEqual({ color: '#5a7a3a', ink: '#f6f0e4' });
  for (const title of ['업무포털', 'K-에듀파인', '나이스']) {
    expect((await vars(card(page, title))).color).toBe('#5a7a3a');
    await expect(card(page, title).locator('.card-badge')).toHaveCSS('background-color', 'rgb(90, 122, 58)');
  }
  expect((await vars(card(page, '구글 설문'))).color).toBe('#a3563a');
  expect(await calls(page, 'category_update')).toHaveLength(1);

  // 직접 고르기: 밝은 색을 적으면 탭 위의 글자가 어두운 색이 된다
  await pick(page, guide(page, '연수 운영'), '색 바꾸기');
  await dialog.getByRole('textbox', { name: '직접 고르기' }).fill('#cfe8d8');
  await dialog.getByRole('button', { name: '바꾸기' }).click();
  await expect.poll(() => vars(guide(page, '연수 운영'))).toEqual({ color: '#cfe8d8', ink: '#2b1d12' });
  await page.screenshot({ path: `${shots}/links-color-changed.png` });

  // 엉뚱한 값은 받지 않는다
  await pick(page, guide(page, '연수 운영'), '색 바꾸기');
  await dialog.getByRole('textbox', { name: '직접 고르기' }).fill('초록');
  await expect(dialog.getByRole('button', { name: '바꾸기' })).toBeDisabled();
  await expect(dialog.getByRole('alert')).toContainText('#3d6b8c처럼');
});

test('색 표시 방식: 띠, 탭 전체, 점', async ({ page }) => {
  await open(page);
  const tray = page.locator('.card-tray');
  await expect(tray).toHaveAttribute('data-mark', 'stripe');
  const set = (colorMark: string) =>
    page.evaluate((value) => (window as unknown as { __seolhapMock: { invoke(c: string, a: unknown): Promise<unknown> } }).__seolhapMock.invoke('settings_set', { patch: { links: { colorMark: value } } }), colorMark);

  await set('tab');
  await expect(tray).toHaveAttribute('data-mark', 'tab');
  const paper = card(page, '업무포털').locator('.card-tab-paper');
  expect(await paper.evaluate((el) => getComputedStyle(el, '::after').backgroundColor)).toBe('rgb(61, 107, 140)');
  // 칠한 탭 위의 글자는 밝은 색
  await expect(paper).toHaveCSS('color', 'rgb(246, 240, 228)');
  await page.screenshot({ path: `${shots}/links-mark-tab.png` });

  await set('dot');
  await expect(tray).toHaveAttribute('data-mark', 'dot');
  expect(await paper.evaluate((el) => getComputedStyle(el, '::after').backgroundImage)).toContain('radial-gradient');
});

test('꺼낸 카드의 클립: 꽃 클립(기본)과 꽃 없는 클립', async ({ page }) => {
  await open(page);
  const takeOut = async () => {
    await card(page, '업무포털').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '카드 꺼내기' }).click();
  };
  await takeOut();
  const face = page.locator('.card-face');
  await expect(face.locator('.face-clip-flower')).toBeVisible();
  await expect(face.locator('.face-clip-plain')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.evaluate(() =>
    (window as unknown as { __seolhapMock: { invoke(c: string, a: unknown): Promise<unknown> } }).__seolhapMock.invoke('settings_set', { patch: { links: { faceClip: 'plain' } } }),
  );
  await takeOut();
  await expect(face.locator('.face-clip-plain')).toBeVisible();
  await expect(face.locator('.face-clip-flower')).toHaveCount(0);
});

test('붙여넣기: 주소가 있으면 카드가 생기고 앞면이 고치는 상태로 나온다', async ({ page }) => {
  const errors = await open(page);

  await paste(page, 'https://law.example.go.kr/main');
  const face = page.getByRole('dialog', { name: '카드 고치기' });
  await expect(face).toBeVisible();
  // 이름은 사이트 이름이고, 바로 고칠 수 있게 골라져 있다
  const name = face.getByLabel('이름');
  await expect(name).toHaveValue('law.example.go.kr');
  await expect(name).toBeFocused();
  await expect(page.getByTestId('count')).toHaveText('카드 31장');
  expect((await calls(page, 'link_add')).map((c) => c.args)).toEqual([{ url: 'https://law.example.go.kr/main', categoryId: expect.any(String) }]);

  await name.fill('국가법령정보센터');
  await face.getByLabel('메모').fill('조문 찾을 때');
  expect(await badText(page)).toEqual([]);
  await page.screenshot({ path: `${shots}/links-edit.png` });
  await face.getByRole('button', { name: '저장' }).click();
  await expect(face).toHaveCount(0);
  await expect(card(page, '국가법령정보센터')).toBeVisible();
  const made = (await categories(page))[0].cards.at(-1)!;
  expect(made).toMatchObject({ title: '국가법령정보센터', url: 'https://law.example.go.kr/main', memo: '조문 찾을 때', badge: '국' });

  // 진짜 창에서는 Rust가 Ctrl+V를 대신 듣고 클립보드의 글을 보내 준다
  await page.evaluate(() => (window as unknown as { __seolhapMock: { emit(e: string, p: unknown): void } }).__seolhapMock.emit('links://paste', { text: 'example.org/guide' }));
  await expect(face.getByLabel('이름')).toHaveValue('example.org');
  await expect(face.getByLabel('주소')).toHaveValue('https://example.org/guide');
  await face.getByRole('button', { name: '그만두기' }).click();
  await expect(page.getByTestId('count')).toHaveText('카드 32장');

  // 주소가 아니면 알려 주기만 한다
  await paste(page, '회의록 초안입니다');
  await expect(toastText(page)).toHaveText('클립보드에 웹 주소가 없어요');
  await expect(page.getByTestId('count')).toHaveText('카드 32장');

  // 이미 있는 주소면 새로 만들지 않고 그 카드를 흔들어 보여 준다
  await paste(page, 'https://neis.example.go.kr');
  await expect(toastText(page)).toHaveText('이미 ‘업무 시스템’에 있는 주소예요');
  await expect(page.locator('.card-row.is-flash')).toContainText('나이스');
  await expect(page.getByTestId('count')).toHaveText('카드 32장');

  // 글자를 넣는 중의 붙여넣기는 그 입력창의 것이다
  await page.getByRole('button', { name: '카드 더하기' }).click();
  const fresh = page.getByRole('dialog', { name: '카드 더하기' });
  await fresh.getByLabel('주소', { exact: true }).focus();
  const before = (await calls(page, 'link_add')).length;
  await fresh.getByLabel('주소', { exact: true }).evaluate((el) => {
    const data = new DataTransfer();
    data.setData('text/plain', 'https://example.net/typing');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  expect((await calls(page, 'link_add')).length).toBe(before);
  expect(errors).toEqual([]);
});

test('끌어다 놓기: 브라우저에서 끌어 온 주소가 제목과 함께 가리킨 카테고리에 들어간다', async ({ page }) => {
  const errors = await open(page);

  // "연수 운영"의 두 번째 카드 위에 놓는다
  const target = (await card(page, '구글 설문').boundingBox())!;
  await dropLink(page, target.x + 10, target.y + 10, 'https://www.law.example.go.kr/lsSc.do?menuId=1', '국가법령정보센터.url');
  await expect(card(page, '국가법령정보센터')).toBeVisible();
  await expect(toastText(page)).toHaveText('‘국가법령정보센터’ 카드를 ‘연수 운영’에 넣었어요');
  const [, second] = await categories(page);
  expect(second.cards.map((c) => c.title)).toEqual(['연수원 누리집', '국가법령정보센터', '구글 설문', '강사 섭외 시트']);
  expect(second.cards[1].url).toBe('https://www.law.example.go.kr/lsSc.do?menuId=1');

  // 제목이 없으면 사이트 이름을 쓴다. 가이드 카드 위에 놓으면 그 카테고리의 맨 앞에 들어간다
  const guideBox = (await guide(page, 'AI · 커뮤니티').boundingBox())!;
  await dropLink(page, guideBox.x + 10, guideBox.y + 10, 'https://example.org/no-title');
  await expect(toastText(page)).toHaveText('‘example.org’ 카드를 ‘AI · 커뮤니티’에 넣었어요');

  // 탐색기에서 끌어 온 .url 파일: 내용에서 주소를 읽는다
  await dropLink(page, target.x + 10, target.y + 10, '', '교육청 누리집.url', '[InternetShortcut]\r\nURL=https://www.example-edu.go.kr/\r\n');
  await expect(card(page, '교육청 누리집')).toBeVisible();

  // 목록 밖(제목 줄)에 놓으면 첫 카테고리의 끝에 들어간다
  await dropLink(page, 900, 80, 'https://example.net/outside', '바깥에 놓음.url');
  await expect.poll(async () => (await categories(page))[0].cards.at(-1)?.title).toBe('바깥에 놓음');

  // 웹 주소가 아닌 것과 이미 있는 주소
  await dropLink(page, target.x + 10, target.y + 10, '', '보고서.hwpx', '내용');
  await expect(toastText(page)).toHaveText('웹 주소만 넣을 수 있어요');
  await dropLink(page, target.x + 10, target.y + 10, 'https://forms.google.com', '구글 설문지.url');
  await expect(toastText(page)).toHaveText('이미 ‘연수 운영’에 있는 주소예요');
  await expect(page.getByTestId('count')).toHaveText('카드 34장');
  expect(errors).toEqual([]);
});

test('카드를 누르면 열고, 지정한 브라우저가 없으면 기본 브라우저로 열었다고 알린다', async ({ page }) => {
  await open(page);
  const before = (await categories(page))[0].cards[1];

  // 고정해 두고 연다 (고정하지 않으면 열고 나서 서랍이 닫힌다)
  await page.getByRole('button', { name: '서랍 고정' }).click();
  await card(page, 'K-에듀파인').click();
  await expect.poll(() => calls(page, 'open_link')).toEqual([{ command: 'open_link', args: { id: before.id } }]);
  await expect.poll(async () => (await categories(page))[0].cards[1].openCount).toBe(before.openCount + 1);
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');

  // 여는 브라우저를 웨일로 바꾼다. mock에서 웨일은 없는 것으로 친다
  await pick(page, card(page, 'K-에듀파인'), '고치기');
  const face = page.getByRole('dialog', { name: '카드 고치기' });
  await face.getByLabel('여는 브라우저').selectOption('whale');
  await face.getByRole('button', { name: '저장' }).click();
  await expect(face).toHaveCount(0);
  await card(page, 'K-에듀파인').click();
  await expect(toastText(page)).toHaveText('웨일을 찾지 못해 기본 브라우저로 열었어요');

  // 고정을 풀고 열면 서랍이 닫힌다 ("실행 후 닫기")
  await page.getByRole('button', { name: '서랍 고정' }).click();
  await card(page, '나이스').click();
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', /closing|closed/);
});

test('카드 앞면: 0.6초 머무르면 나오고, 떠나면 들어간다. 꺼내 두면 바깥을 누를 때까지 남는다', async ({ page }) => {
  const errors = await open(page);

  // 스쳐 지나가면 나오지 않는다
  await card(page, '구글 설문').hover();
  await page.waitForTimeout(200);
  await expect(page.locator('.face-wrap')).toHaveCount(0);
  // 올리면 카드가 6px 올라온다
  await expect.poll(() => card(page, '구글 설문').locator('.card-tab-paper').evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m42)).toBe(-6);

  const face = page.locator('.face-wrap');
  const paper = face.locator('.card-face');
  await expect(face).toBeVisible({ timeout: 2000 });
  await expect(face.locator('.face-top')).toHaveText(/연수-02.*전에 열었어요/);
  await expect(face.getByRole('heading')).toHaveText('구글 설문');
  await expect(face.locator('.face-url')).toHaveText('forms.google.com');
  await expect(face.locator('.face-memo')).toHaveText('사전·사후 만족도 설문 양식');
  for (const name of ['열기', '고치기', '고정', '지우기']) await expect(face.getByRole('button', { name, exact: true })).toBeVisible();
  // 살짝 기울어 놓이고(−2°), 색 선은 카테고리 색이다
  const matrix = await paper.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform));
  // 카드는 card-face 에셋의 크기 그대로다 (단추는 카드 밖 아래에 있다)
  expect(await paper.evaluate((el) => [(el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight])).toEqual([340, 204]);
  expect(await paper.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
  expect(Math.round((Math.atan2(matrix.b, matrix.a) * 180) / Math.PI)).toBe(-2);
  await expect(face.locator('.face-line')).toHaveCSS('background-color', 'rgb(163, 86, 58)');
  // 서랍 안에 놓인다
  const box = (await face.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(736);
  expect(box.x + box.width).toBeLessThanOrEqual(1440);
  expect(await badText(page)).toEqual([]);
  await page.screenshot({ path: `${shots}/links-face.png` });

  // 앞면으로 건너가도 남아 있고, 떠나면 들어간다
  await face.getByRole('heading').hover();
  await page.waitForTimeout(400);
  await expect(face).toBeVisible();
  await page.mouse.move(900, 70);
  await expect(face).toHaveCount(0);

  // 메뉴로 꺼내면 마우스가 떠나도 남는다. 바깥을 누르면 다시 꽂힌다
  await pick(page, card(page, '업무포털'), '카드 꺼내기');
  await expect(face.getByRole('heading')).toHaveText('업무포털');
  await expect(face.locator('.face-top')).toContainText('업무-01');
  await page.mouse.move(900, 70);
  await page.waitForTimeout(400);
  await expect(face).toBeVisible();
  expect((await calls(page, 'drawer_hold')).some((c) => c.args.why === 'face' && c.args.hold === true)).toBe(true);
  await page.mouse.click(1000, 800);
  await expect(face).toHaveCount(0);
  expect(await calls(page, 'open_link')).toHaveLength(0);

  // 앞면에서 고정하고, 고치고, 지운다
  await pick(page, card(page, '나이스'), '카드 꺼내기');
  await face.getByRole('button', { name: '고정', exact: true }).click();
  await expect(face.getByRole('button', { name: '고정 풀기' })).toBeVisible();
  await expect.poll(async () => (await titles(page)).slice(0, 3)).toEqual(['업무포털', '나이스', 'K-에듀파인']);
  await face.getByRole('button', { name: '고치기' }).click();
  const edit = page.getByRole('dialog', { name: '카드 고치기' });
  await edit.getByLabel('이름').fill('나이스 (업무)');
  await edit.getByLabel('카테고리').selectOption({ label: '연수 운영' });
  await edit.getByLabel('배지 글자').fill('N');
  await edit.getByRole('button', { name: '저장' }).click();
  await expect(edit).toHaveCount(0);
  await expect.poll(async () => (await categories(page))[1].cards.map((c) => c.title)).toContain('나이스 (업무)');
  await expect(card(page, '나이스 \\(업무\\)').locator('.card-badge')).toHaveText('N');

  await pick(page, card(page, '강사 섭외 시트'), '카드 꺼내기');
  await face.getByRole('button', { name: '지우기' }).click();
  const ask = page.getByRole('dialog');
  await expect(ask).toContainText('‘강사 섭외 시트’ 카드를 지울까요?');
  await ask.getByRole('button', { name: '지우기' }).click();
  await expect(card(page, '강사 섭외 시트')).toHaveCount(0);
  await expect(page.getByTestId('count')).toHaveText('카드 29장');

  // 고치기에서 이미 있는 주소를 적으면 카드 위에서 알려 주고 닫지 않는다
  await pick(page, card(page, '업무포털'), '고치기');
  await edit.getByLabel('주소').fill('https://edufine.example.go.kr');
  await edit.getByRole('button', { name: '저장' }).click();
  await expect(edit.getByRole('alert')).toHaveText('이미 있는 주소예요');
  await page.keyboard.press('Escape');
  await expect(edit).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('가이드 카드나 더미를 누르면 펼쳐지고, 다시 누르면 접힌다', async ({ page }) => {
  await open(page);
  const third = guide(page, 'AI · 커뮤니티');
  await expect(third).toHaveAttribute('aria-expanded', 'false');

  await page.locator('.card-stack').click();
  await expect(third).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.card-stack')).toHaveCount(0);
  // 펼친 상태는 저장한다
  expect((await calls(page, 'category_update')).at(-1)!.args).toMatchObject({ patch: { collapsed: false } });
  expect((await categories(page))[2].collapsed).toBe(false);
  // 24장이 모두 놓여 목록이 화면보다 길어지고, 휠로 넘긴다
  const scroll = page.getByTestId('card-scroll');
  expect(await scroll.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await scroll.hover();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(300);
  await expect(card(page, '참고 자료 21')).toBeVisible();
  await page.screenshot({ path: `${shots}/links-expanded.png` });

  await scroll.evaluate((el) => (el.scrollTop = 0));
  await third.click();
  await expect(third).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.stack-label')).toContainText('그 외 19장');
});

test('카드 100장을 더 넣어도 접힌 채로 한 화면에 놓이고, 펼쳐서 넘겨도 보이는 줄만 그린다', async ({ page }) => {
  const errors = await open(page, '?cards=100');

  await expect(page.getByTestId('count')).toHaveText('카드 130장');
  await expect(page.locator('.card-row')).toHaveCount(11);
  await expect(page.locator('.stack-label')).toContainText('그 외 119장');
  const scroll = page.getByTestId('card-scroll');
  // 접힌 상태: 넘길 것 없이 한 화면
  expect(await scroll.evaluate((el) => el.scrollHeight === el.clientHeight)).toBe(true);
  await page.screenshot({ path: `${shots}/links-100.png` });

  // 펼친다: 줄은 128개(가이드 3 + 카드 3 + 3 + 124 − … )지만 그리는 것은 보이는 범위뿐이다
  await page.locator('.card-stack').click();
  await expect(page.locator('.card-stack')).toHaveCount(0);
  const total = await scroll.evaluate((el) => el.scrollHeight);
  expect(total).toBeGreaterThan(124 * 38);
  expect(await page.locator('.card-row').count()).toBeLessThan(40);

  // 휠로 끝까지 넘기며 프레임 사이의 시간을 잰다. 끊기면(한 프레임이 오래 걸리면) 큰 값이 나온다.
  await scroll.hover();
  await page.evaluate(() => {
    const gaps: number[] = [];
    let last = performance.now();
    const tick = (now: number) => {
      gaps.push(now - last);
      last = now;
      (window as unknown as { __gaps: number[] }).__gaps = gaps;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  for (let i = 0; i < 60; i++) {
    await page.mouse.wheel(0, 120);
    await page.waitForTimeout(16);
  }
  await expect.poll(() => scroll.evaluate((el) => Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight - 1)).toBe(true);
  const gaps = await page.evaluate(() => (window as unknown as { __gaps: number[] }).__gaps.slice(5));
  const sorted = [...gaps].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  console.log(`넘기는 동안 프레임 ${gaps.length}개: 중앙값 ${sorted[Math.floor(sorted.length / 2)].toFixed(1)}ms, 95% ${p95.toFixed(1)}ms, 가장 긴 것 ${sorted.at(-1)!.toFixed(1)}ms`);
  // 60Hz에서 한 프레임은 16.7ms. 대부분의 프레임이 제때 그려지고(중앙값 한 프레임), 95%가 세 프레임(50ms) 안이면
  // 끊기지 않은 것으로 본다. 다른 테스트가 함께 도는 동안에는 두 프레임짜리가 섞인다.
  expect(sorted[Math.floor(sorted.length / 2)]).toBeLessThan(20);
  expect(p95).toBeLessThan(50);

  // 끝까지 넘기면 마지막 카드가 보이고, 그때도 그린 줄은 적다
  await expect(card(page, '많은 카드 100')).toBeVisible();
  expect(await page.locator('.card-row').count()).toBeLessThan(40);
  await page.screenshot({ path: `${shots}/links-100-expanded.png` });
  expect(errors).toEqual([]);
});

test('카드가 2000장이어도 그리는 줄은 보이는 만큼뿐이다', async ({ page }) => {
  await open(page, '?cards=2000');
  await expect(page.getByTestId('count')).toHaveText('카드 2030장');
  await page.locator('.card-stack').click();
  await expect(page.locator('.card-stack')).toHaveCount(0);
  const scroll = page.getByTestId('card-scroll');
  await scroll.evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
  await expect(page.locator('.card-row').first()).toBeVisible();
  expect(await page.locator('.card-row').count()).toBeLessThan(40);
  await expect(page.locator('.guide-row')).toHaveCount(0);
});

test('즐겨찾기 가져오기: 묶음이 카테고리가 되고, 이미 있는 주소는 건너뛴다', async ({ page }) => {
  const errors = await open(page);

  await page.getByRole('button', { name: '더 보기' }).click();
  await page.getByRole('menuitem', { name: '즐겨찾기 가져오기' }).click();
  const dialog = page.getByRole('dialog', { name: '즐겨찾기 가져오기' });
  const chrome = dialog.getByRole('group', { name: '크롬 · 사용자 1' });
  await expect(chrome).toBeVisible();
  await expect(dialog.getByRole('group', { name: '엣지 · 프로필 1' })).toBeVisible();
  await expect(chrome.getByText('업무 / 결재')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '가져오기' })).toBeDisabled();

  await chrome.getByLabel('모두 고르기').check();
  await expect(dialog.getByRole('button', { name: '11개 가져오기' })).toBeEnabled();
  expect(await badText(page)).toEqual([]);
  await page.screenshot({ path: `${shots}/links-import.png` });
  await dialog.getByRole('button', { name: '11개 가져오기' }).click();
  await expect(dialog).toHaveCount(0);

  // 북마크바 4개 가운데 Claude와 나이스는 이미 있다 (나이스는 끝의 `/`만 다르다)
  await expect(toastText(page)).toHaveText('9개를 넣었어요. 2개는 이미 있어서 건너뛰었어요');
  const after = await categories(page);
  expect(after.map((c) => [c.name, c.cards.length])).toEqual([
    ['업무 시스템', 3],
    ['연수 운영', 3],
    ['AI · 커뮤니티', 24],
    ['북마크바', 2],
    ['업무', 3],
    ['업무 / 결재', 2],
    ['기타 북마크', 2],
  ]);
  // 새 카테고리의 색은 기본 색 목록에서 차례로 준다. 노란색은 없다
  expect(after.slice(3).map((c) => c.color)).toEqual(['#6b5a8c', '#8c4a6b', '#a3563a', '#5a7a3a']);
  await expect(page.getByTestId('count')).toHaveText('카드 39장');
  await expect(guide(page, '북마크바')).toBeVisible();

  // 한 번 더 가져오면 모두 건너뛴다. 같은 이름의 카테고리가 또 생기지 않는다
  await page.getByRole('button', { name: '더 보기' }).click();
  await page.getByRole('menuitem', { name: '즐겨찾기 가져오기' }).click();
  await chrome.getByLabel('모두 고르기').check();
  await dialog.getByRole('button', { name: '11개 가져오기' }).click();
  await expect(toastText(page)).toHaveText('11개 모두 이미 있어서 넣지 않았어요');
  expect(await categories(page)).toHaveLength(7);

  // 엣지의 묶음: 하나는 이미 있고 하나는 새것. 같은 이름의 카테고리가 없으니 새로 만든다
  await page.getByRole('button', { name: '더 보기' }).click();
  await page.getByRole('menuitem', { name: '즐겨찾기 가져오기' }).click();
  await dialog.getByRole('group', { name: '엣지 · 프로필 1' }).getByLabel('즐겨찾기 모음').check();
  await dialog.getByRole('button', { name: '2개 가져오기' }).click();
  await expect(toastText(page)).toHaveText('1개를 넣었어요. 1개는 이미 있어서 건너뛰었어요');
  expect((await categories(page)).at(-1)).toMatchObject({ name: '즐겨찾기 모음', cards: [{ title: '물품 관리' }] });
  expect(errors).toEqual([]);
});

test('즐겨찾기를 가진 브라우저가 없으면 그렇다고 알려 준다', async ({ page }) => {
  await open(page, '?bookmarks=none');
  await page.getByRole('button', { name: '더 보기' }).click();
  await page.getByRole('menuitem', { name: '즐겨찾기 가져오기' }).click();
  const dialog = page.getByRole('dialog', { name: '즐겨찾기 가져오기' });
  await expect(dialog).toContainText('가져올 즐겨찾기를 찾지 못했어요');
  await dialog.getByRole('button', { name: '닫기' }).click();
  await expect(dialog).toHaveCount(0);
});

test('카테고리 관리: 더하기, 이름·약칭·정렬 바꾸기, 지우기', async ({ page }) => {
  await open(page);

  await page.getByRole('button', { name: '더 보기' }).click();
  await page.getByRole('menuitem', { name: '카테고리 더하기' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('읽을거리');
  await dialog.getByRole('button', { name: '더하기' }).click();
  await expect(guide(page, '읽을거리')).toContainText('0장');
  // 네 번째 카테고리는 기본 색의 네 번째(보라)
  expect((await categories(page))[3]).toMatchObject({ name: '읽을거리', short: '읽을', color: '#6b5a8c' });

  await pick(page, guide(page, '읽을거리'), '이름 바꾸기');
  await dialog.getByRole('textbox').fill('나중에 읽기');
  await dialog.getByRole('button', { name: '바꾸기' }).click();
  await expect(guide(page, '나중에 읽기')).toBeVisible();

  await pick(page, guide(page, '연수 운영'), '약칭 바꾸기');
  await dialog.getByRole('textbox').fill('운영');
  await dialog.getByRole('button', { name: '바꾸기' }).click();
  await pick(page, card(page, '구글 설문'), '카드 꺼내기');
  await expect(page.locator('.face-top')).toContainText('운영-02');
  await page.keyboard.press('Escape');

  // 정렬 방식: 이름순으로 바꾸면 고정한 카드 다음부터 가나다순 (한글이 영문보다 앞이다)
  await pick(page, guide(page, '업무 시스템'), '정렬 방식');
  await expect(dialog).toContainText('지금은 직접 정한 순서예요');
  await dialog.getByRole('button', { name: '이름순' }).click();
  await expect.poll(async () => (await titles(page)).slice(0, 3)).toEqual(['업무포털', '나이스', 'K-에듀파인']);
  await pick(page, card(page, '업무포털'), '고정 풀기');
  await expect.poll(async () => (await titles(page)).slice(0, 3)).toEqual(['나이스', '업무포털', 'K-에듀파인']);
  await pick(page, card(page, 'K-에듀파인'), '맨 앞에 고정');
  await expect.poll(async () => (await titles(page)).slice(0, 3)).toEqual(['K-에듀파인', '나이스', '업무포털']);
  await expect(card(page, 'K-에듀파인').getByRole('img', { name: '고정함' })).toBeVisible();

  // 다른 카테고리로 옮기기
  await pick(page, card(page, '연수원 누리집'), '다른 카테고리로 옮기기');
  await dialog.getByRole('button', { name: '나중에 읽기' }).click();
  await expect(guide(page, '나중에 읽기')).toContainText('1장');

  // 지우기: 카드가 있으면 어디로 옮길지 묻는다
  await pick(page, guide(page, '나중에 읽기'), '카테고리 지우기');
  await expect(dialog).toContainText('안에 있는 카드 1장을 어디로 옮길까요?');
  await dialog.getByRole('button', { name: '‘연수 운영’으로 옮기기' }).click();
  await expect(guide(page, '나중에 읽기')).toHaveCount(0);
  await expect(card(page, '연수원 누리집')).toBeVisible();
  expect((await calls(page, 'category_remove')).at(-1)!.args).toMatchObject({ moveCardsTo: expect.any(String) });
  await expect(page.getByTestId('count')).toHaveText('카드 30장');
});

test('끌어서 순서 바꾸기: 카드를 같은 카테고리 안에서, 다른 카테고리로, 가이드 카드를', async ({ page }) => {
  const errors = await open(page);

  // 같은 카테고리 안에서: 강사 섭외 시트를 맨 앞으로
  const first = (await card(page, '연수원 누리집').boundingBox())!;
  await drag(page, card(page, '강사 섭외 시트'), { x: first.x + 20, y: first.y - 2 });
  await expect.poll(async () => (await categories(page))[1].cards.map((c) => c.title)).toEqual(['강사 섭외 시트', '연수원 누리집', '구글 설문']);
  expect((await calls(page, 'link_move')).at(-1)!.args).toMatchObject({ index: 0 });
  // 끌고 난 뒤의 클릭은 열기로 치지 않는다
  expect(await calls(page, 'open_link')).toHaveLength(0);

  // 다른 카테고리로: 구글 설문을 업무 시스템의 두 번째 자리로
  const second = (await card(page, 'K-에듀파인').boundingBox())!;
  await drag(page, card(page, '구글 설문'), { x: second.x + 20, y: second.y + 8 });
  await expect.poll(async () => (await categories(page))[0].cards.map((c) => c.title)).toEqual(['업무포털', '구글 설문', 'K-에듀파인', '나이스']);
  // 옮겨 간 카드는 그 카테고리의 색을 입는다
  await expect(card(page, '구글 설문').locator('.card-badge')).toHaveCSS('background-color', 'rgb(61, 107, 140)');

  // 정렬이 정해진 카테고리 안에서는 순서를 직접 바꿀 수 없다고 알려 준다
  const recent = (await card(page, 'Claude').boundingBox())!;
  await drag(page, card(page, 'gaihub.net'), { x: recent.x + 20, y: recent.y - 2 });
  await expect(toastText(page)).toContainText('최근에 연 순서로 놓여요');

  // 가이드 카드를 끌어 카테고리 순서를 바꾼다: AI · 커뮤니티를 맨 위로
  const top = (await guide(page, '업무 시스템').boundingBox())!;
  await drag(page, guide(page, 'AI · 커뮤니티'), { x: top.x + 30, y: top.y - 4 });
  await expect.poll(async () => (await categories(page)).map((c) => c.name)).toEqual(['AI · 커뮤니티', '업무 시스템', '연수 운영']);
  // 끌고 난 뒤에 접힘 상태가 바뀌지 않았다
  expect((await categories(page))[0].collapsed).toBe(true);

  // Esc로 그만둔다
  const box = (await card(page, '나이스').boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y - 120, { steps: 5 });
  await expect(page.locator('.link-ghost')).toBeVisible();
  await page.screenshot({ path: `${shots}/links-drag.png` });
  await page.keyboard.press('Escape');
  await expect(page.locator('.link-ghost')).toHaveCount(0);
  await page.mouse.up();
  expect((await categories(page))[1].cards.map((c) => c.title)).toEqual(['업무포털', '구글 설문', 'K-에듀파인', '나이스']);
  expect(errors).toEqual([]);
});

test('"+" 단추: 빈 카드 앞면이 고치는 상태로 나오고, 스킴 없이 적은 주소에는 https를 붙인다', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: '카드 더하기' }).click();
  const face = page.getByRole('dialog', { name: '카드 더하기' });
  await expect(face.getByLabel('주소', { exact: true })).toBeFocused();
  await expect(face.getByRole('button', { name: '더하기' })).toBeDisabled();

  await face.getByLabel('주소', { exact: true }).fill('javascript:alert(1)');
  await face.getByRole('button', { name: '더하기' }).click();
  await expect(face.getByRole('alert')).toHaveText('http나 https로 시작하는 주소를 적어 주세요');

  await face.getByLabel('주소', { exact: true }).fill('www.example-edu.go.kr/notice');
  await face.getByLabel('카테고리').selectOption({ label: '연수 운영' });
  await face.getByLabel('여는 브라우저').selectOption('edge');
  await face.getByRole('button', { name: '더하기' }).click();
  await expect(face).toHaveCount(0);
  const made = (await categories(page))[1].cards.at(-1)!;
  expect(made).toMatchObject({ title: 'www.example-edu.go.kr', url: 'https://www.example-edu.go.kr/notice', browser: 'edge', badge: 'w' });

  // 가이드 카드 메뉴의 "카드 더하기"는 그 카테고리가 골라져 있다
  await pick(page, guide(page, 'AI · 커뮤니티'), '카드 더하기');
  await expect(face.getByLabel('카테고리').locator('option:checked')).toHaveText('AI · 커뮤니티');
  await face.getByRole('button', { name: '그만두기' }).click();
});

test('빈 상태: "기본" 가이드 카드 하나와 쪽지, 즐겨찾기 가져오기 단추', async ({ page }) => {
  const errors = await open(page, '?library=empty');

  await expect(page.getByTestId('count')).toHaveText('카드 0장');
  await expect(page.locator('.guide-row')).toHaveCount(1);
  await expect(guide(page, '기본')).toContainText('0장');
  await expect(page.getByText('주소를 복사해서 Ctrl+V로 붙여넣거나')).toBeVisible();
  await expect(page.getByText('브라우저에서 끌어다 놓으세요')).toBeVisible();
  expect(await badText(page)).toEqual([]);
  await page.screenshot({ path: `${shots}/links-empty.png` });

  await page.getByRole('button', { name: '즐겨찾기 가져오기' }).click();
  await expect(page.getByRole('dialog', { name: '즐겨찾기 가져오기' })).toBeVisible();
  await page.keyboard.press('Escape');

  // 붙여넣으면 쪽지가 사라지고 카드가 놓인다
  await paste(page, 'https://example.com/first');
  await page.getByRole('dialog', { name: '카드 고치기' }).getByRole('button', { name: '저장' }).click();
  await expect(card(page, 'example.com')).toBeVisible();
  await expect(page.getByText('브라우저에서 끌어다 놓으세요')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('볼 수만 있는 데이터(더 새 버전)에서도 펼쳐 볼 수 있다', async ({ page }) => {
  await open(page, '?library=newer');
  await page.locator('.card-stack').click();
  await expect(guide(page, 'AI · 커뮤니티')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.card-stack')).toHaveCount(0);
  expect(await calls(page, 'category_update')).toHaveLength(0);
});

test('카드의 아이콘을 그림으로 바꾸고, 떼면 배지로 돌아간다', async ({ page }) => {
  const errors = await open(page);
  const target = card(page, 'K-에듀파인');
  await expect(target.locator('.card-badge')).toBeVisible();
  await expect(target.locator('.card-icon')).toHaveCount(0);

  // 고르지 않고 닫으면 아무 일도 없다. 아이콘이 없는 카드에는 "글자로 바꾸기"가 없다.
  await target.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: '글자로 바꾸기' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: '아이콘 바꾸기' }).click();
  await expect.poll(() => calls(page, 'pick_files')).toHaveLength(1);
  expect((await calls(page, 'pick_files'))[0].args).toEqual({ what: 'icon' });
  expect(await calls(page, 'link_set_icon')).toHaveLength(0);

  // 그림을 고르면 그 카드의 아이콘이 된다.
  const id = (await categories(page)).flatMap((c) => c.cards).find((c) => c.title === 'K-에듀파인')!.id;
  await page.evaluate(() => ((window as unknown as { __seolhapMock: { picks: string[] } }).__seolhapMock.picks = ['D:\\그림\\에듀파인.png']));
  await pick(page, target, '아이콘 바꾸기');
  await expect(target.locator('.card-icon')).toBeVisible();
  await expect(target.locator('.card-badge')).toHaveCount(0);
  expect((await calls(page, 'link_set_icon')).at(-1)?.args).toEqual({ id, imagePath: 'D:\\그림\\에듀파인.png' });

  // 떼면 첫 글자 배지로 돌아간다. 아이콘이 있는 카드에는 "사이트 아이콘 찾기"가 없다.
  await target.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: '사이트 아이콘 찾기' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await pick(page, target, '글자로 바꾸기');
  await expect(target.locator('.card-badge')).toBeVisible();
  await expect(target.locator('.card-icon')).toHaveCount(0);
  expect((await calls(page, 'link_set_icon')).at(-1)?.args).toEqual({ id, imagePath: null });
  expect(errors).toEqual([]);
});

test('아이콘이 없는 카드에 사이트 아이콘을 찾아 붙이고, 설정에서 글자를 고르면 글자로 그린다', async ({ page }) => {
  const errors = await open(page);
  const target = card(page, 'K-에듀파인');
  await expect(target.locator('.card-badge')).toBeVisible();
  const id = (await categories(page)).flatMap((c) => c.cards).find((c) => c.title === 'K-에듀파인')!.id;

  // 카드 하나: 브라우저에 저장된 사이트 아이콘을 찾아 붙인다.
  await pick(page, target, '사이트 아이콘 찾기');
  await expect(target.locator('.card-icon')).toBeVisible();
  await expect(target.locator('.card-badge')).toHaveCount(0);
  expect((await calls(page, 'link_find_icons')).at(-1)?.args).toEqual({ ids: [id] });
  await expect(page.getByText('사이트 아이콘을 붙였어요', { exact: true })).toBeVisible();

  // 설정에서 "글자"를 고르면 아이콘이 있는 카드도 글자 배지로 그린다. 아이콘은 지워지지 않는다.
  const setCardIcon = (cardIcon: string) =>
    page.evaluate(
      (value) => (window as unknown as { __seolhapMock: { invoke(c: string, a: unknown): Promise<unknown> } }).__seolhapMock.invoke('settings_set', { patch: { links: { cardIcon: value } } }),
      cardIcon,
    );
  await setCardIcon('letter');
  await expect(page.locator('.card-icon')).toHaveCount(0);
  await expect(target.locator('.card-badge')).toBeVisible();
  const badge = await target.locator('.card-badge').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(badge).toBeGreaterThanOrEqual(15);
  await setCardIcon('site');
  await expect(target.locator('.card-icon')).toBeVisible();

  // 서랍 메뉴: 아이콘이 없는 카드 모두.
  await page.getByRole('button', { name: '더 보기' }).click();
  await page.getByRole('menuitem', { name: '사이트 아이콘 모두 찾기' }).click();
  expect((await calls(page, 'link_find_icons')).at(-1)?.args).toEqual({});
  await expect(page.getByText(/카드 \d+장에 사이트 아이콘을 붙였어요|새로 붙일 아이콘을 찾지 못했어요/)).toBeVisible();
  expect(errors).toEqual([]);
});
