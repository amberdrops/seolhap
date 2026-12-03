import { expect, test, type Page } from '@playwright/test';

// 앱 서랍 (3단계). 브라우저 모드의 mock으로 화면과 동작을 본다.
// 진짜 바로가기 해석·아이콘 추출·실행은 Rust 테스트와 tools/real-apps.mjs가 본다.
// 스크린샷은 test-results/screens/에 남기고 reference/screenshots/apps.png와 눈으로 비교한다.

const shots = 'test-results/screens';

interface MockCall {
  command: string;
  args: Record<string, unknown>;
}

async function open(page: Page, query = ''): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`/drawer-apps.html${query}`);
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');
  await expect.poll(() => page.locator('.drawer').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  await page.evaluate(() => document.fonts.ready);
  return errors;
}

const calls = (page: Page, command: string): Promise<MockCall[]> =>
  page.evaluate((name) => (window as unknown as { __seolhapMock: { calls: MockCall[] } }).__seolhapMock.calls.filter((c) => c.command === name), command);

/** 탐색기에서 파일을 끌어다 놓는 흉내 */
async function dropFiles(page: Page, paths: string[], x: number, y: number): Promise<void> {
  await page.evaluate(
    ({ paths, x, y }) => {
      const mock = (window as unknown as { __seolhapMock: { drop(e: unknown): void } }).__seolhapMock;
      mock.drop({ type: 'enter', paths, x, y });
      mock.drop({ type: 'over', x, y });
      mock.drop({ type: 'drop', paths, x, y });
    },
    { paths, x, y },
  );
}

const compartment = (page: Page, name: string) => page.getByRole('region', { name: `${name} 칸` });
const tile = (page: Page, name: string) => page.locator('.app-tile', { hasText: name });

test('시안대로 칸 네 개와 아이콘 열두 개를 그린다', async ({ page }) => {
  const errors = await open(page);

  await expect(page.getByTestId('count')).toHaveText('실행파일 12개');
  await expect(page.locator('.compartment')).toHaveCount(4);
  await expect(page.locator('.app-tile')).toHaveCount(12);

  // 칸은 2열, 칸 안의 아이콘은 3열 (docs/02-ux-spec.md 3절)
  const boxes = await page.locator('.compartment').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
  expect(boxes[0].y).toBe(boxes[1].y);
  expect(boxes[2].y).toBe(boxes[3].y);
  expect(boxes[0].x).toBe(boxes[2].x);
  expect(boxes[1].x - (boxes[0].x + boxes[0].width)).toBe(10);
  expect(boxes[2].y - (boxes[0].y + boxes[0].height)).toBe(10);
  // 시안의 칸: 폭 301, 높이 148.5 (테두리 5, 이름표, 아이콘 한 줄)
  expect(boxes[0].width).toBe(301);
  expect(Math.round(boxes[0].height)).toBeGreaterThanOrEqual(148);
  expect(Math.round(boxes[0].height)).toBeLessThanOrEqual(150);

  const icons = await compartment(page, '문서작성')
    .locator('.app-icon')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
  expect(icons).toHaveLength(3);
  expect(new Set(icons.map((b) => b.y)).size).toBe(1);
  for (const icon of icons) expect([icon.width, icon.height]).toEqual([54, 54]);

  // 아이콘 그림이 실제로 읽혔다 (브라우저 모드에서는 시안의 그림)
  const loaded = await page.locator('.app-icon img').evaluateAll((imgs) => (imgs as HTMLImageElement[]).filter((img) => img.complete && img.naturalWidth > 0).length);
  expect(loaded).toBe(12);

  // 글자는 15px 이상, Pretendard
  const bad = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of document.body.querySelectorAll<HTMLElement>('*')) {
      if (![...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())) continue;
      const style = getComputedStyle(el);
      if (parseFloat(style.fontSize) < 15 || !style.fontFamily.includes('Pretendard')) out.push(`${el.tagName} ${style.fontSize} ${style.fontFamily}`);
    }
    return out;
  });
  expect(bad).toEqual([]);

  await page.screenshot({ path: `${shots}/apps.png` });
  expect(errors).toEqual([]);
});

test('빈 상태: 칸 하나와 끌어다 놓으라는 쪽지, 서랍은 내용에 맞는 높이', async ({ page }) => {
  const errors = await open(page, '?library=empty');

  await expect(page.getByTestId('count')).toHaveText('실행파일 0개');
  await expect(page.locator('.compartment')).toHaveCount(1);
  await expect(compartment(page, '자주 씀')).toBeVisible();
  await expect(page.getByText('실행파일이나 바로가기를 여기로 끌어다 놓으세요')).toBeVisible();
  // 검색창(48 + 틈 14)이 들어와 빈 서랍도 가장 낮은 높이(360)보다 높다.
  // 쪽지 그림(empty-note, 220×140)이 있으면 쪽지가 그 크기로 커져 서랍도 그만큼 높다 (docs/05-assets.md 4절).
  const hasNote = await page.evaluate(() => document.documentElement.classList.contains('has-empty-note'));
  expect((await page.locator('.drawer-body').boundingBox())!.height).toBe(hasNote ? 502 : 409);
  // 손잡이는 탭 열(96~328) 아래의 남는 자리에 줄여서 놓는다 (쪽지 그림으로 서랍이 높아지면 제 길이 140이 다 들어간다).
  const handle = (await page.locator('.drawer-handle').boundingBox())!;
  expect([handle.y, handle.height]).toEqual([40 + 300, hasNote ? 140 : 75]);

  await page.screenshot({ path: `${shots}/apps-empty.png` });
  expect(errors).toEqual([]);
});

test('서랍 높이는 내용에 맞고, 줄이 늘면 함께 늘어난다', async ({ page }) => {
  await open(page);
  const height = async () => (await page.locator('.drawer-body').boundingBox())!.height;
  const before = await height();
  expect(before).toBeGreaterThanOrEqual(360);
  // 손잡이는 탭 열(96~328) 아래에 있고 서랍을 벗어나지 않는다.
  const handle = (await page.locator('.drawer-handle').boundingBox())!;
  expect(handle.y).toBe(40 + 300);
  expect(handle.y + handle.height).toBeLessThanOrEqual(40 + before - 22);

  // 넷째 앱을 넣으면 그 칸에 줄이 하나 늘고 서랍도 그만큼 커진다.
  const box = (await compartment(page, '문서작성').boundingBox())!;
  await dropFiles(page, ['C:\\Tools\\넷째.exe'], box.x + box.width - 20, box.y + box.height - 10);
  await expect(compartment(page, '문서작성').locator('.app-tile')).toHaveCount(4);
  await expect.poll(height).toBe(before + 90);
  const sent = await calls(page, 'drawer_set_height');
  // 칸이 여럿이면 폭은 시안 그대로(760)다.
  expect(sent.at(-1)!.args).toEqual({ height: before + 90, width: 760 });
});

test('끌어다 놓기: 놓은 칸에 들어가고, 폴더 바로가기는 거절하고, 이미 있으면 흔든다', async ({ page }) => {
  const errors = await open(page);
  const target = (await compartment(page, '연수운영').boundingBox())!;

  // 실행파일과 바로가기 다섯 개를 칸의 빈 곳에 놓는다.
  const five = ['한셀.lnk', '한쇼.lnk', '메신저.lnk', '뷰어.exe', '압축.exe'].map((name) => `C:\\Users\\me\\Desktop\\${name}`);
  await dropFiles(page, five, target.x + target.width - 20, target.y + target.height - 8);
  await expect(compartment(page, '연수운영').locator('.app-tile')).toHaveCount(8);
  await expect(page.getByTestId('count')).toHaveText('실행파일 17개');
  expect((await calls(page, 'app_add_paths'))[0].args).toMatchObject({ paths: five, index: 3 });
  await expect(compartment(page, '연수운영').locator('.app-name')).toHaveText(['연수일정', '결과분석', '강사풀', '한셀', '한쇼', '메신저', '뷰어', '압축']);

  // 폴더 바로가기는 안내와 함께 거절된다.
  await dropFiles(page, ['C:\\Users\\me\\Desktop\\자료 폴더.lnk'], target.x + 40, target.y + 60);
  await expect(page.getByRole('alert')).toHaveText('앱 서랍에는 실행파일만 넣을 수 있어요');
  await expect(page.getByTestId('count')).toHaveText('실행파일 17개');
  await page.screenshot({ path: `${shots}/apps-rejected.png` });

  // 이미 있는 것을 또 놓으면 새로 만들지 않고 있던 것을 흔든다.
  await dropFiles(page, [five[3]], target.x + 40, target.y + 60);
  await expect(tile(page, '뷰어')).toHaveClass(/is-shaking/);
  await expect(page.getByRole('status').filter({ hasText: '이미 서랍에 있어요' })).toBeVisible();
  await expect(page.getByTestId('count')).toHaveText('실행파일 17개');

  // 칸 밖에 놓으면 첫 칸에 들어간다.
  await dropFiles(page, ['C:\\Tools\\밖.exe'], target.x, target.y - 60);
  await expect(compartment(page, '문서작성').locator('.app-name')).toHaveText(['한글', '엑셀', '문서합치기', '밖']);
  expect(errors).toEqual([]);
});

test('끌고 들어오면 놓일 칸을 알려 주고, 그동안 서랍이 닫히지 않게 막는다', async ({ page }) => {
  await open(page);
  const box = (await compartment(page, 'AI 도구').boundingBox())!;
  const send = (event: unknown) => page.evaluate((e) => (window as unknown as { __seolhapMock: { drop(e: unknown): void } }).__seolhapMock.drop(e), event);

  await send({ type: 'enter', paths: ['C:\\a.exe'], x: box.x + 30, y: box.y + 30 });
  await expect(compartment(page, 'AI 도구')).toHaveClass(/is-drop-target/);
  expect((await calls(page, 'drawer_hold')).at(-1)!.args).toEqual({ hold: true, why: 'drop' });

  await send({ type: 'leave' });
  await expect(compartment(page, 'AI 도구')).not.toHaveClass(/is-drop-target/);
  expect((await calls(page, 'drawer_hold')).at(-1)!.args).toEqual({ hold: false, why: 'drop' });
});

test('웹 링크 파일을 놓으면 링크 서랍에 넣을지 묻는다', async ({ page }) => {
  await open(page);
  const box = (await compartment(page, '자주 씀').boundingBox())!;
  await dropFiles(page, ['C:\\Users\\me\\Desktop\\업무포털 바로가기.url'], box.x + 30, box.y + 30);

  const dialog = page.getByRole('dialog', { name: '웹 링크예요. 링크 서랍에 넣을까요?' });
  await expect(dialog).toContainText('업무포털 바로가기');
  await dialog.getByRole('button', { name: '링크 서랍에 넣기' }).click();
  await expect(dialog).toHaveCount(0);
  expect((await calls(page, 'link_add'))[0].args).toMatchObject({ title: '업무포털 바로가기', url: expect.stringMatching(/^https:\/\//) });
  await expect(page.getByRole('status').filter({ hasText: '1개를 넣었어요' })).toBeVisible();
  await expect(page.getByTestId('count')).toHaveText('실행파일 12개');
});

test('누르면 실행하고 서랍이 닫힌다', async ({ page }) => {
  await open(page);
  await tile(page, '메모장').click();
  expect((await calls(page, 'launch_app')).map((c) => c.args)).toEqual([{ id: 'app_ywb3wk' }]);
  // "실행 후 닫기"가 기본이다.
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'closed');
});

test('대상 파일이 없으면 흐리게 표시하고, 누르면 다시 연결할지 묻는다', async ({ page }) => {
  const errors = await open(page, '?missing=app_ywb3wk');
  await expect(tile(page, '메모장')).toHaveClass(/is-missing/);
  await expect(tile(page, '계산기')).not.toHaveClass(/is-missing/);
  await page.screenshot({ path: `${shots}/apps-missing.png` });

  await tile(page, '메모장').click();
  const dialog = page.getByRole('dialog', { name: '파일을 찾을 수 없어요' });
  await expect(dialog).toContainText('다시 연결할까요?');
  expect(await calls(page, 'launch_app')).toEqual([]);
  await page.screenshot({ path: `${shots}/apps-relink.png` });

  // 파일 선택 창에서 새 위치를 고른다.
  await page.evaluate(() => ((window as unknown as { __seolhapMock: { picks: string[] } }).__seolhapMock.picks = ['D:\\Apps\\notepad.exe']));
  await dialog.getByRole('button', { name: '다시 연결' }).click();
  await expect(dialog).toHaveCount(0);
  expect((await calls(page, 'app_relink'))[0].args).toEqual({ id: 'app_ywb3wk', path: 'D:\\Apps\\notepad.exe' });
  await expect(tile(page, '메모장')).not.toHaveClass(/is-missing/);

  // 서랍은 열린 채다 (실패하거나 물어보는 동안 닫지 않는다).
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');
  expect(errors).toEqual([]);
});

test('오른쪽 클릭 메뉴: 이름 바꾸기, 다른 칸으로 옮기기, 파일 위치 열기, 지우기', async ({ page }) => {
  const errors = await open(page);

  await tile(page, '엑셀').click({ button: 'right' });
  const menu = page.getByRole('menu', { name: '엑셀' });
  await expect(menu.getByRole('menuitem')).toHaveText(['이름 바꾸기', '아이콘 바꾸기', '다른 칸으로 옮기기', '파일 위치 열기', '지우기']);
  // 메뉴가 열려 있는 동안에는 서랍이 닫히지 않게 막는다.
  expect((await calls(page, 'drawer_hold')).at(-1)!.args).toEqual({ hold: true, why: 'menu' });
  await page.screenshot({ path: `${shots}/apps-menu.png` });

  // Esc는 서랍이 아니라 메뉴를 닫는다.
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');
  expect(await calls(page, 'drawer_close')).toEqual([]);

  // 이름 바꾸기
  await tile(page, '엑셀').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '이름 바꾸기' }).click();
  const rename = page.getByRole('dialog', { name: '이름 바꾸기' });
  await expect(rename.getByRole('textbox')).toHaveValue('엑셀');
  expect((await calls(page, 'drawer_focus')).at(-1)!.args).toEqual({ focus: true });
  await page.screenshot({ path: `${shots}/apps-rename.png` });
  await rename.getByRole('textbox').fill('한셀 2024');
  await rename.getByRole('button', { name: '바꾸기' }).click();
  await expect(tile(page, '한셀 2024')).toBeVisible();
  expect((await calls(page, 'drawer_focus')).at(-1)!.args).toEqual({ focus: false });

  // 다른 칸으로 옮기기
  await tile(page, '한셀 2024').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '다른 칸으로 옮기기' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '자주 씀' }).click();
  await expect(compartment(page, '자주 씀').locator('.app-name')).toHaveText(['계산기', '화면캡처', '메모장', '한셀 2024']);

  // 파일 위치 열기
  await tile(page, '한글').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '파일 위치 열기' }).click();
  expect((await calls(page, 'reveal_in_explorer'))[0].args).toEqual({ id: 'app_gxd6nc' });

  // 지우기는 한 번 더 묻는다.
  await tile(page, '한글').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '지우기' }).click();
  const remove = page.getByRole('dialog', { name: '‘한글’을 서랍에서 지울까요?' });
  await remove.getByRole('button', { name: '그만두기' }).click();
  await expect(tile(page, '한글')).toBeVisible();
  await tile(page, '한글').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '지우기' }).click();
  await remove.getByRole('button', { name: '지우기' }).click();
  await expect(tile(page, '한글')).toHaveCount(0);
  await expect(page.getByTestId('count')).toHaveText('실행파일 11개');
  expect(errors).toEqual([]);
});

test('칸 관리: 더하기, 이름 고치기, 앱 넣기, 지우기', async ({ page }) => {
  const errors = await open(page);

  // 더하기
  await page.getByRole('button', { name: '칸 더하기' }).click();
  const add = page.getByRole('dialog', { name: '칸 더하기' });
  await expect(add.getByRole('button', { name: '더하기' })).toBeDisabled();
  await add.getByRole('textbox').fill('디자인');
  await add.getByRole('button', { name: '더하기' }).click();
  await expect(page.locator('.compartment')).toHaveCount(5);
  await expect(compartment(page, '디자인').locator('.app-tile')).toHaveCount(0);

  // 이름표를 두 번 누르면 그 자리에서 고친다.
  await compartment(page, '디자인').locator('.compartment-label').dblclick();
  const input = page.getByRole('textbox', { name: '칸 이름' });
  await expect(input).toHaveValue('디자인');
  await input.fill('그림 도구');
  await input.press('Enter');
  await expect(compartment(page, '그림 도구')).toBeVisible();
  expect((await calls(page, 'compartment_update')).at(-1)!.args).toMatchObject({ patch: { name: '그림 도구' } });

  // Esc는 고치던 것을 그만둔다.
  await compartment(page, '그림 도구').locator('.compartment-label').dblclick();
  await page.getByRole('textbox', { name: '칸 이름' }).fill('버릴 이름');
  await page.keyboard.press('Escape');
  await expect(compartment(page, '그림 도구')).toBeVisible();
  await expect(page.locator('.drawer')).toHaveAttribute('data-state', 'open');

  // "+" 단추는 파일 선택 창을 띄우고, 고른 것을 그 칸에 넣는다.
  await page.evaluate(() => ((window as unknown as { __seolhapMock: { picks: string[] } }).__seolhapMock.picks = ['C:\\Program Files\\Paint\\paint.exe']));
  await page.getByRole('button', { name: '그림 도구 칸에 앱 넣기' }).click();
  await expect(compartment(page, '그림 도구').locator('.app-name')).toHaveText(['paint']);
  expect((await calls(page, 'pick_files'))[0].args).toEqual({ what: 'apps' });

  // 앱이 든 칸을 지우면 안의 앱을 어디로 옮길지 묻는다.
  await compartment(page, '그림 도구').locator('.compartment-label').click({ button: 'right' });
  await expect(page.getByRole('menu', { name: '그림 도구 칸' }).getByRole('menuitem')).toHaveText(['이름 바꾸기', '앱 넣기', '칸 지우기']);
  await page.getByRole('menuitem', { name: '칸 지우기' }).click();
  const remove = page.getByRole('dialog', { name: '‘그림 도구’ 칸을 지워요' });
  await expect(remove).toContainText('안에 있는 앱 1개를 어디로 옮길까요?');
  await page.screenshot({ path: `${shots}/apps-remove-compartment.png` });
  await remove.getByRole('button', { name: '‘자주 씀’ 칸으로 옮기기' }).click();
  await expect(page.locator('.compartment')).toHaveCount(4);
  await expect(compartment(page, '자주 씀').locator('.app-name')).toHaveText(['계산기', '화면캡처', '메모장', 'paint']);
  expect(errors).toEqual([]);
});

test('끌어서 순서를 바꾼다: 칸 안에서, 다른 칸으로, 칸끼리', async ({ page }) => {
  const errors = await open(page);
  const center = async (name: string) => {
    const box = (await tile(page, name).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + 30 };
  };

  // 한글을 엑셀 뒤로
  let from = await center('한글');
  let to = await center('엑셀');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y, { steps: 2 });
  await page.mouse.move(to.x + 20, to.y, { steps: 5 });
  // 끄는 동안 놓일 모습을 미리 그리고, 서랍이 닫히지 않게 막는다.
  await expect(compartment(page, '문서작성').locator('.app-grid .app-name')).toHaveText(['엑셀', '한글', '문서합치기']);
  await expect(page.locator('.drag-ghost')).toBeVisible();
  expect((await calls(page, 'drawer_hold')).at(-1)!.args).toEqual({ hold: true, why: 'drag' });
  await page.screenshot({ path: `${shots}/apps-dragging.png` });
  await page.mouse.up();
  await expect(page.locator('.drag-ghost')).toHaveCount(0);
  expect((await calls(page, 'app_move')).at(-1)!.args).toEqual({ id: 'app_gxd6nc', compartmentId: 'cmp_ujzde8', index: 1 });
  await expect(compartment(page, '문서작성').locator('.app-name')).toHaveText(['엑셀', '한글', '문서합치기']);
  // 끌고 나서 놓은 것은 실행으로 치지 않는다.
  expect(await calls(page, 'launch_app')).toEqual([]);

  // 한글을 '자주 씀' 칸의 맨 앞으로
  from = await center('한글');
  to = await center('계산기');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 10, { steps: 2 });
  await page.mouse.move(to.x - 30, to.y, { steps: 8 });
  await page.mouse.up();
  expect((await calls(page, 'app_move')).at(-1)!.args).toEqual({ id: 'app_gxd6nc', compartmentId: 'cmp_0ce9uv', index: 0 });
  await expect(compartment(page, '자주 씀').locator('.app-name')).toHaveText(['한글', '계산기', '화면캡처', '메모장']);

  // 조금만 움직이면 끌기가 아니라 클릭이다 (실행한다).
  from = await center('엑셀');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 2, from.y + 2);
  await page.mouse.up();
  expect((await calls(page, 'launch_app')).map((c) => c.args)).toEqual([{ id: 'app_f10epf' }]);
  expect(errors).toEqual([]);
});

test('칸의 이름표를 끌면 칸의 순서가 바뀐다', async ({ page }) => {
  await open(page);
  const label = (await compartment(page, '자주 씀').locator('.compartment-label').boundingBox())!;
  const first = (await compartment(page, '문서작성').boundingBox())!;

  await page.mouse.move(label.x + 10, label.y + 10);
  await page.mouse.down();
  await page.mouse.move(label.x - 20, label.y - 20, { steps: 3 });
  await page.mouse.move(first.x + 40, first.y + 40, { steps: 8 });
  await expect(page.locator('.compartment-label').first()).toHaveText('자주 씀');
  await page.mouse.up();

  expect((await calls(page, 'compartment_move')).at(-1)!.args).toEqual({ id: 'cmp_0ce9uv', index: 0 });
  await expect(page.locator('.compartments .compartment-label')).toHaveText(['자주 씀', '문서작성', '연수운영', 'AI 도구']);

  // Esc로 그만두면 옮기지 않는다.
  const again = (await compartment(page, 'AI 도구').locator('.compartment-label').boundingBox())!;
  await page.mouse.move(again.x + 10, again.y + 10);
  await page.mouse.down();
  await page.mouse.move(again.x + 10, again.y - 200, { steps: 6 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.compartments .compartment-label')).toHaveText(['자주 씀', '문서작성', '연수운영', 'AI 도구']);
  expect(await calls(page, 'compartment_move')).toHaveLength(1);
});
