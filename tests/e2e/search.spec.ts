import { expect, test, type Page } from '@playwright/test';

// 검색과 키보드 (5단계, docs/02-ux-spec.md 5절). 브라우저 모드의 mock으로 화면과 동작을 본다.
// 순위 규칙은 src/lib/search.test.ts가, 진짜 전역 단축키와 포커스는 tools/real-search.mjs가 본다.
// 스크린샷은 test-results/screens/에 남기고 reference/screenshots/의 검색창과 눈으로 비교한다.

const shots = 'test-results/screens';

interface MockCall {
  command: string;
  args: Record<string, unknown>;
}
interface Named {
  id: string;
  name?: string;
  title?: string;
}

async function open(page: Page, kind: 'apps' | 'links', query = ''): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`/drawer-${kind}.html${query}`);
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');
  await expect.poll(() => page.locator('.drawer').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator(kind === 'apps' ? '.compartment' : '.guide-row').first()).toBeVisible();
  return errors;
}

const calls = (page: Page, command: string): Promise<MockCall[]> =>
  page.evaluate((name) => (window as unknown as { __seolhapMock: { calls: MockCall[] } }).__seolhapMock.calls.filter((c) => c.command === name), command);

/** 예시 데이터의 앱과 카드. 이름으로 id를 찾는 데 쓴다 */
const library = (page: Page): Promise<{ apps: Named[]; cards: Named[] }> =>
  page.evaluate(async () => {
    type Lib = { apps: { compartments: { items: Named[] }[] }; links: { categories: { cards: Named[] }[] } };
    const mock = (window as unknown as { __seolhapMock: { invoke(c: string): Promise<Lib> } }).__seolhapMock;
    const lib = await mock.invoke('library_get');
    return { apps: lib.apps.compartments.flatMap((c) => c.items), cards: lib.links.categories.flatMap((c) => c.cards) };
  });

const hotkey = (page: Page, kind: 'apps' | 'links') => page.evaluate((k) => (window as unknown as { __seolhapMock: { hotkey(kind: string): void } }).__seolhapMock.hotkey(k), kind);

/** 글자가 든 모든 요소(입력창 포함)가 15px 이상이고 Pretendard인지 본다 */
const badText = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
      const typed = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
      if (!typed && ![...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())) continue;
      const style = getComputedStyle(el);
      if (parseFloat(style.fontSize) < 15 || !style.fontFamily.includes('Pretendard')) out.push(`${el.tagName}.${el.className} ${style.fontSize} ${style.fontFamily}`);
    }
    return out;
  });

const box = (page: Page) => page.locator('.search-box');
const input = (page: Page) => page.locator('.search-input');
const tiles = (page: Page) => page.locator('.app-tile .app-name').allTextContents();
const selectedTile = (page: Page) => page.locator('.app-tile.is-selected .app-name');
const cardTitles = (page: Page) => page.locator('.card-title').allTextContents();
const selectedCard = (page: Page) => page.locator('.card-row.is-selected .card-title');
const drawerState = (page: Page) => page.locator('.drawer').getAttribute('data-state');

test.describe('검색창', () => {
  test('앱 서랍: 시안의 자리에 높이 48로 놓이고 단축키가 적혀 있다', async ({ page }) => {
    const errors = await open(page, 'apps');

    // 시안: 서랍 안쪽 왼쪽 804(736 + 앞판 44 + 여백 24), 제목 줄(30) 아래 14, 폭 612, 높이 48
    expect(await box(page).boundingBox()).toEqual({ x: 804, y: 40 + 22 + 20 + 30 + 14, width: 612, height: 48 });
    await expect(input(page)).toHaveAttribute('placeholder', '검색');
    await expect(page.getByLabel('서랍 검색')).toBeVisible();
    await expect(page.getByTestId('hotkey')).toHaveText('Ctrl+Alt+Space');
    await expect(page.getByTestId('hotkey')).not.toHaveClass(/is-off/);
    // 칸은 검색창 아래 14에서 시작한다.
    const first = (await page.locator('.compartment').first().boundingBox())!;
    expect(first.y).toBe(40 + 22 + 20 + 30 + 14 + 48 + 14);
    expect(await badText(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('링크 서랍: 같은 자리에 놓이고, 목록은 그만큼 낮아져 시안과 같은 596이다', async ({ page }) => {
    const errors = await open(page, 'links');

    expect(await box(page).boundingBox()).toEqual({ x: 804, y: 126, width: 612, height: 48 });
    await expect(input(page)).toHaveAttribute('placeholder', '검색하면 맞는 카드만 위로 올라와요');
    await expect(page.getByLabel('링크 검색')).toBeVisible();
    await expect(page.getByTestId('hotkey')).toHaveText('Ctrl+Alt+L');
    const list = await page.getByTestId('card-scroll').evaluate((el) => ({ height: el.clientHeight, scroll: el.scrollHeight }));
    expect(list).toEqual({ height: 596, scroll: 596 });
    expect(await badText(page)).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('단축키를 잡지 못했으면 줄을 그어 보이고 까닭을 알려 준다', async ({ page }) => {
    await open(page, 'apps', '?hotkeys=busy');
    await expect(page.getByTestId('hotkey')).toHaveClass(/is-off/);
    await expect(page.getByTestId('hotkey')).toHaveAttribute('title', '다른 프로그램이 쓰고 있어서 이 단축키는 지금 쓸 수 없어요');
  });

  test('검색창을 누르면 글자를 받으려고 창의 포커스를 가져온다', async ({ page }) => {
    await open(page, 'apps');
    expect(await calls(page, 'drawer_focus')).toEqual([]);
    await input(page).click();
    await expect(input(page)).toBeFocused();
    expect((await calls(page, 'drawer_focus')).map((c) => c.args.focus)).toContain(true);
  });
});

test.describe('앱 서랍에서 찾기', () => {
  test('"ㅎㄱ"로 "한글"이 나온다. 맞는 앱만 칸 구분 없이 한 격자로 보인다', async ({ page }) => {
    const errors = await open(page, 'apps');
    const before = (await page.locator('.drawer-body').boundingBox())!.height;

    await input(page).fill('ㅎㄱ');
    await expect(page.getByTestId('found')).toHaveText('찾은 앱 1개');
    expect(await tiles(page)).toEqual(['한글']);
    await expect(page.locator('.compartments')).toBeHidden();
    await expect(page.locator('.app-grid-wide')).toHaveCount(1);
    // 찾는 동안 서랍 높이는 그대로다 (글자를 칠 때마다 출렁이지 않는다).
    expect((await page.locator('.drawer-body').boundingBox())!.height).toBe(before);
    // 첫 결과가 골라져 있다.
    await expect(selectedTile(page)).toHaveText('한글');

    // 섞어 쳐도 된다.
    await input(page).fill('메ㅁ장');
    expect(await tiles(page)).toEqual(['메모장']);

    // 지우면 칸이 돌아온다.
    await input(page).fill('');
    await expect(page.locator('.compartment')).toHaveCount(4);
    await expect(page.locator('.app-tile')).toHaveCount(12);
    expect(errors).toEqual([]);
  });

  test('순위대로 놓인다: 이름이 검색어로 시작하는 앱이 앞, 칸 이름에만 맞는 앱이 뒤', async ({ page }) => {
    const errors = await open(page, 'apps');
    await input(page).fill('문서');
    await expect(page.getByTestId('found')).toHaveText('찾은 앱 3개');
    expect(await tiles(page)).toEqual(['문서합치기', '한글', '엑셀']);

    // 여섯 개까지 한 줄이다.
    await input(page).fill('ㅇ');
    const tops = await page.locator('.search-results .app-icon').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
    expect(tops.length).toBeGreaterThan(1);
    expect(tops.length).toBeLessThanOrEqual(6);
    expect(new Set(tops).size).toBe(1);

    await input(page).fill('문서');
    expect(await badText(page)).toEqual([]);
    await page.screenshot({ path: `${shots}/apps-search.png` });
    expect(errors).toEqual([]);
  });

  test('글자를 치고 Enter를 누르면 마우스 없이 첫 결과가 실행된다', async ({ page }) => {
    await open(page, 'apps');
    const { apps } = await library(page);
    const calc = apps.find((a) => a.name === '계산기')!;

    await input(page).focus();
    await page.keyboard.type('ㄱㅅㄱ');
    expect(await tiles(page)).toEqual(['계산기']);
    await page.keyboard.press('Enter');
    await expect.poll(() => calls(page, 'launch_app')).toEqual([{ command: 'launch_app', args: { id: calc.id } }]);
    // 실행한 뒤 서랍이 닫히고, 다음에 열면 검색어는 비어 있다.
    await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'closed');
    await expect(input(page)).toHaveValue('');
  });

  test('방향키로 고르고 Enter로 실행한다. 검색어가 있을 때 좌우 방향키는 글을 고친다', async ({ page }) => {
    await open(page, 'apps');
    const { apps } = await library(page);

    await input(page).focus();
    await page.keyboard.type('문서');
    await expect(selectedTile(page)).toHaveText('문서합치기');
    // 결과가 한 줄뿐이어도 ↓↑로 옮겨 다닌다.
    await page.keyboard.press('ArrowDown');
    await expect(selectedTile(page)).toHaveText('한글');
    await page.keyboard.press('ArrowDown');
    await expect(selectedTile(page)).toHaveText('엑셀');
    await page.keyboard.press('ArrowDown');
    await expect(selectedTile(page)).toHaveText('엑셀');
    await page.keyboard.press('ArrowUp');
    await expect(selectedTile(page)).toHaveText('한글');
    // 좌우 방향키는 검색창 안의 커서를 옮긴다. 고른 것은 그대로고, 커서도 검색창에 남는다.
    await page.keyboard.press('ArrowLeft');
    await expect(selectedTile(page)).toHaveText('한글');
    await expect(input(page)).toBeFocused();

    await page.keyboard.press('Enter');
    const id = apps.find((a) => a.name === '한글')!.id;
    await expect.poll(() => calls(page, 'launch_app')).toEqual([{ command: 'launch_app', args: { id } }]);
  });

  test('검색어가 없을 때는 방향키가 칸을 넘나들며 아이콘을 고른다', async ({ page }) => {
    await open(page, 'apps');
    const { apps } = await library(page);

    await input(page).focus();
    await expect(page.locator('.app-tile.is-selected')).toHaveCount(0);
    // Enter는 고른 것이 없으면 아무 일도 하지 않는다.
    await page.keyboard.press('Enter');
    expect(await calls(page, 'launch_app')).toEqual([]);

    await page.keyboard.press('ArrowDown');
    await expect(selectedTile(page)).toHaveText('한글');
    await page.keyboard.press('ArrowRight');
    await expect(selectedTile(page)).toHaveText('엑셀');
    // 아래 칸의 같은 자리로 내려간다 (문서작성 → AI 도구).
    await page.keyboard.press('ArrowDown');
    await expect(selectedTile(page)).toHaveText('작전실');
    // 오른쪽 칸으로 넘어간다 (AI 도구 → 자주 씀).
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(selectedTile(page)).toHaveText('계산기');
    await page.keyboard.press('ArrowUp');
    await expect(selectedTile(page)).toHaveText('연수일정');
    await page.keyboard.press('ArrowLeft');
    await expect(selectedTile(page)).toHaveText('문서합치기');

    await page.keyboard.press('Enter');
    const id = apps.find((a) => a.name === '문서합치기')!.id;
    await expect.poll(() => calls(page, 'launch_app')).toEqual([{ command: 'launch_app', args: { id } }]);
  });

  test('Esc는 검색어를 먼저 지우고, 한 번 더 누르면 서랍을 닫는다', async ({ page }) => {
    await open(page, 'apps');
    await input(page).focus();
    await page.keyboard.type('한글');
    expect(await tiles(page)).toEqual(['한글']);

    await page.keyboard.press('Escape');
    await expect(input(page)).toHaveValue('');
    await expect(page.locator('.app-tile')).toHaveCount(12);
    expect(await drawerState(page)).toBe('open');

    await page.keyboard.press('Escape');
    await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'closed');
  });

  test('검색어 지우기 단추', async ({ page }) => {
    await open(page, 'apps');
    await expect(page.getByRole('button', { name: '검색어 지우기' })).toHaveCount(0);
    await input(page).fill('한글');
    await page.getByRole('button', { name: '검색어 지우기' }).click();
    await expect(input(page)).toHaveValue('');
    await expect(input(page)).toBeFocused();
    await expect(page.locator('.app-tile')).toHaveCount(12);
  });

  test('검색어에 글자를 치는 동안에는 마우스가 나가도 닫히지 않는다 (진짜 규칙은 hover.rs)', async ({ page }) => {
    await open(page, 'apps');
    await input(page).click();
    await page.keyboard.type('한');
    // 브라우저 모드의 흉내는 닫힘을 막지 않는다. 여기서는 포커스를 가져오라고 청했는지만 본다.
    expect((await calls(page, 'drawer_focus')).some((c) => c.args.focus === true)).toBe(true);
  });

  test('찾은 앱도 오른쪽 클릭 메뉴를 쓴다', async ({ page }) => {
    await open(page, 'apps');
    await input(page).fill('계산기');
    await page.locator('.app-tile', { hasText: '계산기' }).click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: '이름 바꾸기' })).toBeVisible();
    // 메뉴가 열려 있을 때의 Esc는 메뉴만 닫는다. 검색어는 그대로다.
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(input(page)).toHaveValue('계산기');
  });
});

test.describe('다른 서랍 결과 안내', () => {
  test('앱 서랍에 없고 링크 서랍에 있으면 알려 주고, 누르면 같은 검색어로 넘어간다', async ({ page }) => {
    const errors = await open(page, 'apps');
    await input(page).fill('나이스');
    await expect(page.getByText('‘나이스’에 맞는 앱이 없어요')).toBeVisible();
    const hint = page.getByRole('button', { name: '링크 서랍에 1건 있어요' });
    await expect(hint).toBeVisible();
    expect(await badText(page)).toEqual([]);
    await page.screenshot({ path: `${shots}/apps-search-none.png` });
    expect(errors).toEqual([]);

    await hint.click();
    await page.waitForURL('**/drawer-links.html?search=*');
    await expect(input(page)).toHaveValue('나이스');
    await expect(input(page)).toBeFocused();
    await expect.poll(() => cardTitles(page)).toEqual(['나이스']);
  });

  test('Enter로도 넘어간다', async ({ page }) => {
    await open(page, 'apps');
    await input(page).focus();
    await page.keyboard.type('ㄴㅇㅅ');
    await expect(page.getByRole('button', { name: '링크 서랍에 1건 있어요' })).toBeVisible();
    await page.keyboard.press('Enter');
    await page.waitForURL('**/drawer-links.html?search=*');
    await expect(input(page)).toHaveValue('ㄴㅇㅅ');
    await expect.poll(() => cardTitles(page)).toEqual(['나이스']);
  });

  test('링크 서랍에 없고 앱 서랍에 있으면 앱 서랍으로 넘어간다', async ({ page }) => {
    const errors = await open(page, 'links');
    await input(page).fill('계산기');
    await expect(page.getByText('‘계산기’에 맞는 카드가 없어요')).toBeVisible();
    // 맞는 카드가 없으니 모두 더미로 내려가 있다.
    await expect(page.locator('.card-row')).toHaveCount(0);
    await expect(page.locator('.card-rest .stack-label')).toHaveText('그 외 30장');
    await page.screenshot({ path: `${shots}/links-search-none.png` });
    expect(errors).toEqual([]);

    await page.getByRole('button', { name: '앱 서랍에 1건 있어요' }).click();
    await page.waitForURL('**/drawer-apps.html?search=*');
    await expect(input(page)).toHaveValue('계산기');
    await expect(page.getByTestId('found')).toHaveText('찾은 앱 1개');
  });

  test('어느 서랍에도 없으면 없다고만 알린다', async ({ page }) => {
    await open(page, 'apps');
    await input(page).fill('없는이름');
    await expect(page.getByText('‘없는이름’에 맞는 앱이 없어요')).toBeVisible();
    await expect(page.getByRole('button', { name: /건 있어요/ })).toHaveCount(0);
    // Enter를 눌러도 아무 일도 없다.
    await input(page).press('Enter');
    expect(await calls(page, 'launch_app')).toEqual([]);
    expect(await calls(page, 'drawer_open')).toEqual([]);
  });
});

test.describe('링크 서랍에서 찾기', () => {
  test('맞는 카드만 위로 올라오고 나머지는 더미 하나로 내려간다', async ({ page }) => {
    const errors = await open(page, 'links');

    await input(page).fill('ㄴㅇㅅ');
    await expect.poll(() => cardTitles(page)).toEqual(['나이스']);
    // 맞는 카드가 있는 카테고리의 가이드 카드만 남는다.
    await expect(page.locator('.guide-row')).toHaveCount(1);
    await expect(page.locator('.guide-name')).toHaveText('업무 시스템');
    await expect(page.locator('.card-rest .stack-label')).toHaveText('그 외 29장');
    await expect(selectedCard(page)).toHaveText('나이스');
    // 더미가 남는 높이를 채워 한 화면이다.
    const list = await page.getByTestId('card-scroll').evaluate((el) => ({ height: el.clientHeight, scroll: el.scrollHeight }));
    expect(list.scroll).toBe(list.height);

    // 주소와 카테고리 이름에서도 찾는다. 이름에 맞는 카드가 앞이다.
    await input(page).fill('연수');
    await expect.poll(() => cardTitles(page)).toEqual(['연수원 누리집', '구글 설문', '강사 섭외 시트']);
    await expect(page.locator('.guide-name')).toHaveText('연수 운영');

    expect(await badText(page)).toEqual([]);
    await page.screenshot({ path: `${shots}/links-search.png` });

    // 지우면 원래대로다.
    await input(page).fill('');
    await expect(page.locator('.guide-row')).toHaveCount(3);
    await expect(page.locator('.card-row')).toHaveCount(11);
    expect(errors).toEqual([]);
  });

  test('여러 카테고리에 걸친 결과는 카테고리별로 모이고, 접힌 카테고리의 카드도 나온다', async ({ page }) => {
    await open(page, 'links');
    await input(page).fill('claude');
    await expect.poll(() => cardTitles(page)).toEqual(['Claude']);

    // "참고 자료" 21장은 접힌 카테고리의 더미 안에 있던 것들이다. "0"이 든 것은 01~09와 10, 20이다.
    await input(page).fill('참고 자료 0');
    await expect.poll(async () => (await cardTitles(page)).length).toBe(11);
    await expect(page.locator('.card-rest .stack-label')).toHaveText('그 외 19장');
    // 낱말의 시작과 맞는 01~09가 앞이고, 가운데에 든 10과 20이 뒤다.
    expect((await cardTitles(page)).slice(-2)).toEqual(['참고 자료 10', '참고 자료 20']);
  });

  test('글자를 치고 Enter를 누르면 첫 결과를 연다. 방향키로 다른 카드를 고른다', async ({ page }) => {
    await open(page, 'links');
    const { cards } = await library(page);

    await input(page).focus();
    await page.keyboard.type('연수');
    await expect(selectedCard(page)).toHaveText('연수원 누리집');
    await page.keyboard.press('ArrowDown');
    await expect(selectedCard(page)).toHaveText('구글 설문');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(selectedCard(page)).toHaveText('강사 섭외 시트');
    await page.keyboard.press('ArrowUp');
    await expect(selectedCard(page)).toHaveText('구글 설문');
    await expect(input(page)).toBeFocused();

    await page.keyboard.press('Enter');
    const id = cards.find((c) => c.title === '구글 설문')!.id;
    await expect.poll(() => calls(page, 'open_link')).toEqual([{ command: 'open_link', args: { id } }]);
    await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'closed');
  });

  test('검색어가 없을 때 방향키로 카드를 고르고 Space로 꺼낸다', async ({ page }) => {
    await open(page, 'links');
    await input(page).focus();
    await expect(page.locator('.card-row.is-selected')).toHaveCount(0);

    await page.keyboard.press('ArrowDown');
    await expect(selectedCard(page)).toHaveText('업무포털');
    await page.keyboard.press('ArrowDown');
    await expect(selectedCard(page)).toHaveText('K-에듀파인');

    await page.keyboard.press(' ');
    const face = page.getByRole('dialog');
    await expect(face.locator('.face-title')).toHaveText('K-에듀파인');
    await expect(input(page)).toHaveValue('');
    // 꺼낸 카드는 Esc로 다시 꽂는다. 서랍은 열린 채다.
    await page.keyboard.press('Escape');
    await expect(face).toHaveCount(0);
    expect(await drawerState(page)).toBe('open');
  });

  test('검색어가 있을 때 Space는 띄어쓰기다', async ({ page }) => {
    await open(page, 'links');
    await input(page).focus();
    await page.keyboard.type('참고');
    await page.keyboard.press(' ');
    await page.keyboard.type('07');
    await expect(input(page)).toHaveValue('참고 07');
    await expect.poll(() => cardTitles(page)).toEqual(['참고 자료 07']);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('찾는 동안에도 붙여넣은 글은 검색어가 된다', async ({ page }) => {
    await open(page, 'links');
    await input(page).focus();
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData('text/plain', 'https://example.com/new');
      document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    // 검색창 안의 붙여넣기는 카드를 만들지 않는다.
    expect(await calls(page, 'link_add')).toEqual([]);
  });
});

test.describe('단축키', () => {
  test('열려 있는 서랍의 단축키를 누르면 닫히고, 다시 누르면 검색창에 커서를 두고 열린다', async ({ page }) => {
    await open(page, 'apps');
    await hotkey(page, 'apps');
    await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'closed');

    await hotkey(page, 'apps');
    await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');
    await expect(input(page)).toBeFocused();
    expect((await calls(page, 'drawer_focus')).some((c) => c.args.focus === true)).toBe(true);

    // 마우스 없이: 글자를 치고 Enter.
    await page.keyboard.type('ㅁㅁㅈ');
    expect(await tiles(page)).toEqual(['메모장']);
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await calls(page, 'launch_app')).length).toBe(1);
    await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'closed');
  });
});
