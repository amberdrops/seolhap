import { describe, expect, it } from 'vitest';
import sample from '../../data-sample/library.sample.json';
import {
  addressFromText,
  arrayIndexFor,
  callNumber,
  cardDropTarget,
  CARD_ROW,
  categoryDropIndex,
  displayUrl,
  GUIDE_ROW,
  layoutRows,
  openedAgo,
  orderCards,
  previewCardMove,
  ROW_GAP,
  STACK_GAP,
  STACK_MIN,
  titleFromFileName,
  urlFromShortcutText,
  visibleRows,
} from './links';
import type { Category, LinkCard, Library } from './types';

const categories = (sample as Library).links.categories;

function card(id: string, more: Partial<LinkCard> = {}): LinkCard {
  return {
    id,
    title: id,
    url: `https://example.com/${id}`,
    memo: '',
    badge: id.slice(0, 1),
    icon: null,
    browser: 'default',
    pinned: false,
    addedAt: '2026-11-01T00:00:00Z',
    lastOpenedAt: null,
    openCount: 0,
    ...more,
  };
}

function category(id: string, cards: LinkCard[], more: Partial<Category> = {}): Category {
  return { id, name: id, short: id.slice(0, 2), color: '#3d6b8c', collapsed: true, sort: 'manual', cards, ...more };
}

const ids = (cards: LinkCard[]) => cards.map((c) => c.id);

describe('카드 순서', () => {
  const cards = [
    card('다', { lastOpenedAt: '2026-11-10T00:00:00Z' }),
    card('가'),
    card('나', { lastOpenedAt: '2026-11-20T00:00:00Z', pinned: true }),
    card('라', { lastOpenedAt: '2026-11-15T00:00:00Z' }),
  ];

  it('직접 정한 순서: 배열 순서 그대로, 고정한 카드만 앞으로', () => {
    expect(ids(orderCards(cards, 'manual'))).toEqual(['나', '다', '가', '라']);
  });

  it('최근에 연 순서: 연 적 없는 카드는 뒤에', () => {
    expect(ids(orderCards(cards, 'recent'))).toEqual(['나', '라', '다', '가']);
  });

  it('이름순', () => {
    expect(ids(orderCards(cards, 'name'))).toEqual(['나', '가', '다', '라']);
  });

  it('원래 배열은 바꾸지 않는다', () => {
    orderCards(cards, 'name');
    expect(ids(cards)).toEqual(['다', '가', '나', '라']);
  });

  it('분류번호는 약칭과 배열 순번이다', () => {
    expect(callNumber(categories[1], categories[1].cards[1].id)).toBe('연수-02');
  });
});

describe('줄 배치', () => {
  it('예시 데이터: 가이드 카드 3, 카드 3+3+5, 더미 하나', () => {
    const layout = layoutRows(categories, 5, 0);
    expect(layout.rows.filter((r) => r.kind === 'guide')).toHaveLength(3);
    expect(layout.rows.filter((r) => r.kind === 'card')).toHaveLength(11);
    const stacks = layout.rows.filter((r) => r.kind === 'stack');
    expect(stacks).toHaveLength(1);
    expect(stacks[0].kind === 'stack' && stacks[0].hidden).toBe(19);

    // 줄 사이는 2, 더미 위는 6
    const [first, second] = layout.rows;
    expect([first.top, first.height]).toEqual([0, GUIDE_ROW]);
    expect([second.top, second.height]).toEqual([GUIDE_ROW + ROW_GAP, CARD_ROW]);
    const stack = stacks[0];
    const before = layout.rows[layout.rows.indexOf(stack) - 1];
    expect(stack.top - (before.top + before.height)).toBe(STACK_GAP);
    expect(layout.height).toBe(stack.top + STACK_MIN);
  });

  it('카드 탭은 세 자리를 차례로 돌고, 카테고리마다 처음부터 다시 돈다', () => {
    const layout = layoutRows(categories, 5, 0);
    const slots = layout.rows.flatMap((r) => (r.kind === 'card' ? [r.slot] : []));
    expect(slots).toEqual([150, 280, 410, 150, 280, 410, 150, 280, 410, 150, 280]);
  });

  it('맨 끝의 더미는 남는 높이를 채운다', () => {
    const natural = layoutRows(categories, 5, 0).height;
    const layout = layoutRows(categories, 5, natural + 40);
    const last = layout.rows[layout.rows.length - 1];
    expect(last.height).toBe(STACK_MIN + 40);
    expect(layout.height).toBe(natural + 40);
    // 내용이 더 길면 늘이지 않는다.
    expect(layoutRows(categories, 5, natural - 100).height).toBe(natural);
  });

  it('펼친 카테고리는 전부 보이고 더미가 없다', () => {
    const open = categories.map((c) => ({ ...c, collapsed: false }));
    const layout = layoutRows(open, 5, 0);
    expect(layout.rows.filter((r) => r.kind === 'card')).toHaveLength(30);
    expect(layout.rows.some((r) => r.kind === 'stack')).toBe(false);
  });

  it('보이는 범위에 걸친 줄만 고른다', () => {
    const many = [category('큰것', Array.from({ length: 500 }, (_, i) => card(`c${i}`)), { collapsed: false })];
    const layout = layoutRows(many, 5, 600);
    expect(layout.rows).toHaveLength(501);
    const shown = visibleRows(layout.rows, 5000, 600);
    expect(shown.length).toBeLessThan(40);
    expect(shown.every((r) => r.top + r.height >= 5000 - 240 && r.top <= 5600 + 240)).toBe(true);
  });
});

describe('끌어 놓을 자리', () => {
  const data = [category('a', [card('a1'), card('a2'), card('a3')]), category('b', [card('b1')]), category('c', [])];
  const layout = layoutRows(data, 5, 0);

  it('카드: 가리키는 카테고리와 그 안의 자리', () => {
    // a의 첫 카드 줄은 44~80, 가운데는 62
    expect(cardDropTarget(layout, 50)).toEqual({ categoryId: 'a', index: 0 });
    expect(cardDropTarget(layout, 70)).toEqual({ categoryId: 'a', index: 1 });
    expect(cardDropTarget(layout, layout.blocks[0].bottom - 1)).toEqual({ categoryId: 'a', index: 3 });
    expect(cardDropTarget(layout, layout.blocks[1].top + 10)).toEqual({ categoryId: 'b', index: 0 });
    // 빈 카테고리와 목록 아래
    expect(cardDropTarget(layout, layout.blocks[2].top + 10)).toEqual({ categoryId: 'c', index: 0 });
    expect(cardDropTarget(layout, 99999)).toEqual({ categoryId: 'c', index: 0 });
  });

  it('가이드 카드: 나머지 카테고리 사이의 자리', () => {
    expect(categoryDropIndex(layout, 0)).toBe(0);
    expect(categoryDropIndex(layout, layout.blocks[0].bottom)).toBe(1);
    expect(categoryDropIndex(layout, 99999)).toBe(3);
  });

  it('보이는 자리를 배열 자리로 바꾼다', () => {
    const mixed = category('m', [card('x'), card('p', { pinned: true }), card('y')]);
    // 보이는 순서는 p, x, y
    expect(arrayIndexFor(mixed, 0)).toBe(1);
    expect(arrayIndexFor(mixed, 1)).toBe(0);
    expect(arrayIndexFor(mixed, 2)).toBe(2);
    expect(arrayIndexFor(mixed, 3)).toBe(3);
    expect(arrayIndexFor({ ...mixed, sort: 'name' }, 0)).toBe(3);
  });

  it('미리 그리기: 다른 카테고리로, 같은 카테고리 안에서', () => {
    const moved = previewCardMove(data, 'a1', 'b', 1);
    expect(ids(moved[0].cards)).toEqual(['a2', 'a3']);
    expect(ids(moved[1].cards)).toEqual(['b1', 'a1']);
    expect(ids(previewCardMove(data, 'a1', 'a', 2)[0].cards)).toEqual(['a2', 'a3', 'a1']);
    expect(previewCardMove(data, '없음', 'a', 0)).toBe(data);
    // 건드리지 않은 카테고리는 같은 객체다.
    expect(moved[2]).toBe(data[2]);
  });
});

describe('표시용 글', () => {
  const now = new Date('2026-11-30T12:00:00Z');

  it('마지막으로 연 때', () => {
    expect(openedAgo(null, now)).toBe('아직 연 적 없어요');
    expect(openedAgo('2026-11-30T11:59:40Z', now)).toBe('방금 열었어요');
    expect(openedAgo('2026-11-30T11:15:00Z', now)).toBe('45분 전에 열었어요');
    expect(openedAgo('2026-11-30T07:00:00Z', now)).toBe('5시간 전에 열었어요');
    expect(openedAgo('2026-11-27T12:00:00Z', now)).toBe('3일 전에 열었어요');
    expect(openedAgo('2026-08-01T12:00:00Z', now)).toBe('4달 전에 열었어요');
    expect(openedAgo('2024-11-01T12:00:00Z', now)).toBe('2년 전에 열었어요');
    expect(openedAgo('엉뚱한 값', now)).toBe('아직 연 적 없어요');
  });

  it('주소는 스킴을 떼고, 길면 가운데를 줄인다', () => {
    expect(displayUrl('https://forms.google.com/')).toBe('forms.google.com');
    const long = displayUrl('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit#gid=0');
    expect([...long]).toHaveLength(38);
    expect(long.startsWith('docs.google.com/')).toBe(true);
    expect(long).toContain('…');
    expect(long.endsWith('edit#gid=0')).toBe(true);
  });
});

describe('붙여넣은 글에서 주소 찾기', () => {
  it('http, https 주소', () => {
    expect(addressFromText('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(addressFromText('  HTTP://Example.com  ')).toBe('http://Example.com');
    expect(addressFromText('회의 자료는 여기 https://example.com/doc 에 있어요')).toBe('https://example.com/doc');
    expect(addressFromText('<https://example.com/x>')).toBe('https://example.com/x');
  });

  it('스킴 없는 주소 한 낱말이면 https를 붙인다', () => {
    expect(addressFromText('example.com')).toBe('https://example.com');
    expect(addressFromText('example.go.kr/portal?x=1')).toBe('https://example.go.kr/portal?x=1');
    expect(addressFromText('example.com:8080/x')).toBe('https://example.com:8080/x');
    expect(addressFromText('localhost:3000')).toBe('https://localhost:3000');
    expect(addressFromText('한글.kr')).toBe('https://한글.kr');
  });

  it('주소가 아닌 것은 받지 않는다', () => {
    for (const text of ['', '   ', '안녕하세요', '회의록 초안', 'javascript:alert(1)', 'file:///C:/x.txt', 'mailto:a@example.com', 'a@example.com', '1.5', 'example.com 참고', 'C:\\Users\\x.txt', 'chrome://settings']) {
      expect(addressFromText(text), text).toBeNull();
    }
  });
});

describe('끌어 온 것에서 제목과 주소 얻기', () => {
  it('파일 이름에서 확장자를 뗀다', () => {
    expect(titleFromFileName('업무포털.url')).toBe('업무포털');
    expect(titleFromFileName('v1.2 배포 안내.website')).toBe('v1.2 배포 안내');
    expect(titleFromFileName('확장자 없음')).toBe('확장자 없음');
  });

  it('.url 파일의 주소를 읽는다', () => {
    expect(urlFromShortcutText('[InternetShortcut]\r\nURL=https://example.com/a\r\nIconIndex=0\r\n')).toBe('https://example.com/a');
    expect(urlFromShortcutText('\ufeff[{000214A0-0000-0000-C000-000000000046}]\nProp3=19,2\n[InternetShortcut]\nIDList=\nurl = http://example.com\n')).toBe('http://example.com');
    expect(urlFromShortcutText('[Other]\nURL=https://example.com\n')).toBeNull();
    expect(urlFromShortcutText('[InternetShortcut]\nURL=file:///C:/x\n')).toBeNull();
    expect(urlFromShortcutText('그냥 글')).toBeNull();
  });
});
