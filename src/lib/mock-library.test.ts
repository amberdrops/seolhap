import { describe, expect, it } from 'vitest';
import librarySample from '../../data-sample/library.sample.json';
import * as ops from './mock-library';
import type { IpcError, Library } from './types';

// 브라우저 모드의 연산이 Rust(src-tauri/src/library/ops.rs)와 같은 규칙을 따르는지 본다.
// 같은 상황을 Rust 쪽 테스트도 확인한다.

const NOW = '2026-11-30T01:00:00Z';
const sample = (): Library => structuredClone(librarySample) as Library;

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as IpcError).code;
  }
  return 'ok';
}

const appNames = (library: Library, c: number) => library.apps.compartments[c].items.map((i) => i.name);
const cardTitles = (library: Library, c: number) => library.links.categories[c].cards.map((k) => k.title);
const countLinks = (library: Library) => library.links.categories.reduce((sum, c) => sum + c.cards.length, 0);
const countApps = (library: Library) => library.apps.compartments.reduce((sum, c) => sum + c.items.length, 0);

describe('링크', () => {
  it('정규화한 주소가 같으면 같은 카드다', () => {
    const library = sample();
    const category = library.links.categories[1].id;
    const portal = library.links.categories[0].cards[0].id;

    for (const same of ['https://portal.example.go.kr', 'https://PORTAL.example.go.kr/', 'HTTPS://portal.example.go.kr/#main', '  https://portal.example.go.kr/  ']) {
      let caught: IpcError | undefined;
      try {
        ops.addLink(library, same, '또', category, undefined, NOW);
      } catch (error) {
        caught = error as IpcError;
      }
      expect(caught, same).toMatchObject({ code: 'duplicate', existingId: portal });
    }
    expect(countLinks(library)).toBe(30);

    ops.addLink(library, 'https://portal.example.go.kr/notice', undefined, category, undefined, NOW);
    ops.addLink(library, 'https://portal.example.go.kr/?tab=2', undefined, category, undefined, NOW);
    expect(countLinks(library)).toBe(32);
  });

  it('카드를 추가하면 주소는 입력한 그대로 저장하고 기본값을 채운다', () => {
    const library = sample();
    const category = library.links.categories[0].id;

    const card = ops.addLink(library, ' https://Docs.Example.com/Guide/#intro ', '  안내서  ', category, 0, NOW);
    expect(card).toMatchObject({ url: 'https://Docs.Example.com/Guide/#intro', title: '안내서', badge: '안', browser: 'default', addedAt: NOW, openCount: 0 });
    expect(card.id).toMatch(/^lnk_[a-z0-9]{6}$/);
    expect(cardTitles(library, 0)[0]).toBe('안내서');

    expect(ops.addLink(library, 'https://News.Example.kr/today', undefined, category, undefined, NOW)).toMatchObject({ title: 'news.example.kr', badge: 'n' });
    expect(ops.addLink(library, 'https://blank.example.kr/', '   ', category, undefined, NOW).title).toBe('blank.example.kr');
    expect([...ops.addLink(library, 'https://long.example.kr/', '가'.repeat(80), category, undefined, NOW).title]).toHaveLength(60);
  });

  it('http와 https가 아닌 주소는 받지 않는다', () => {
    const library = sample();
    const category = library.links.categories[0].id;
    for (const bad of ['javascript:alert(1)', 'file:///C:/a.html', 'chrome://settings', 'example.com', 'ftp://example.com', '']) {
      expect(codeOf(() => ops.addLink(library, bad, undefined, category, undefined, NOW)), bad).toBe('invalid');
    }
    expect(codeOf(() => ops.addLink(library, 'https://ok.example.com', undefined, 'cat_nosuch', undefined, NOW))).toBe('not_found');
  });

  it('카드를 고치고 옮기고 지운다', () => {
    const library = sample();
    const portal = library.links.categories[0].cards[0].id;
    const edufine = library.links.categories[0].cards[1].url;
    const second = library.links.categories[1].id;

    ops.updateLink(library, portal, { title: '포털', memo: '  메모  ', badge: '포', browser: 'whale', url: 'https://portal.example.go.kr/main' });
    expect(library.links.categories[0].cards[0]).toMatchObject({ title: '포털', memo: '메모', badge: '포', browser: 'whale', openCount: 120 });
    expect(codeOf(() => ops.updateLink(library, portal, { url: edufine.replace('edufine', 'EDUFINE') }))).toBe('duplicate');
    expect(codeOf(() => ops.updateLink(library, portal, { url: 'mailto:a@example.com' }))).toBe('invalid');
    expect(codeOf(() => ops.updateLink(library, portal, { url: 'https://portal.example.go.kr/main/' }))).toBe('ok');
    expect(codeOf(() => ops.updateLink(library, portal, { memo: '가'.repeat(201) }))).toBe('invalid');
    expect(codeOf(() => ops.updateLink(library, portal, { memo: '' }))).toBe('ok');

    ops.moveLink(library, portal, second, 1);
    expect(cardTitles(library, 0)).toEqual(['K-에듀파인', '나이스']);
    expect(cardTitles(library, 1)).toEqual(['연수원 누리집', '포털', '구글 설문', '강사 섭외 시트']);

    ops.removeLink(library, portal);
    expect(countLinks(library)).toBe(29);
    expect(codeOf(() => ops.removeLink(library, portal))).toBe('not_found');
  });
});

describe('카테고리', () => {
  it('추가하면 약칭과 색의 기본값을 준다', () => {
    const library = sample();
    const palette = ['#3E7A6F', '#3d6b8c', '#44617a', '#6b5a8c'];

    expect(ops.addCategory(library, '참고 자료', undefined, undefined, undefined, palette)).toMatchObject({ short: '참고', color: '#6b5a8c', collapsed: true, sort: 'manual' });
    expect(ops.addCategory(library, '뉴스', undefined, undefined, undefined, palette).color).toBe('#3e7a6f');
    const custom = ops.addCategory(library, '개인', '나', '#AABBCC', 0, palette);
    expect(custom).toMatchObject({ short: '나', color: '#aabbcc' });
    expect(library.links.categories[0].id).toBe(custom.id);
    expect(ops.addCategory(library, '빈 목록', undefined, undefined, undefined, []).color).toBe(ops.FIRST_COLOR);

    expect(codeOf(() => ops.addCategory(library, '색', undefined, 'red', undefined, palette))).toBe('invalid');
    expect(codeOf(() => ops.addCategory(library, '약칭', '다섯글자예', undefined, undefined, palette))).toBe('invalid');
  });

  it('고치고 옮기고 지운다. 마지막 하나는 지울 수 없다', () => {
    const library = sample();
    const [first, second] = library.links.categories.map((c) => c.id);

    ops.updateCategory(library, first, { name: '업무', short: '일', color: '#112233', collapsed: false, sort: 'name' });
    expect(library.links.categories[0]).toMatchObject({ name: '업무', short: '일', color: '#112233', collapsed: false, sort: 'name' });

    ops.moveCategory(library, first, 2);
    expect(library.links.categories[2].id).toBe(first);

    ops.removeCategory(library, first, second);
    expect(cardTitles(library, 0)).toEqual(['연수원 누리집', '구글 설문', '강사 섭외 시트', '업무포털', 'K-에듀파인', '나이스']);
    expect(countLinks(library)).toBe(30);

    const empty = ops.emptyLibrary(NOW);
    expect(codeOf(() => ops.removeCategory(empty, empty.links.categories[0].id, null))).toBe('last_one');
    expect(codeOf(() => ops.removeCompartment(empty, empty.apps.compartments[0].id, null))).toBe('last_one');
  });
});

describe('앱과 칸', () => {
  it('앱 이름을 바꾸고, 인자를 바꿔 중복이 되면 거절한다', () => {
    const library = sample();
    const calc = library.apps.compartments[3].items[0];
    // 같은 대상에 인자만 다른 항목을 하나 만들어 둔다 (경로의 대소문자는 무시한다).
    library.apps.compartments[0].items.push({ ...calc, id: 'app_zzzzzz', name: '계산기 공학용', target: calc.target.toUpperCase(), args: '/s' });

    ops.updateApp(library, calc.id, { name: ' 셈틀 ' });
    expect(library.apps.compartments[3].items[0].name).toBe('셈틀');
    expect(codeOf(() => ops.updateApp(library, calc.id, { args: '/s' }))).toBe('duplicate');
    expect(codeOf(() => ops.updateApp(library, calc.id, { args: '/S' }))).toBe('ok');
    expect(codeOf(() => ops.updateApp(library, calc.id, { name: '  ' }))).toBe('invalid');
    expect(codeOf(() => ops.updateApp(library, calc.id, { workingDir: 'relative' }))).toBe('invalid');
    expect(codeOf(() => ops.updateApp(library, 'app_nosuch', {}))).toBe('not_found');
  });

  it('앱을 옮기고 지운다', () => {
    const library = sample();
    const hwp = library.apps.compartments[0].items[0].id;
    const [first, second] = library.apps.compartments.map((c) => c.id);

    ops.moveApp(library, hwp, first, 2);
    expect(appNames(library, 0)).toEqual(['엑셀', '문서합치기', '한글']);
    ops.moveApp(library, hwp, second, 1);
    expect(appNames(library, 1)).toEqual(['연수일정', '한글', '결과분석', '강사풀']);
    ops.moveApp(library, hwp, first, 99);
    expect(appNames(library, 0)).toEqual(['엑셀', '문서합치기', '한글']);

    ops.removeApp(library, hwp);
    expect(countApps(library)).toBe(11);
  });

  it('칸을 추가하고 고치고 옮기고 지운다', () => {
    const library = sample();
    const added = ops.addCompartment(library, ' 새 칸 ', 0);
    expect(added.name).toBe('새 칸');
    expect(added.id).toMatch(/^cmp_[a-z0-9]{6}$/);
    ops.updateCompartment(library, added.id, { name: '도구' });
    ops.moveCompartment(library, added.id, 99);
    expect(library.apps.compartments.at(-1)?.name).toBe('도구');
    expect(codeOf(() => ops.addCompartment(library, ''))).toBe('invalid');
    expect(codeOf(() => ops.addCompartment(library, '가'.repeat(21)))).toBe('invalid');

    const [first, second, third] = library.apps.compartments.map((c) => c.id);
    ops.removeCompartment(library, first, second);
    expect(appNames(library, 0)).toEqual(['연수일정', '결과분석', '강사풀', '한글', '엑셀', '문서합치기']);
    ops.removeCompartment(library, third, null);
    expect(countApps(library)).toBe(9);
    expect(codeOf(() => ops.removeCompartment(library, second, second))).toBe('invalid');
    expect(codeOf(() => ops.removeCompartment(library, second, 'cmp_nosuch'))).toBe('not_found');
  });

  it('빈 서랍은 "자주 씀" 칸 하나와 "기본" 가이드 카드 하나다', () => {
    const empty = ops.emptyLibrary(NOW);
    expect(empty.apps.compartments.map((c) => c.name)).toEqual(['자주 씀']);
    expect(empty.links.categories.map((c) => [c.name, c.short, c.color])).toEqual([['기본', '기본', '#3e7a6f']]);
  });
});

describe('앱 넣기와 다시 연결 (3단계)', () => {
  const draft = (target: string, name = '새 앱'): ops.AppDraft => ({ name, target, args: '', workingDir: '', icon: null });

  it('넣으면 칸의 그 자리에 들어가고 사용 기록은 비어 있다', () => {
    const library = sample();
    const compartment = library.apps.compartments[0];
    const item = ops.addApp(library, draft('C:\\Tools\\new.exe'), compartment.id, 1, NOW);

    expect(item.id).toMatch(/^app_[a-z0-9]{6}$/);
    expect(appNames(library, 0)).toEqual(['한글', '새 앱', '엑셀', '문서합치기']);
    expect(item).toMatchObject({ customIcon: false, addedAt: NOW, lastLaunchedAt: null, launchCount: 0 });
  });

  it('대상과 인자가 같으면 같은 앱이다. 경로의 대소문자는 가리지 않는다', () => {
    const library = sample();
    const [compartment] = library.apps.compartments;
    const existing = compartment.items[0];

    let caught: IpcError | undefined;
    try {
      ops.addApp(library, draft(existing.target.toUpperCase()), compartment.id, undefined, NOW);
    } catch (error) {
      caught = error as IpcError;
    }
    expect(caught).toMatchObject({ code: 'duplicate', existingId: existing.id });

    // 인자가 다르면 다른 앱이다.
    ops.addApp(library, { ...draft(existing.target), args: '/safe' }, compartment.id, undefined, NOW);
    expect(countApps(library)).toBe(13);
  });

  it('전체 경로가 아니거나 이름이 비면 넣지 않고, 긴 이름은 40자로 자른다', () => {
    const library = sample();
    const id = library.apps.compartments[0].id;
    expect(codeOf(() => ops.addApp(library, draft('new.exe'), id, undefined, NOW))).toBe('invalid');
    expect(codeOf(() => ops.addApp(library, draft('C:\\a.exe', '   '), id, undefined, NOW))).toBe('invalid');
    expect(codeOf(() => ops.addApp(library, draft('C:\\a.exe'), 'cmp_nowhere', undefined, NOW))).toBe('not_found');
    expect(ops.addApp(library, draft('C:\\long.exe', '가'.repeat(50)), id, undefined, NOW).name).toBe('가'.repeat(40));
  });

  it('다시 연결하면 대상만 바뀌고 이름과 사용 기록은 남는다', () => {
    const library = sample();
    const item = library.apps.compartments[0].items[0];
    const launched = item.launchCount;
    ops.recordLaunch(library, item.id, NOW);
    ops.relinkApp(library, item.id, 'D:\\Moved\\Hwp.exe', '', '');

    expect(item).toMatchObject({ name: '한글', target: 'D:\\Moved\\Hwp.exe', launchCount: launched + 1, lastLaunchedAt: NOW });
    // 이미 있는 다른 앱의 대상으로는 연결하지 않는다.
    const other = library.apps.compartments[0].items[1];
    expect(codeOf(() => ops.relinkApp(library, item.id, other.target, other.args, ''))).toBe('duplicate');
  });

  it('아이콘을 바꾸면 전에 쓰던 파일 이름을 돌려준다', () => {
    const library = sample();
    const item = library.apps.compartments[0].items[0];
    expect(ops.setAppIcon(library, item.id, 'custom_abc123.png', true)).toBeNull();
    expect(item).toMatchObject({ icon: 'custom_abc123.png', customIcon: true });
    expect(ops.setAppIcon(library, item.id, 'app_def456.png', false)).toBe('custom_abc123.png');
    expect(item).toMatchObject({ icon: 'app_def456.png', customIcon: false });
  });

  it('실행하면 횟수가 오르고 시각이 남는다', () => {
    const library = sample();
    const item = library.apps.compartments[3].items[0];
    const launched = item.launchCount;
    ops.recordLaunch(library, item.id, NOW);
    ops.recordLaunch(library, item.id, '2026-11-30T02:00:00Z');
    expect(item).toMatchObject({ launchCount: launched + 2, lastLaunchedAt: '2026-11-30T02:00:00Z' });
    expect(codeOf(() => ops.recordLaunch(library, 'app_nowhere', NOW))).toBe('not_found');
  });
});
