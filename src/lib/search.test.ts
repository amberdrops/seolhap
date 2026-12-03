import { describe, expect, it } from 'vitest';
import librarySample from '../../data-sample/library.sample.json';
import { groupHits, parseQuery, RANK, rankOf, searchableUrl, searchApps, searchLinks } from './search';
import type { AppItem, Category, Compartment, Library, LinkCard } from './types';

const rank = (query: string, name: string, others: string[] = []) => rankOf(parseQuery(query), name, others);

let seq = 0;
const app = (name: string, launchCount = 0): AppItem => ({
  id: `app_${++seq}`,
  name,
  target: `C:\\apps\\${seq}.exe`,
  args: '',
  workingDir: '',
  icon: null,
  customIcon: false,
  addedAt: '2026-11-01T00:00:00Z',
  lastLaunchedAt: null,
  launchCount,
});
const compartment = (name: string, items: AppItem[]): Compartment => ({ id: `cmp_${++seq}`, name, items });
const card = (title: string, more: Partial<LinkCard> = {}): LinkCard => ({
  id: `lnk_${++seq}`,
  title,
  url: `https://example.com/${seq}`,
  memo: '',
  badge: title[0] ?? '',
  icon: null,
  browser: 'default',
  pinned: false,
  addedAt: '2026-11-01T00:00:00Z',
  lastOpenedAt: null,
  openCount: 0,
  ...more,
});
const category = (name: string, cards: LinkCard[]): Category => ({ id: `cat_${++seq}`, name, short: name.slice(0, 2), color: '#3e7a6f', collapsed: true, sort: 'manual', cards });

const appNames = (compartments: Compartment[], query: string) => searchApps(compartments, parseQuery(query)).map((hit) => hit.item.name);
const cardTitles = (categories: Category[], query: string) => searchLinks(categories, parseQuery(query)).map((hit) => hit.card.title);

describe('검색어 나누기', () => {
  it('띄어쓰기로 나누고 소문자로 바꾼다', () => {
    expect(parseQuery('  Claude  AI ').map((t) => t.join(''))).toEqual(['claude', 'ai']);
    expect(parseQuery('   ')).toEqual([]);
    expect(parseQuery('')).toEqual([]);
  });

  it('따로 적힌 겹받침 자모는 펴서 초성으로 본다', () => {
    expect(parseQuery('ㄳ').map((t) => t.join(''))).toEqual(['ㄱㅅ']);
  });
});

describe('맞는지', () => {
  it('"ㅎㅇㄹ"로 "회의록"이 나온다 (완료 기준)', () => {
    expect(rank('ㅎㅇㄹ', '회의록')).toBe(RANK.starts);
    expect(rank('ㅎㅇㄹ', '주간 회의록')).toBe(RANK.word);
    expect(rank('ㅎㅇㄹ', '회의')).toBeNull();
  });

  it('"회ㅇ록"으로도 "회의록"이 나온다 (완료 기준)', () => {
    expect(rank('회ㅇ록', '회의록')).toBe(RANK.starts);
    expect(rank('회ㅇ록', '2026 회의록 모음')).toBe(RANK.word);
    expect(rank('회ㅁ록', '회의록')).toBeNull();
  });

  it('영문은 대소문자를 가리지 않는다', () => {
    expect(rank('claude', 'Claude')).toBe(RANK.starts);
    expect(rank('CLAUDE', 'claude')).toBe(RANK.starts);
    expect(rank('GaiHub', 'gaihub.net')).toBe(RANK.starts);
  });

  it('띄어쓰기로 나눈 낱말을 모두 포함해야 한다', () => {
    expect(rank('참고 07', '참고 자료 07')).not.toBeNull();
    expect(rank('07 참고', '참고 자료 07')).not.toBeNull();
    expect(rank('참고 99', '참고 자료 07')).toBeNull();
    // 한 낱말은 이름에, 다른 낱말은 메모에 있어도 된다.
    expect(rank('참고 통계', '참고 자료 07', ['example.com', '통계 자료'])).toBe(RANK.other);
  });

  it('빈 검색어는 아무것도 찾지 않는다', () => {
    expect(rank('', '회의록')).toBeNull();
    expect(rank('   ', '회의록')).toBeNull();
  });
});

describe('순위 규칙', () => {
  it('이름이 검색어로 시작하면 가장 앞이다', () => {
    expect(rank('회의', '회의록')).toBe(RANK.starts);
    expect(rank('k-에듀', 'K-에듀파인')).toBe(RANK.starts);
  });

  it('이름 속 낱말의 시작과 맞으면 그다음이다', () => {
    expect(rank('회의', '주간 회의록')).toBe(RANK.word);
    // 기호 다음, 글자 종류가 바뀌는 곳, 소문자 다음의 대문자도 낱말의 시작이다.
    expect(rank('에듀', 'K-에듀파인')).toBe(RANK.word);
    expect(rank('net', 'gaihub.net')).toBe(RANK.word);
    expect(rank('워드', 'MS워드')).toBe(RANK.word);
    expect(rank('2022', '한글2022')).toBe(RANK.word);
    expect(rank('point', 'PowerPoint')).toBe(RANK.word);
    expect(rank('ㄷㄱ', 'AI 도구')).toBe(RANK.word);
  });

  it('이름 중간에 들어 있으면 그다음이다', () => {
    expect(rank('의록', '회의록')).toBe(RANK.inside);
    expect(rank('laud', 'Claude')).toBe(RANK.inside);
    expect(rank('ower', 'PowerPoint')).toBe(RANK.inside);
    expect(rank('ㅇㄹ', '회의록')).toBe(RANK.inside);
  });

  it('이름에 없고 주소나 메모, 분류 이름에만 있으면 맨 뒤다', () => {
    expect(rank('neis', '나이스', ['neis.example.go.kr', '', '업무 시스템'])).toBe(RANK.other);
    expect(rank('결재', '업무포털', ['portal.example.go.kr', '전자결재는 여기서', '업무 시스템'])).toBe(RANK.other);
    expect(rank('시스템', '나이스', ['neis.example.go.kr', '', '업무 시스템'])).toBe(RANK.other);
    expect(rank('없는말', '나이스', ['neis.example.go.kr', '', '업무 시스템'])).toBeNull();
  });

  it('한 이름에서 여러 자리에 맞으면 가장 좋은 자리를 친다', () => {
    // "자료"는 가운데 낱말의 시작이고, "자"는 "참고 자료"에서 낱말의 시작과도 맞는다.
    expect(rank('자', '자료 자료')).toBe(RANK.starts);
    expect(rank('료', '무료 자료')).toBe(RANK.inside);
    expect(rank('a', 'banana Apple')).toBe(RANK.word);
  });

  it('낱말이 여럿이면 가장 낮은 낱말의 순위를 따른다', () => {
    expect(rank('참고 자료', '참고 자료 07')).toBe(RANK.word);
    expect(rank('참고 료', '참고 자료 07')).toBe(RANK.inside);
    expect(rank('참고 example', '참고 자료 07', ['example.com/a'])).toBe(RANK.other);
  });

  it('네 순위가 차례대로 놓인다', () => {
    const compartments = [
      compartment('회의 도구', [app('메모장'), app('옛회의'), app('주간 회의'), app('회의록')]),
      compartment('그 밖', [app('계산기')]),
    ];
    // 이름이 검색어로 시작 > 낱말의 시작 > 중간에 포함 > 칸 이름에만 포함. "계산기"는 어디에도 없다.
    expect(appNames(compartments, '회의')).toEqual(['회의록', '주간 회의', '옛회의', '메모장']);
    expect(searchApps(compartments, parseQuery('회의')).map((hit) => hit.rank)).toEqual([RANK.starts, RANK.word, RANK.inside, RANK.other]);
  });

  it('순위가 같으면 자주 쓴 것이 앞이다', () => {
    const compartments = [compartment('문서', [app('한글 2018', 2), app('한글 2022', 30), app('한글 뷰어', 7)])];
    expect(appNames(compartments, '한글')).toEqual(['한글 2022', '한글 뷰어', '한글 2018']);

    const categories = [category('자료', [card('참고 하나', { openCount: 1 }), card('참고 둘', { openCount: 9 })])];
    expect(cardTitles(categories, '참고')).toEqual(['참고 둘', '참고 하나']);
  });

  it('순위가 먼저고 쓴 횟수는 그다음이다', () => {
    const compartments = [compartment('문서', [app('새 한글', 100), app('한글', 1)])];
    expect(appNames(compartments, '한글')).toEqual(['한글', '새 한글']);
  });

  it('순위도 쓴 횟수도 같으면 놓인 순서대로다', () => {
    const compartments = [compartment('가', [app('메모 셋'), app('메모 하나')]), compartment('나', [app('메모 둘')])];
    expect(appNames(compartments, '메모')).toEqual(['메모 셋', '메모 하나', '메모 둘']);
  });
});

describe('앱 찾기', () => {
  it('이름과 칸 이름에서 찾는다', () => {
    const compartments = [compartment('문서작성', [app('한글'), app('엑셀'), app('문서합치기')]), compartment('자주 씀', [app('계산기')])];
    expect(appNames(compartments, '문서')).toEqual(['문서합치기', '한글', '엑셀']);
    expect(appNames(compartments, 'ㄱㅅㄱ')).toEqual(['계산기']);
    expect(appNames(compartments, '없는앱')).toEqual([]);
  });

  it('어느 칸의 앱인지 함께 돌려준다', () => {
    const compartments = [compartment('문서작성', [app('한글')]), compartment('자주 씀', [app('계산기')])];
    const [hit] = searchApps(compartments, parseQuery('계산'));
    expect(hit.compartment.name).toBe('자주 씀');
  });
});

describe('링크 찾기', () => {
  const categories = [
    category('업무 시스템', [
      card('업무포털', { url: 'https://portal.example.go.kr/', memo: '아침마다 여는 곳' }),
      card('나이스', { url: 'https://www.neis.example.go.kr/main' }),
    ]),
    category('연수 운영', [card('구글 설문', { url: 'https://forms.example.com/', memo: '만족도 조사' })]),
  ];

  it('이름, 주소, 메모, 카테고리 이름에서 찾는다', () => {
    expect(cardTitles(categories, '나이스')).toEqual(['나이스']);
    expect(cardTitles(categories, 'portal')).toEqual(['업무포털']);
    expect(cardTitles(categories, '만족도')).toEqual(['구글 설문']);
    expect(cardTitles(categories, '연수')).toEqual(['구글 설문']);
    expect(cardTitles(categories, 'ㅇㅁㅍㅌ')).toEqual(['업무포털']);
  });

  it('스킴과 www.은 찾을 때 보지 않는다', () => {
    expect(searchableUrl('https://www.neis.example.go.kr/main')).toBe('neis.example.go.kr/main');
    expect(searchableUrl('HTTP://Example.com')).toBe('Example.com');
    expect(cardTitles(categories, 'https')).toEqual([]);
    expect(cardTitles(categories, 'www')).toEqual([]);
    expect(cardTitles(categories, 'neis')).toEqual(['나이스']);
  });

  it('찾은 카드를 카테고리별로 묶는다', () => {
    const hits = searchLinks(categories, parseQuery('example'));
    const groups = groupHits(categories, hits);
    expect(groups.map((g) => [g.category.name, g.cards.map((c) => c.title)])).toEqual([
      ['업무 시스템', ['업무포털', '나이스']],
      ['연수 운영', ['구글 설문']],
    ]);
    expect(groupHits(categories, [])).toEqual([]);
  });
});

describe('예시 데이터', () => {
  const library = librarySample as Library;

  it('초성으로 앱과 카드를 찾는다', () => {
    expect(appNames(library.apps.compartments, 'ㅎㄱ')).toEqual(['한글']);
    expect(appNames(library.apps.compartments, 'ㅁㅁㅈ')).toEqual(['메모장']);
    expect(cardTitles(library.links.categories, 'ㄴㅇㅅ')).toEqual(['나이스']);
  });

  it('두 서랍 모두에 있는 이름은 양쪽에서 나온다', () => {
    expect(appNames(library.apps.compartments, 'claude')).toEqual(['Claude']);
    expect(cardTitles(library.links.categories, 'claude')).toContain('Claude');
  });
});
