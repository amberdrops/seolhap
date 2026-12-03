// 검색: 걸러 내기와 순위 (docs/02-ux-spec.md 5절). 화면을 모르는 순수한 함수만 둔다.
//
// - 띄어쓰기로 나눈 낱말을 모두 포함해야 한다. 영문은 대소문자를 가리지 않는다.
// - 한글은 초성으로도, 치는 중인 글자로도 맞는다 (hangul.ts의 matchAt).
// - 순위: 이름이 검색어로 시작 > 이름 속 낱말의 시작과 일치 > 이름 중간에 포함 > 이름 밖(주소, 메모, 분류 이름)에만 포함.
//   낱말이 여럿이면 가장 낮은 낱말의 순위를 따른다. 같으면 자주 쓴 것이 앞이고, 그것도 같으면 놓인 순서다.

import { matchAt, splitClusters } from './hangul';
import type { AppItem, Category, Compartment, LinkCard } from './types';

/** 검색어의 낱말 하나. 글자(코드 포인트) 배열이다 */
export type Token = readonly string[];

export const RANK = {
  /** 이름이 검색어로 시작한다 */
  starts: 0,
  /** 이름 속 낱말의 시작과 맞는다 */
  word: 1,
  /** 이름 중간에 들어 있다 */
  inside: 2,
  /** 이름에는 없고 주소, 메모, 분류 이름에만 있다 */
  other: 3,
} as const;

/** 검색창에 적힌 글을 낱말로 나눈다. 빈 배열이면 찾는 중이 아니다 */
export function parseQuery(text: string): Token[] {
  return splitClusters(text.normalize('NFC'))
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => Array.from(word));
}

/** 견주기 좋게 다듬은 글: 소문자로 바꾼 글자들과, 글자마다 "여기서 낱말이 시작하는가" */
interface Folded {
  chars: string[];
  starts: boolean[];
}

type CharKind = 'hangul' | 'upper' | 'letter' | 'digit' | 'other';

function kindOf(ch: string): CharKind {
  if (/[ㄱ-ㆎ가-힣]/.test(ch)) return 'hangul';
  if (/\p{Lu}/u.test(ch)) return 'upper';
  if (/\p{L}/u.test(ch)) return 'letter';
  if (/\p{N}/u.test(ch)) return 'digit';
  return 'other';
}

/** 낱말의 시작인가: 글 맨 앞, 띄어쓰기나 기호 다음, 글자 종류가 바뀌는 곳 ("MS워드"의 워, "한글2022"의 2, "PowerPoint"의 둘째 P) */
function startsWord(before: string, ch: string): boolean {
  const a = kindOf(before);
  const b = kindOf(ch);
  if (b === 'other') return false;
  if (a === 'other') return true;
  if (a === b) return false;
  // "Po"처럼 대문자 다음의 소문자는 같은 낱말이다.
  return !(a === 'upper' && b === 'letter');
}

function fold(text: string): Folded {
  const raw = Array.from(text.normalize('NFC'));
  const chars = raw.map((ch) => {
    const low = ch.toLowerCase();
    // 소문자로 바꾸면 길이가 달라지는 글자가 있다. 자리가 어긋나지 않게 그런 글자는 그대로 둔다.
    return Array.from(low).length === 1 ? low : ch;
  });
  const starts = raw.map((ch, index) => (index === 0 ? kindOf(ch) !== 'other' : startsWord(raw[index - 1], ch)));
  return { chars, starts };
}

/** 이름 안에서 낱말 하나가 맞는 가장 좋은 자리의 순위. 이름에 없으면 null */
function nameRank(name: Folded, token: Token): number | null {
  if (matchAt(name.chars, 0, token)) return RANK.starts;
  let inside = false;
  for (let at = 1; at + token.length <= name.chars.length; at++) {
    if (!matchAt(name.chars, at, token)) continue;
    if (name.starts[at]) return RANK.word;
    inside = true;
  }
  return inside ? RANK.inside : null;
}

function contains(text: Folded, token: Token): boolean {
  for (let at = 0; at + token.length <= text.chars.length; at++) {
    if (matchAt(text.chars, at, token)) return true;
  }
  return false;
}

function rankFolded(tokens: readonly Token[], name: Folded, others: readonly Folded[]): number | null {
  if (tokens.length === 0) return null;
  let worst: number = RANK.starts;
  for (const token of tokens) {
    const rank = nameRank(name, token) ?? (others.some((other) => contains(other, token)) ? RANK.other : null);
    if (rank === null) return null;
    worst = Math.max(worst, rank);
  }
  return worst;
}

/**
 * 항목 하나의 순위 (작을수록 앞). 맞지 않으면 null.
 * `others`는 이름 말고 함께 찾는 글이다 (주소, 메모, 분류 이름).
 */
export function rankOf(tokens: readonly Token[], name: string, others: readonly string[] = []): number | null {
  return rankFolded(tokens, fold(name), others.map(fold));
}

/** 찾을 때 보는 주소: 스킴과 `www.`은 뺀다 (모든 주소에 들어 있어서 "h"나 "w"에 다 걸린다) */
export function searchableUrl(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/^www\./i, '');
}

export interface AppHit {
  item: AppItem;
  compartment: Compartment;
  rank: number;
}

/** 앱은 이름과 칸 이름에서 찾는다. 순위대로 돌려준다 */
export function searchApps(compartments: readonly Compartment[], tokens: readonly Token[]): AppHit[] {
  if (tokens.length === 0) return [];
  const hits: AppHit[] = [];
  for (const compartment of compartments) {
    const others = [fold(compartment.name)];
    for (const item of compartment.items) {
      const rank = rankFolded(tokens, fold(item.name), others);
      if (rank !== null) hits.push({ item, compartment, rank });
    }
  }
  // 정렬은 순서를 지키므로, 순위와 쓴 횟수가 같으면 놓인 순서대로 남는다.
  return hits.sort((a, b) => a.rank - b.rank || b.item.launchCount - a.item.launchCount);
}

export interface LinkHit {
  card: LinkCard;
  category: Category;
  rank: number;
}

/** 링크는 이름, 주소, 메모, 카테고리 이름에서 찾는다. 순위대로 돌려준다 */
export function searchLinks(categories: readonly Category[], tokens: readonly Token[]): LinkHit[] {
  if (tokens.length === 0) return [];
  const hits: LinkHit[] = [];
  for (const category of categories) {
    const name = fold(category.name);
    for (const card of category.cards) {
      const rank = rankFolded(tokens, fold(card.title), [fold(searchableUrl(card.url)), fold(card.memo), name]);
      if (rank !== null) hits.push({ card, category, rank });
    }
  }
  return hits.sort((a, b) => a.rank - b.rank || b.card.openCount - a.card.openCount);
}

/** 찾은 카드를 카테고리별로 묶는다. 카테고리는 놓인 순서, 그 안의 카드는 순위대로다 */
export function groupHits(categories: readonly Category[], hits: readonly LinkHit[]): { category: Category; cards: LinkCard[] }[] {
  const byCategory = new Map<string, LinkCard[]>();
  for (const hit of hits) {
    const cards = byCategory.get(hit.category.id);
    if (cards) cards.push(hit.card);
    else byCategory.set(hit.category.id, [hit.card]);
  }
  return categories.flatMap((category) => {
    const cards = byCategory.get(category.id);
    return cards ? [{ category, cards }] : [];
  });
}
