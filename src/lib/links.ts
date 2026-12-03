// 링크 서랍의 계산: 카드 순서, 줄 배치, 끌어 놓을 자리, 표시용 글, 붙여넣은 글에서 주소 찾기.
// 화면을 모르는 순수한 함수만 둔다 (docs/02-ux-spec.md 4절). 그리는 일은 src/drawer-links/가 한다.

import type { Category, CategorySort, LinkCard } from './types';
import { storedUrl } from './url';

// ── 순서 ──

/** 카테고리 안에서 화면에 놓이는 순서. 고정한 카드는 늘 맨 앞이다. */
export function orderCards(cards: LinkCard[], sort: CategorySort): LinkCard[] {
  const at = new Map(cards.map((card, index) => [card.id, index]));
  const manual = (a: LinkCard, b: LinkCard) => at.get(a.id)! - at.get(b.id)!;
  const compare =
    sort === 'recent'
      ? // 최근에 연 것부터. 연 적 없는 카드는 뒤에 직접 정한 순서대로 둔다.
        (a: LinkCard, b: LinkCard) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? '') || manual(a, b)
      : sort === 'name'
        ? (a: LinkCard, b: LinkCard) => a.title.localeCompare(b.title, 'ko') || manual(a, b)
        : manual;
  return [...cards].sort((a, b) => Number(b.pinned) - Number(a.pinned) || compare(a, b));
}

/** 분류번호: 카테고리 약칭과 카테고리 안 순번 (예: 연수-02). 저장하지 않고 그릴 때 만든다 */
export function callNumber(category: Category, cardId: string): string {
  const index = category.cards.findIndex((card) => card.id === cardId);
  return `${category.short}-${String(index + 1).padStart(2, '0')}`;
}

// ── 줄 배치 ──
// 치수는 reference/mockup.html의 "링크 서랍"과 docs/02-ux-spec.md 4절.

export const GUIDE_ROW = 42;
export const CARD_ROW = 36;
/** 줄 사이 */
export const ROW_GAP = 2;
/** 더미 위의 틈과 더미의 가장 낮은 높이. 검색창이 들어와 목록이 596으로 낮아져도 예시(가이드 3, 카드 11, 더미 1)가
    한 화면에 놓이는 높이다 (알약 모양 글 35가 들어간다) */
export const STACK_GAP = 6;
export const STACK_MIN = 42;
/** 카드 탭의 가로 자리 (목록 안쪽 왼쪽에서). 차례로 돈다 */
export const SLOTS = [150, 280, 410] as const;

interface RowBase {
  key: string;
  top: number;
  height: number;
  category: Category;
}

export type Row =
  | (RowBase & { kind: 'guide' })
  | (RowBase & { kind: 'card'; card: LinkCard; slot: number })
  /** 접힌 카테고리의 나머지 카드. `hidden`장이 겹쳐 있다 */
  | (RowBase & { kind: 'stack'; hidden: number })
  /** 찾는 동안 맞지 않아 내려간 카드 전부. 어느 카테고리의 것도 아니다 */
  | { kind: 'rest'; key: string; top: number; height: number; hidden: number };

/** 카테고리 하나가 차지하는 세로 범위 */
export interface Block {
  categoryId: string;
  top: number;
  bottom: number;
}

export interface Layout {
  rows: Row[];
  blocks: Block[];
  /** 전체 높이 */
  height: number;
}

/**
 * 가이드 카드, 카드, 더미를 위에서 아래로 한 줄씩 놓는다.
 * 접힌 카테고리는 카드를 `visiblePer`장까지만 보이고 나머지는 더미로 그린다.
 * 내용이 `viewport`보다 낮고 맨 끝이 더미면 더미가 남는 높이를 채운다 (시안).
 */
export function layoutRows(categories: Category[], visiblePer: number, viewport: number): Layout {
  const rows: Row[] = [];
  const blocks: Block[] = [];
  let y = 0;
  /** 다음 줄의 위쪽 자리를 잡는다 */
  const place = (height: number, gap: number): number => {
    const top = rows.length === 0 ? 0 : y + gap;
    y = top + height;
    return top;
  };

  for (const category of categories) {
    const top = place(GUIDE_ROW, ROW_GAP);
    rows.push({ kind: 'guide', key: category.id, top, height: GUIDE_ROW, category });
    const cards = orderCards(category.cards, category.sort);
    const shown = category.collapsed ? cards.slice(0, visiblePer) : cards;
    shown.forEach((card, index) => {
      rows.push({ kind: 'card', key: card.id, top: place(CARD_ROW, ROW_GAP), height: CARD_ROW, category, card, slot: SLOTS[index % SLOTS.length] });
    });
    const hidden = cards.length - shown.length;
    if (hidden > 0) rows.push({ kind: 'stack', key: `${category.id}:stack`, top: place(STACK_MIN, STACK_GAP), height: STACK_MIN, category, hidden });
    blocks.push({ categoryId: category.id, top, bottom: y });
  }

  const last = rows[rows.length - 1];
  if (last?.kind === 'stack' && y < viewport) {
    last.height += viewport - y;
    blocks[blocks.length - 1].bottom = viewport;
    y = viewport;
  }
  return { rows, blocks, height: y };
}

/**
 * 찾는 동안의 배치 (docs/02-ux-spec.md 5절 "맞는 카드만 위로 올라오고 나머지는 더미로 내려간다").
 * 맞는 카드가 있는 카테고리만 가이드 카드와 함께 위에 놓고, 맞지 않은 카드 `rest`장은 맨 아래 더미 하나로 모은다.
 * `groups`의 카드는 놓을 순서대로 온다 (순위대로). `lead`는 맨 위에 비워 둘 높이다 (맞는 것이 없다는 쪽지 자리).
 */
export function layoutSearch(groups: { category: Category; cards: LinkCard[] }[], rest: number, viewport: number, lead = 0): Layout {
  const rows: Row[] = [];
  const blocks: Block[] = [];
  let y = lead;
  const place = (height: number, gap: number): number => {
    const top = rows.length === 0 ? lead : y + gap;
    y = top + height;
    return top;
  };

  for (const { category, cards } of groups) {
    const top = place(GUIDE_ROW, ROW_GAP);
    rows.push({ kind: 'guide', key: category.id, top, height: GUIDE_ROW, category });
    cards.forEach((card, index) => {
      rows.push({ kind: 'card', key: card.id, top: place(CARD_ROW, ROW_GAP), height: CARD_ROW, category, card, slot: SLOTS[index % SLOTS.length] });
    });
    blocks.push({ categoryId: category.id, top, bottom: y });
  }

  if (rest > 0) {
    const top = place(STACK_MIN, STACK_GAP);
    // 더미는 남는 높이를 채운다.
    const height = Math.max(STACK_MIN, viewport - top);
    rows.push({ kind: 'rest', key: 'rest', top, height, hidden: rest });
    y = top + height;
  }
  return { rows, blocks, height: y };
}

/** 보이는 범위(위아래로 `overscan`만큼 더)에 걸친 줄만 고른다. 카드가 많을 때 보이는 부분만 그리려고 쓴다 */
export function visibleRows(rows: Row[], scrollTop: number, viewport: number, overscan = 240): Row[] {
  const from = scrollTop - overscan;
  const to = scrollTop + viewport + overscan;
  return rows.filter((row) => row.top + row.height >= from && row.top <= to);
}

// ── 끌어서 순서 바꾸기 ──
// 자리는 끌고 있는 것을 뺀 나머지의 배치에서 찾는다. 그래야 미리 그린 모습에 따라 자리가 흔들리지 않는다.

/** 가이드 카드를 끌 때: 나머지 카테고리 사이에서 들어갈 자리 (0~길이) */
export function categoryDropIndex(layout: Layout, y: number): number {
  const at = layout.blocks.findIndex((block) => y < (block.top + block.bottom) / 2);
  return at < 0 ? layout.blocks.length : at;
}

/** 카드를 끌 때: 들어갈 카테고리와 그 안에서 보이는 순서로 센 자리 */
export function cardDropTarget(layout: Layout, y: number): { categoryId: string; index: number } | null {
  const block = layout.blocks.find((b) => y < b.bottom) ?? layout.blocks[layout.blocks.length - 1];
  if (!block) return null;
  const cards = layout.rows.filter((row) => row.kind === 'card' && row.category.id === block.categoryId);
  const index = cards.filter((row) => row.top + row.height / 2 < y).length;
  return { categoryId: block.categoryId, index };
}

/**
 * 보이는 순서로 센 자리를 저장된 배열의 자리로 바꾼다 (`link_move`의 index).
 * `category`는 끌고 있는 카드를 뺀 것이다. 정렬이 직접 정한 순서가 아니면 끝에 넣는다 (순서는 정렬이 정한다).
 */
export function arrayIndexFor(category: Category, displayIndex: number): number {
  if (category.sort !== 'manual') return category.cards.length;
  const next = orderCards(category.cards, category.sort)[displayIndex];
  return next ? category.cards.indexOf(next) : category.cards.length;
}

/** 끄는 동안 "놓으면 이렇게 된다"를 그릴 데이터 */
export function previewCardMove(categories: Category[], cardId: string, categoryId: string, displayIndex: number): Category[] {
  const card = categories.flatMap((c) => c.cards).find((c) => c.id === cardId);
  if (!card || !categories.some((c) => c.id === categoryId)) return categories;
  return categories.map((category) => {
    const rest = category.cards.filter((c) => c.id !== cardId);
    if (category.id !== categoryId) return rest.length === category.cards.length ? category : { ...category, cards: rest };
    const without = { ...category, cards: rest };
    const cards = [...rest];
    cards.splice(arrayIndexFor(without, displayIndex), 0, card);
    return { ...category, cards };
  });
}

// ── 표시용 글 ──

/** 마지막으로 연 때를 지금과 견줘 말로 적는다. `at`은 ISO 시각이거나 null */
export function openedAgo(at: string | null, now: Date = new Date()): string {
  if (!at) return '아직 연 적 없어요';
  const minutes = Math.floor((now.getTime() - new Date(at).getTime()) / 60000);
  if (!Number.isFinite(minutes)) return '아직 연 적 없어요';
  if (minutes < 1) return '방금 열었어요';
  if (minutes < 60) return `${minutes}분 전에 열었어요`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간 전에 열었어요`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}일 전에 열었어요`;
  if (days < 365) return `${Math.floor(days / 30)}달 전에 열었어요`;
  return `${Math.floor(days / 365)}년 전에 열었어요`;
}

/** 카드 앞면에 보일 주소: 스킴과 끝의 `/`를 떼고, 길면 가운데를 줄인다 */
export function displayUrl(url: string, max = 38): string {
  const plain = url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
  const chars = [...plain];
  if (chars.length <= max) return plain;
  const head = Math.ceil((max - 1) * 0.6);
  const tail = max - 1 - head;
  return `${chars.slice(0, head).join('')}…${chars.slice(chars.length - tail).join('')}`;
}

// ── 넣기 ──

/** 스킴 없이 적은 주소로 볼 수 있는 꼴: 점으로 나뉜 이름과 글자로 된 끝 토막, 또는 localhost.
    `:` 뒤에는 포트 숫자만 올 수 있어서 `javascript:…`, `mailto:…` 같은 것은 맞지 않는다 */
const BARE_HOST = /^(localhost|([a-z0-9¡-￿-]+\.)+[a-z¡-￿]{2,})(:\d+)?([/?#]\S*)?$/i;

/**
 * 붙여넣은 글에서 주소를 찾는다. 없으면 null.
 * - `http://`, `https://`로 시작하는 낱말이 있으면 첫 번째 것.
 * - 글 전체가 스킴 없는 주소 한 낱말이면(`example.com/a`) 앞에 `https://`를 붙인다.
 * - 다른 스킴(`javascript:`, `file:` 등)은 받지 않는다.
 */
export function addressFromText(text: string): string | null {
  const words = text
    .trim()
    .split(/\s+/)
    .slice(0, 50)
    .map((word) => word.replace(/^[<("'‘“]+|[>)"'’”,]+$/g, ''));
  for (const word of words) {
    if (!/^https?:\/\//i.test(word)) continue;
    const url = storedUrl(word);
    if (url) return url;
  }
  const [only] = words;
  if (words.length === 1 && only && BARE_HOST.test(only)) return storedUrl(`https://${only}`);
  return null;
}

/** 브라우저가 끌 때 넘겨주는 파일 이름(`제목.url`)에서 제목을 얻는다 */
export function titleFromFileName(name: string): string {
  return name.replace(/\.[A-Za-z0-9]{1,8}$/, '').trim();
}

/** `.url` 파일(INI 형식)의 `[InternetShortcut]` 아래 `URL=` 값. 웹 주소일 때만 돌려준다 */
export function urlFromShortcutText(text: string): string | null {
  let inSection = false;
  for (const raw of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) inSection = line.toLowerCase() === '[internetshortcut]';
    else if (inSection && /^url\s*=/i.test(line)) return storedUrl(line.slice(line.indexOf('=') + 1));
  }
  return null;
}
