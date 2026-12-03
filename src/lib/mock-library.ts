// 브라우저 모드에서 library를 바꾸는 연산. 기준 구현은 src-tauri/src/library/ops.rs이고,
// 여기는 화면을 브라우저에서 만들고 확인할 수 있게 같은 규칙을 따라 한 것이다.
// 규칙은 docs/04-data-model.md 2절. 실패는 Rust와 같은 `{ code, message }`로 던진다.

import type {
  AppItem,
  AppPatch,
  Category,
  CategoryPatch,
  Compartment,
  CompartmentPatch,
  IpcError,
  IpcErrorCode,
  Library,
  LinkCard,
  LinkPatch,
} from './types';
import { hostOf, normalizeUrl, storedUrl } from './url';

export const FIRST_COMPARTMENT = '자주 씀';
export const FIRST_CATEGORY = '기본';
export const FIRST_COLOR = '#3e7a6f';

const COMPARTMENT_NAME_MAX = 20;
const APP_NAME_MAX = 40;
const CATEGORY_NAME_MAX = 20;
const CATEGORY_SHORT_MAX = 4;
const CARD_TITLE_MAX = 60;
const CARD_MEMO_MAX = 200;
const CARD_BADGE_MAX = 2;

function fail(code: IpcErrorCode, message: string, existingId?: string): never {
  const error: IpcError = existingId ? { code, message, existingId } : { code, message };
  throw error;
}

// ── 공통 ──

/** 글자 수. 한글 한 글자를 1로 센다. */
const chars = (value: string): number => [...value].length;

/** 앞뒤 공백을 떼고 글자 수를 확인한다. */
function text(value: string, min: number, max: number, what: string): string {
  const trimmed = value.trim();
  const n = chars(trimmed);
  if (n < min || n > max) {
    fail('invalid', `${what} ${min === 0 ? `${max}자까지` : `${min}~${max}자로`} 적어 주세요`);
  }
  return trimmed;
}

const clip = (value: string, max: number): string => [...value.trim()].slice(0, max).join('').trimEnd();

function insertAt<T>(list: T[], index: number | undefined, value: T): void {
  list.splice(index === undefined ? list.length : Math.max(0, Math.min(index, list.length)), 0, value);
}

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

function allIds(library: Library): Set<string> {
  const ids = new Set<string>();
  for (const c of library.apps.compartments) {
    ids.add(c.id);
    for (const item of c.items) ids.add(item.id);
  }
  for (const c of library.links.categories) {
    ids.add(c.id);
    for (const card of c.cards) ids.add(card.id);
  }
  return ids;
}

/** `<앞말>_` + 영문 소문자와 숫자 6자. 전체에서 겹치지 않게 만든다. */
function newId(prefix: string, library: Library): string {
  const taken = allIds(library);
  for (;;) {
    let id = `${prefix}_`;
    for (let i = 0; i < 6; i++) id += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)];
    if (!taken.has(id)) return id;
  }
}

export const defaultShort = (name: string): string => [...name.trim()].filter((c) => !/\s/u.test(c)).slice(0, 2).join('');
export const defaultBadge = (title: string): string => [...title.trim()].slice(0, 1).join('');

const isColor = (color: string): boolean => /^#[0-9a-fA-F]{6}$/.test(color);
const isAbsolutePath = (path: string): boolean => /^[A-Za-z]:[\\/]/.test(path) || (path.startsWith('\\\\') && chars(path) > 2);

export function emptyLibrary(now: string): Library {
  const library: Library = { schemaVersion: 1, updatedAt: now, apps: { compartments: [] }, links: { categories: [] } };
  library.apps.compartments.push({ id: newId('cmp', library), name: FIRST_COMPARTMENT, items: [] });
  library.links.categories.push({
    id: newId('cat', library),
    name: FIRST_CATEGORY,
    short: defaultShort(FIRST_CATEGORY),
    color: FIRST_COLOR,
    collapsed: true,
    sort: 'manual',
    cards: [],
  });
  return library;
}

// ── 앱 ──

function locateApp(library: Library, id: string): [compartment: Compartment, index: number] {
  for (const compartment of library.apps.compartments) {
    const index = compartment.items.findIndex((item) => item.id === id);
    if (index >= 0) return [compartment, index];
  }
  return fail('not_found', '앱을 찾지 못했어요');
}

function compartmentOf(library: Library, id: string): Compartment {
  return library.apps.compartments.find((c) => c.id === id) ?? fail('not_found', '칸을 찾지 못했어요');
}

/** 같은 앱: `target`과 `args`가 모두 같다. 경로는 대소문자를 무시한다. */
function findApp(library: Library, target: string, args: string, except?: string) {
  const wanted = target.toLowerCase();
  return library.apps.compartments
    .flatMap((c) => c.items)
    .find((item) => item.id !== except && item.target.toLowerCase() === wanted && item.args === args);
}

function checkWorkingDir(dir: string): string {
  const trimmed = dir.trim();
  if (trimmed !== '' && !isAbsolutePath(trimmed)) fail('invalid', '작업 폴더는 전체 경로로 적어 주세요');
  return trimmed;
}

export function updateApp(library: Library, id: string, patch: AppPatch): void {
  const [compartment, index] = locateApp(library, id);
  const item = compartment.items[index];
  const name = patch.name === undefined ? undefined : text(patch.name, 1, APP_NAME_MAX, '이름을');
  const workingDir = patch.workingDir === undefined ? undefined : checkWorkingDir(patch.workingDir);
  if (patch.args !== undefined) {
    const existing = findApp(library, item.target, patch.args, id);
    if (existing) fail('duplicate', '같은 앱이 이미 서랍에 있어요', existing.id);
  }
  if (name !== undefined) item.name = name;
  if (patch.args !== undefined) item.args = patch.args;
  if (workingDir !== undefined) item.workingDir = workingDir;
}

export function removeApp(library: Library, id: string): void {
  const [compartment, index] = locateApp(library, id);
  compartment.items.splice(index, 1);
}

/** 새로 넣을 앱. 놓인 파일을 해석한 결과다 */
export interface AppDraft {
  name: string;
  target: string;
  args: string;
  workingDir: string;
  icon: string | null;
}

/** 같은 앱이 이미 있으면 `duplicate`로 거절한다. 이름이 길면 잘라서 넣는다. */
export function addApp(library: Library, draft: AppDraft, compartmentId: string, index: number | undefined, now: string): AppItem {
  const compartment = compartmentOf(library, compartmentId);
  const target = draft.target.trim();
  if (!isAbsolutePath(target)) fail('invalid', '실행파일은 전체 경로여야 해요');
  const existing = findApp(library, target, draft.args);
  if (existing) fail('duplicate', '이미 서랍에 있는 앱이에요', existing.id);
  const name = clip(draft.name, APP_NAME_MAX);
  if (name === '') fail('invalid', '이름을 적어 주세요');

  const item: AppItem = {
    id: newId('app', library),
    name,
    target,
    args: draft.args,
    workingDir: checkWorkingDir(draft.workingDir),
    icon: draft.icon,
    customIcon: false,
    addedAt: now,
    lastLaunchedAt: null,
    launchCount: 0,
  };
  insertAt(compartment.items, index, item);
  return item;
}

/** 대상을 다시 연결한다 (대상 파일이 없어졌을 때). */
export function relinkApp(library: Library, id: string, target: string, args: string, workingDir: string): void {
  const [compartment, index] = locateApp(library, id);
  const trimmed = target.trim();
  if (!isAbsolutePath(trimmed)) fail('invalid', '실행파일은 전체 경로여야 해요');
  const existing = findApp(library, trimmed, args, id);
  if (existing) fail('duplicate', '같은 앱이 이미 서랍에 있어요', existing.id);
  const dir = checkWorkingDir(workingDir);
  Object.assign(compartment.items[index], { target: trimmed, args, workingDir: dir });
}

/** 아이콘 파일을 바꾼다. 전에 쓰던 파일 이름을 돌려준다 (지울 수 있게). */
export function setAppIcon(library: Library, id: string, icon: string | null, custom: boolean): string | null {
  const [compartment, index] = locateApp(library, id);
  const item = compartment.items[index];
  const before = item.icon;
  item.icon = icon;
  item.customIcon = custom && icon !== null;
  return before;
}

/** 실행했다고 적는다: 횟수를 올리고 시각을 남긴다. */
export function recordLaunch(library: Library, id: string, now: string): void {
  const [compartment, index] = locateApp(library, id);
  const item = compartment.items[index];
  item.launchCount += 1;
  item.lastLaunchedAt = now;
}

/** `index`는 옮긴 뒤의 자리다. */
export function moveApp(library: Library, id: string, compartmentId: string, index: number): void {
  const [from, at] = locateApp(library, id);
  const to = compartmentOf(library, compartmentId);
  const [item] = from.items.splice(at, 1);
  insertAt(to.items, index, item);
}

// ── 칸 ──

export function addCompartment(library: Library, name: string, index?: number): Compartment {
  const compartment: Compartment = { id: newId('cmp', library), name: text(name, 1, COMPARTMENT_NAME_MAX, '칸 이름을'), items: [] };
  insertAt(library.apps.compartments, index, compartment);
  return compartment;
}

export function updateCompartment(library: Library, id: string, patch: CompartmentPatch): void {
  const compartment = compartmentOf(library, id);
  if (patch.name !== undefined) compartment.name = text(patch.name, 1, COMPARTMENT_NAME_MAX, '칸 이름을');
}

/** 안의 앱은 `moveItemsTo` 칸의 끝으로 옮기고, null이면 함께 지운다. */
export function removeCompartment(library: Library, id: string, moveItemsTo: string | null): void {
  const removed = compartmentOf(library, id);
  if (library.apps.compartments.length === 1) fail('last_one', '마지막 칸은 지울 수 없어요');
  if (moveItemsTo === id) fail('invalid', '지우는 칸으로는 옮길 수 없어요');
  const to = moveItemsTo === null ? null : compartmentOf(library, moveItemsTo);
  library.apps.compartments = library.apps.compartments.filter((c) => c !== removed);
  to?.items.push(...removed.items);
}

export function moveCompartment(library: Library, id: string, index: number): void {
  const compartment = compartmentOf(library, id);
  const list = library.apps.compartments;
  list.splice(list.indexOf(compartment), 1);
  insertAt(list, index, compartment);
}

// ── 링크 ──

function locateCard(library: Library, id: string): [category: Category, index: number] {
  for (const category of library.links.categories) {
    const index = category.cards.findIndex((card) => card.id === id);
    if (index >= 0) return [category, index];
  }
  return fail('not_found', '카드를 찾지 못했어요');
}

function categoryOf(library: Library, id: string): Category {
  return library.links.categories.find((c) => c.id === id) ?? fail('not_found', '카테고리를 찾지 못했어요');
}

/** 같은 카드: 정규화한 주소가 같다. */
function findLink(library: Library, url: string, except?: string) {
  const wanted = normalizeUrl(url);
  if (wanted === null) return undefined;
  return library.links.categories.flatMap((c) => c.cards).find((card) => card.id !== except && normalizeUrl(card.url) === wanted);
}

function checkUrl(url: string): string {
  return storedUrl(url) ?? fail('invalid', 'http나 https로 시작하는 주소만 넣을 수 있어요');
}

/** 이름을 모르면 호스트 이름을 쓴다. 너무 긴 이름은 잘라서 넣는다. */
export function addLink(library: Library, url: string, title: string | undefined, categoryId: string, index: number | undefined, now: string): LinkCard {
  const category = categoryOf(library, categoryId);
  const stored = checkUrl(url);
  const existing = findLink(library, stored);
  if (existing) fail('duplicate', '이미 있는 주소예요', existing.id);
  const name = clip(title ?? '', CARD_TITLE_MAX) || clip(hostOf(stored) ?? '', CARD_TITLE_MAX);

  const card: LinkCard = {
    id: newId('lnk', library),
    title: name,
    url: stored,
    memo: '',
    badge: defaultBadge(name),
    icon: null,
    browser: 'default',
    pinned: false,
    addedAt: now,
    lastOpenedAt: null,
    openCount: 0,
  };
  insertAt(category.cards, index, card);
  return card;
}

/** 카드의 아이콘 파일을 바꾼다. null이면 뗀다. 전에 쓰던 파일 이름을 돌려준다 (지울 수 있게). */
export function setLinkIcon(library: Library, id: string, icon: string | null): string | null {
  const [category, index] = locateCard(library, id);
  const before = category.cards[index].icon;
  category.cards[index].icon = icon;
  return before;
}

export function updateLink(library: Library, id: string, patch: LinkPatch): void {
  const [category, index] = locateCard(library, id);
  const card = category.cards[index];
  const title = patch.title === undefined ? undefined : text(patch.title, 1, CARD_TITLE_MAX, '이름을');
  const memo = patch.memo === undefined ? undefined : text(patch.memo, 0, CARD_MEMO_MAX, '메모는');
  const badge = patch.badge === undefined ? undefined : text(patch.badge, 1, CARD_BADGE_MAX, '배지 글자는');
  const url = patch.url === undefined ? undefined : checkUrl(patch.url);
  if (url !== undefined) {
    const existing = findLink(library, url, id);
    if (existing) fail('duplicate', '이미 있는 주소예요', existing.id);
  }
  if (title !== undefined) card.title = title;
  if (url !== undefined) card.url = url;
  if (memo !== undefined) card.memo = memo;
  if (badge !== undefined) card.badge = badge;
  if (patch.browser !== undefined) card.browser = patch.browser;
  if (patch.pinned !== undefined) card.pinned = patch.pinned;
}

/** 열었다고 적는다: 횟수를 올리고 시각을 남긴다. */
export function recordOpen(library: Library, id: string, now: string): void {
  const [category, index] = locateCard(library, id);
  const card = category.cards[index];
  card.openCount += 1;
  card.lastOpenedAt = now;
}

/** 가져올 즐겨찾기 묶음 하나. 카테고리 하나가 된다 */
export interface BookmarkBundle {
  name: string;
  links: { url: string; title: string }[];
}

/**
 * 즐겨찾기 묶음을 카테고리로 가져온다 (docs/04-data-model.md 8절).
 * 같은 이름의 카테고리가 있으면 거기에 넣고, 이미 있는 주소는 건너뛴다. 넣을 것이 없는 묶음은 카테고리를 만들지 않는다.
 */
export function importBookmarks(library: Library, bundles: BookmarkBundle[], palette: string[], now: string): { added: number; skipped: number; categories: number } {
  const result = { added: 0, skipped: 0, categories: 0 };
  for (const bundle of bundles) {
    const name = clip(bundle.name, CATEGORY_NAME_MAX) || '즐겨찾기';
    let category = library.links.categories.find((c) => c.name === name);
    for (const link of bundle.links) {
      const url = storedUrl(link.url);
      if (url === null) continue;
      if (findLink(library, url)) {
        result.skipped += 1;
        continue;
      }
      if (!category) {
        category = addCategory(library, name, undefined, undefined, undefined, palette);
        result.categories += 1;
      }
      addLink(library, url, link.title, category.id, undefined, now);
      result.added += 1;
    }
  }
  return result;
}

export function removeLink(library: Library, id: string): void {
  const [category, index] = locateCard(library, id);
  category.cards.splice(index, 1);
}

/** `index`는 옮긴 뒤의 자리다. */
export function moveLink(library: Library, id: string, categoryId: string, index: number): void {
  const [from, at] = locateCard(library, id);
  const to = categoryOf(library, categoryId);
  const [card] = from.cards.splice(at, 1);
  insertAt(to.cards, index, card);
}

// ── 카테고리 ──

function checkColor(color: string): string {
  const lowered = color.trim().toLowerCase();
  if (!isColor(lowered)) fail('invalid', '색은 #rrggbb 꼴로 적어 주세요');
  return lowered;
}

/** 약칭을 주지 않으면 이름의 앞 두 글자, 색을 주지 않으면 기본 색 목록에서 차례로 준다. */
export function addCategory(
  library: Library,
  name: string,
  short: string | undefined,
  color: string | undefined,
  index: number | undefined,
  palette: string[],
): Category {
  const cleanName = text(name, 1, CATEGORY_NAME_MAX, '카테고리 이름을');
  const colors = palette.filter(isColor);
  const category: Category = {
    id: newId('cat', library),
    name: cleanName,
    short: short === undefined ? defaultShort(cleanName) : text(short, 1, CATEGORY_SHORT_MAX, '약칭을'),
    color: color === undefined ? (colors[library.links.categories.length % Math.max(colors.length, 1)] ?? FIRST_COLOR).toLowerCase() : checkColor(color),
    collapsed: true,
    sort: 'manual',
    cards: [],
  };
  insertAt(library.links.categories, index, category);
  return category;
}

export function updateCategory(library: Library, id: string, patch: CategoryPatch): void {
  const category = categoryOf(library, id);
  const name = patch.name === undefined ? undefined : text(patch.name, 1, CATEGORY_NAME_MAX, '카테고리 이름을');
  const short = patch.short === undefined ? undefined : text(patch.short, 1, CATEGORY_SHORT_MAX, '약칭을');
  const color = patch.color === undefined ? undefined : checkColor(patch.color);
  if (name !== undefined) category.name = name;
  if (short !== undefined) category.short = short;
  if (color !== undefined) category.color = color;
  if (patch.collapsed !== undefined) category.collapsed = patch.collapsed;
  if (patch.sort !== undefined) category.sort = patch.sort;
}

/** 안의 카드는 `moveCardsTo` 카테고리의 끝으로 옮기고, null이면 함께 지운다. */
export function removeCategory(library: Library, id: string, moveCardsTo: string | null): void {
  const removed = categoryOf(library, id);
  if (library.links.categories.length === 1) fail('last_one', '마지막 카테고리는 지울 수 없어요');
  if (moveCardsTo === id) fail('invalid', '지우는 카테고리로는 옮길 수 없어요');
  const to = moveCardsTo === null ? null : categoryOf(library, moveCardsTo);
  library.links.categories = library.links.categories.filter((c) => c !== removed);
  to?.cards.push(...removed.cards);
}

export function moveCategory(library: Library, id: string, index: number): void {
  const category = categoryOf(library, id);
  const list = library.links.categories;
  list.splice(list.indexOf(category), 1);
  insertAt(list, index, category);
}
