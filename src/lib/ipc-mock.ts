// 브라우저 모드용 가짜 백엔드. data-sample의 예시 데이터를 메모리에 들고
// Rust와 같은 명령 이름으로 답한다. 저장하지 않으므로 새로 고치면 처음으로 돌아간다.
//
// 주소에 `?library=broken`(백업 있음), `?library=broken-nobackup`, `?library=newer`를 붙이면
// 데이터 파일을 읽지 못했을 때의 화면을 볼 수 있다. `?library=empty`는 처음 쓰는 빈 서랍이고,
// `?missing=<앱 id>`는 그 앱의 대상 파일이 없는 것으로 친다. `?cards=100`은 마지막 카테고리에 카드를 그만큼
// 더 넣고, `?bookmarks=none`은 즐겨찾기를 가진 브라우저가 없는 것으로 친다.
//
// 파일을 다루는 명령(3단계)은 흉내만 낸다. 경로의 확장자로 가른다: `.exe`는 그대로 넣고,
// `.lnk`는 이름으로 대상 경로를 지어내며(이름에 "폴더"가 들면 폴더 바로가기로 친다),
// `.url`은 웹 링크, 나머지는 실행파일이 아닌 것으로 친다.

import librarySample from '../../data-sample/library.sample.json';
import settingsSample from '../../data-sample/settings.sample.json';
import type { Backend, Unlisten } from './ipc';
import { mockIconFile, mockIconUrl } from './mock-icons';
import * as ops from './mock-library';
import type {
  AddPathsResult,
  AnchorOption,
  AnchorState,
  AppPatch,
  BackupInfo,
  BookmarkProfile,
  BookmarkSelection,
  CategoryPatch,
  CompartmentPatch,
  DrawerKind,
  DrawerState,
  FileDropEvent,
  IpcError,
  Library,
  LibraryStatus,
  LinkPatch,
  RejectedPath,
  Settings,
} from './types';

type Handler = (payload: unknown) => void;

/** 객체는 깊이 합치고, 배열과 나머지 값은 통째로 바꾼다. */
export function mergePatch<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch as T;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    out[key] = mergePatch(out[key], value);
  }
  return out as T;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** null이 된 항목을 기본값으로 되돌린다 (Rust에서는 patch의 null이 "기본값으로"다). */
function fillNulls<T>(value: T, defaults: T): T {
  if (value === null || value === undefined) return structuredClone(defaults);
  if (!isPlainObject(value) || !isPlainObject(defaults)) return value;
  const out: Record<string, unknown> = { ...value };
  for (const key of Object.keys(defaults)) out[key] = fillNulls(out[key], defaults[key]);
  return out as T;
}

const clamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, Math.round(n)));

/** 설정을 일부만 바꾼다. 범위는 docs/04-data-model.md 3절 (기준 구현은 src-tauri/src/settings.rs). */
export function patchSettings(current: Settings, patch: unknown, defaults: Settings): Settings {
  const next = fillNulls(mergePatch(current, patch), defaults);
  next.open.dwellMs = clamp(next.open.dwellMs, 200, 1500);
  next.open.closeDelayMs = clamp(next.open.closeDelayMs, 0, 2000);
  next.tab.restThickness = clamp(next.tab.restThickness, 6, 24);
  if (!['both', 'apps', 'links'].includes(next.tab.show)) next.tab.show = defaults.tab.show;
  next.links.visiblePerCategory = clamp(next.links.visiblePerCategory, 3, 12);
  return next;
}

/** 브라우저 모드에서 부른 명령의 기록. Playwright가 `window.__seolhapMock.calls`로 읽는다. */
export interface MockCall {
  command: string;
  args: Record<string, unknown>;
}

const OPEN_MS = 220;
const CLOSE_MS = 160;

/** 지금 페이지가 서랍 창이면 그 종류. 브라우저 모드에서 서랍 페이지는 열린 채로 뜬다. */
function pageKind(): DrawerKind | null {
  if (typeof location === 'undefined') return null;
  if (location.pathname.includes('drawer-apps')) return 'apps';
  if (location.pathname.includes('drawer-links')) return 'links';
  return null;
}

/**
 * 창과 상태 명령의 흉내. 진짜 규칙은 src-tauri/src/hover.rs에 있고 거기서 테스트한다.
 * 여기서는 브라우저에서 여닫는 모습을 볼 수 있을 만큼만 따라 한다.
 * 창이 따로 없으므로 다른 서랍을 열면 그 서랍의 페이지로 옮겨 간다.
 */
function createShellMock(
  emit: (event: string, payload: unknown) => void,
  closeDelayMs: () => number,
): Record<string, (args: Record<string, unknown>) => unknown> {
  const page = pageKind();
  // 다른 서랍에서 검색어를 들고 넘어왔으면 주소에 `?search=`가 붙어 있다.
  const query = typeof location === 'undefined' ? new URLSearchParams() : new URLSearchParams(location.search);
  const handed = query.get('search');
  // `?edge=left`는 탭을 왼쪽 가장자리에 붙인 모습, `?monitors=2`는 모니터가 둘인 구성이다.
  const dual = query.get('monitors') === '2';
  const spots: AnchorState[] = dual
    ? [
        { monitor: '\\\\.\\DISPLAY1', edge: 'left' },
        { monitor: '\\\\.\\DISPLAY2', edge: 'right' },
      ]
    : [
        { monitor: '\\\\.\\DISPLAY1', edge: 'left' },
        { monitor: '\\\\.\\DISPLAY1', edge: 'right' },
      ];
  const spotLabels = dual ? ['왼쪽 모니터의 왼쪽', '오른쪽 모니터의 오른쪽'] : ['화면 왼쪽', '화면 오른쪽'];
  let spot = spots[query.get('edge') === 'left' ? 0 : 1];
  let state: DrawerState = {
    kind: page,
    state: page ? 'open' : 'closed',
    pinned: false,
    slide: true,
    tabTop: 56,
    focusSearch: page !== null && handed !== null,
    search: page ? handed : null,
    edge: spot.edge,
  };
  let tabOffset = 96;
  let inside = true;
  const holds = new Set<string>();
  let animTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const showing = () => state.state === 'opening' || state.state === 'open';

  function set(patch: Partial<DrawerState>): void {
    state = { ...state, ...patch };
    emit('drawer://state', state);
  }

  function after(ms: number, patch: Partial<DrawerState>): void {
    clearTimeout(animTimer);
    animTimer = setTimeout(() => set(patch), ms);
  }

  function close(automatic: boolean): void {
    if (!showing() || (automatic && (state.pinned || holds.size > 0))) return;
    clearTimeout(closeTimer);
    closeTimer = undefined;
    holds.clear();
    set({ state: 'closing', pinned: false, slide: true });
    after(CLOSE_MS, { state: 'closed', kind: null, focusSearch: false, search: null });
  }

  /** `search`를 주면 그 검색어를 들고 넘어간다. `focus`면 검색창에 커서를 둔다 (단축키) */
  function open(next: DrawerKind, focus: boolean, search: string | null): void {
    if (showing() && state.kind === next) return;
    if (typeof location !== 'undefined' && page !== next) {
      location.assign(`/drawer-${next}.html${search === null ? '' : `?search=${encodeURIComponent(search)}`}`);
      return;
    }
    const swap = showing();
    inside = true;
    holds.clear();
    set({ kind: next, state: swap ? 'open' : 'opening', slide: !swap, pinned: swap && state.pinned, focusSearch: focus || search !== null, search });
    if (!swap) after(OPEN_MS, { state: 'open' });
  }

  function armClose(): void {
    const leaving = showing() && !inside && !state.pinned && holds.size === 0;
    if (!leaving) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    } else {
      closeTimer ??= setTimeout(() => {
        closeTimer = undefined;
        close(true);
      }, closeDelayMs());
    }
  }

  return {
    tab_pointer: () => undefined,
    tab_get_offset: () => tabOffset,
    tab_set_offset: ({ offsetY }) => {
      tabOffset = Math.max(0, offsetY as number);
    },
    drawer_state: () => state,
    drawer_open: ({ kind, reason, search }) => open(kind as DrawerKind, reason === 'hotkey', (search as string | undefined) ?? null),
    // 전역 단축키를 누른 흉내 (명령이 아니다. `window.__seolhapMock.hotkey`로 부른다):
    // 그 서랍이 열려 있으면 닫고, 아니면 검색창에 커서를 두고 연다.
    hotkey: ({ kind }) => {
      if (showing() && state.kind === kind) close(false);
      else open(kind as DrawerKind, true, null);
    },
    drawer_close: ({ reason }) => close(reason === 'outside'),
    drawer_pointer: ({ inside: now }) => {
      inside = now as boolean;
      armClose();
    },
    drawer_hold: ({ hold, why }) => {
      if (hold && showing()) holds.add(why as string);
      else holds.delete(why as string);
      armClose();
    },
    drawer_pin: ({ pinned }) => {
      if (!showing()) return;
      set({ pinned: pinned as boolean });
      armClose();
    },
    // 창이 없으니 높이는 서랍 틀이 CSS로 맞추고, 포커스는 브라우저가 알아서 준다.
    drawer_set_height: () => undefined,
    drawer_focus: () => undefined,
    anchor_options: (): AnchorOption[] => spots.map((s, i) => ({ ...s, label: spotLabels[i], current: s === spot })),
    anchor_get: () => spot,
    anchor_set: ({ monitor, edge }) => {
      const picked = spots.find((s) => s.monitor === monitor && s.edge === edge);
      if (!picked || picked === spot) return;
      spot = picked;
      emit('anchor://changed', spot);
      set({ edge: spot.edge });
    },
    // 창이 따로 없다. 불린 것만 기록에 남는다 (`__seolhapMock.calls`).
    settings_open: () => undefined,
    data_dir_open: () => undefined,
  };
}

/** 경로의 마지막 토막에서 이름과 확장자를 가른다. */
function splitPath(path: string): { name: string; ext: string } {
  const file = path.split(/[\\/]/).pop() ?? path;
  const dot = file.lastIndexOf('.');
  return dot > 0 ? { name: file.slice(0, dot), ext: file.slice(dot + 1).toLowerCase() } : { name: file, ext: '' };
}

const REJECT_MESSAGES = {
  not_executable: '앱 서랍에는 실행파일만 넣을 수 있어요',
  link: '웹 링크는 링크 서랍에 넣어요',
  store_app: '스토어 앱 바로가기는 넣을 수 없어요',
  missing: '파일을 찾을 수 없어요',
  unreadable: '바로가기를 읽지 못했어요',
} as const;

/** 놓인 파일을 해석하는 흉내. 진짜 규칙은 src-tauri/src/apps/resolve.rs에 있다. */
function resolveMockPath(path: string): ops.AppDraft | RejectedPath {
  const { name, ext } = splitPath(path);
  const reject = (reason: RejectedPath['reason'], more: Partial<RejectedPath> = {}): RejectedPath => ({
    path,
    name,
    reason,
    message: REJECT_MESSAGES[reason],
    ...more,
  });
  if (ext === 'url') return reject('link', { url: `https://example.com/${encodeURIComponent(name)}`, title: name });
  if (ext === 'lnk') {
    if (name.includes('폴더')) return reject('not_executable');
    return { name, target: `C:\\Program Files\\${name}\\${name}.exe`, args: '', workingDir: '', icon: null };
  }
  if (['exe', 'com', 'bat', 'cmd'].includes(ext)) return { name, target: path, args: '', workingDir: '', icon: null };
  return reject('not_executable');
}

/** Rust의 시각과 같은 꼴 (초까지, UTC) */
const nowUtc = (): string => new Date().toISOString().replace(/\.\d+Z$/, 'Z');

/** 백업 파일 이름에 쓰는 이 PC의 시각: 2026-11-15T09-00-00 */
function localStamp(): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
}

const countApps = (library: Library): number => library.apps.compartments.reduce((sum, c) => sum + c.items.length, 0);
const countLinks = (library: Library): number => library.links.categories.reduce((sum, c) => sum + c.cards.length, 0);

/** 주소의 `?library=` 값. 데이터 파일을 읽지 못한 상황을 흉내 낼 때 쓴다. */
function scenario(): string | null {
  if (typeof location === 'undefined') return null;
  return new URLSearchParams(location.search).get('library');
}

interface Backup {
  info: BackupInfo;
  library: Library;
}

const bundle = (name: string, links: [title: string, url: string][]): ops.BookmarkBundle => ({ name, links: links.map(([title, url]) => ({ title, url })) });

/** 즐겨찾기 가져오기의 흉내에 쓰는 가짜 브라우저 프로필. 진짜 파일 읽기는 src-tauri/src/links/bookmarks.rs가 한다 */
const MOCK_BOOKMARK_BUNDLES: { browser: BookmarkProfile['browser']; browserName: string; profile: string; profileName: string; bundles: Record<string, ops.BookmarkBundle> }[] = [
  {
    browser: 'chrome',
    browserName: '크롬',
    profile: 'Default',
    profileName: '사용자 1',
    bundles: {
      bookmark_bar: bundle('북마크바', [
        ['Claude', 'https://claude.ai/'],
        ['나이스', 'https://neis.example.go.kr'],
        ['국가법령정보센터', 'https://law.example.go.kr/'],
        ['교육청 누리집', 'https://www.example-edu.go.kr/'],
      ]),
      'bookmark_bar/4': bundle('업무', [
        ['공문 게시판', 'https://board.example.go.kr/official'],
        ['자료 집계', 'https://stats.example.go.kr/collect'],
        ['급여 조회', 'https://pay.example.go.kr/'],
      ]),
      'bookmark_bar/4/3': bundle('업무 / 결재', [
        ['전자결재', 'https://approval.example.go.kr/'],
        ['결재 대기함', 'https://approval.example.go.kr/inbox'],
      ]),
      other: bundle('기타 북마크', [
        ['읽을거리 하나', 'https://example.org/read/1'],
        ['읽을거리 둘', 'https://example.org/read/2'],
      ]),
    },
  },
  {
    browser: 'edge',
    browserName: '엣지',
    profile: 'Default',
    profileName: '프로필 1',
    bundles: {
      bookmark_bar: bundle('즐겨찾기 모음', [
        ['K-에듀파인', 'https://edufine.example.go.kr/'],
        ['물품 관리', 'https://asset.example.go.kr/'],
      ]),
    },
  },
];

const MOCK_BOOKMARKS = MOCK_BOOKMARK_BUNDLES.map(({ bundles, ...rest }) => ({
  profile: { ...rest, groups: Object.entries(bundles).map(([key, b]) => ({ key, name: b.name, count: b.links.length })) } satisfies BookmarkProfile,
  bundles,
}));

/**
 * 데이터 명령의 흉내 (docs/03-architecture.md 4절). 규칙은 mock-library.ts에 있다.
 * 진짜 저장소(src-tauri/src/library.rs)처럼 복사본에 연산을 적용하고, 성공했을 때만 받아들여 알린다.
 */
function createDataMock(
  emit: (event: string, payload: unknown) => void,
  palette: () => string[],
  mode: string | null,
  afterLaunch: () => void,
): Record<string, (args: Record<string, unknown>) => unknown> {
  const sample = structuredClone(librarySample) as Library;
  // 예시 앱에는 시안의 그림을 아이콘으로 붙인다 (예시 파일에는 아이콘이 없다).
  for (const compartment of sample.apps.compartments) {
    for (const item of compartment.items) item.icon ??= mockIconFile(item.id);
  }
  const missing = new Set(typeof location === 'undefined' ? [] : new URLSearchParams(location.search).getAll('missing'));
  const brokenStart = mode === 'broken' || mode === 'broken-nobackup';
  const backups: Backup[] = [];
  if (mode === 'broken') {
    backups.push({
      info: { name: 'library-2026-11-29T09-00-00.json', createdAt: '2026-11-29T09:00:00', apps: countApps(sample), links: countLinks(sample) },
      library: sample,
    });
  }

  let library = brokenStart || mode === 'empty' ? ops.emptyLibrary(nowUtc()) : structuredClone(sample);
  // `?cards=100`: 마지막 카테고리에 카드를 그만큼 더 넣는다 (카드가 많을 때의 모습과 넘기기를 본다).
  const query = typeof location === 'undefined' ? new URLSearchParams() : new URLSearchParams(location.search);
  const extra = Math.min(Number(query.get('cards')) || 0, 2000);
  const lastCategory = library.links.categories[library.links.categories.length - 1];
  for (let n = 1; n <= extra; n++) {
    const name = `많은 카드 ${String(n).padStart(3, '0')}`;
    ops.addLink(library, `https://example.com/many/${n}`, name, lastCategory.id, undefined, '2026-11-20T00:00:00Z');
  }
  const bookmarksMode = query.get('bookmarks');
  let status: LibraryStatus = brokenStart
    ? { state: 'broken', brokenFile: 'library.broken-2026-11-30T10-00-00.json', backup: backups[0]?.info ?? null }
    : mode === 'newer'
      ? { state: 'newer' }
      : { state: 'ok' };

  function fail(error: IpcError): never {
    throw error;
  }

  function writable(): void {
    if (status.state === 'broken') fail({ code: 'broken', message: '데이터 파일을 읽지 못했어요. 백업에서 읽을지 먼저 정해 주세요' });
    if (status.state === 'newer') fail({ code: 'read_only', message: '더 새 버전에서 만든 데이터예요. 볼 수만 있어요' });
  }

  function backup(): BackupInfo {
    const base = `library-${localStamp()}`;
    let name = `${base}.json`;
    for (let n = 2; backups.some((b) => b.info.name === name); n++) name = `${base}-${n}.json`;
    const info: BackupInfo = { name, createdAt: name.slice(8, 18) + 'T' + name.slice(19, 27).replaceAll('-', ':'), apps: countApps(library), links: countLinks(library) };
    backups.unshift({ info, library: structuredClone(library) });
    backups.length = Math.min(backups.length, 14);
    return info;
  }

  /** `big`이면 바꾸기 직전 상태를 백업한다 (칸이나 카테고리 지우기). */
  function mutate<T>(change: (draft: Library) => T, big = false): T {
    writable();
    const draft = structuredClone(library);
    const result = change(draft);
    if (big) backup();
    draft.updatedAt = nowUtc();
    library = draft;
    emit('library://changed', library);
    return result;
  }

  function accept(next: Library): void {
    library = next;
    status = { state: 'ok' };
    emit('library://status', status);
    emit('library://changed', library);
  }

  return {
    library_get: () => library,
    library_status: () => status,
    library_start_empty: () => {
      if (status.state !== 'broken') fail({ code: 'invalid', message: '지금은 데이터 파일에 문제가 없어요' });
      accept(ops.emptyLibrary(nowUtc()));
    },

    app_add_paths: ({ paths, compartmentId, index }) => {
      writable();
      const result: AddPathsResult = { added: [], duplicates: [], rejected: [] };
      let at = index as number | undefined;
      for (const path of paths as string[]) {
        const draft = resolveMockPath(path);
        if ('reason' in draft) {
          result.rejected.push(draft);
          continue;
        }
        try {
          result.added.push(mutate((l) => ops.addApp(l, draft, compartmentId as string, at, nowUtc())));
          if (at !== undefined) at += 1;
        } catch (error) {
          const e = error as IpcError;
          if (e.code !== 'duplicate' || !e.existingId) throw error;
          result.duplicates.push({ path, existingId: e.existingId });
        }
      }
      return result;
    },
    app_update: ({ id, patch }) => mutate((l) => ops.updateApp(l, id as string, patch as AppPatch)),
    app_remove: ({ id }) => mutate((l) => ops.removeApp(l, id as string)),
    app_move: ({ id, compartmentId, index }) => mutate((l) => ops.moveApp(l, id as string, compartmentId as string, index as number)),
    app_relink: ({ id, path }) => {
      const draft = resolveMockPath(path as string);
      if ('reason' in draft) fail({ code: 'invalid', message: draft.message });
      mutate((l) => ops.relinkApp(l, id as string, draft.target, draft.args, draft.workingDir));
      missing.delete(id as string);
    },
    app_set_icon: ({ id, imagePath }) => {
      // 그림을 읽을 수 없으니 바꾼 표시만 남긴다. 되돌리면 예시 그림으로 돌아간다.
      mutate((l) => void ops.setAppIcon(l, id as string, imagePath === null ? mockIconFile(id as string) : null, false));
    },
    launch_app: ({ id }) => {
      if (missing.has(id as string)) fail({ code: 'target_missing', message: '파일을 찾을 수 없어요. 다시 연결할까요?' });
      mutate((l) => ops.recordLaunch(l, id as string, nowUtc()));
      afterLaunch();
    },
    reveal_in_explorer: ({ id }) => {
      if (!library.apps.compartments.some((c) => c.items.some((item) => item.id === id))) fail({ code: 'not_found', message: '앱을 찾지 못했어요' });
    },
    apps_missing: () => library.apps.compartments.flatMap((c) => c.items.map((item) => item.id)).filter((id) => missing.has(id)),
    icons_dir: () => '',

    compartment_add: ({ name, index }) => mutate((l) => ops.addCompartment(l, name as string, index as number | undefined)),
    compartment_update: ({ id, patch }) => mutate((l) => ops.updateCompartment(l, id as string, patch as CompartmentPatch)),
    compartment_remove: ({ id, moveItemsTo }) => mutate((l) => ops.removeCompartment(l, id as string, (moveItemsTo as string | null) ?? null), true),
    compartment_move: ({ id, index }) => mutate((l) => ops.moveCompartment(l, id as string, index as number)),

    link_add: ({ url, title, categoryId, index }) =>
      mutate((l) => ops.addLink(l, url as string, title as string | undefined, categoryId as string, index as number | undefined, nowUtc())),
    link_update: ({ id, patch }) => mutate((l) => ops.updateLink(l, id as string, patch as LinkPatch)),
    // 그림을 읽을 수 없으니 예시 그림 하나를 붙인다 (`mockIconUrl`이 그려 준다).
    link_set_icon: ({ id, imagePath }) => mutate((l) => void ops.setLinkIcon(l, id as string, imagePath === null ? null : 'app_gxd6nc.png')),
    // 브라우저의 아이콘을 읽을 수 없으니, 아이콘이 없는 카드 가운데 https 주소인 것에 예시 그림을 붙인다
    // (http 주소는 "찾지 못한" 경우로 남긴다).
    link_find_icons: ({ ids }) => {
      const wanted = ids as string[] | undefined;
      const found = library.links.categories
        .flatMap((c) => c.cards)
        .filter((card) => card.icon === null && card.url.startsWith('https://') && (!wanted || wanted.includes(card.id)));
      if (found.length > 0) mutate((l) => found.forEach((card) => void ops.setLinkIcon(l, card.id, 'app_gxd6nc.png')));
      return found.length;
    },
    link_remove: ({ id }) => mutate((l) => ops.removeLink(l, id as string)),
    link_move: ({ id, categoryId, index }) => mutate((l) => ops.moveLink(l, id as string, categoryId as string, index as number)),

    category_add: ({ name, short, color, index }) =>
      mutate((l) => ops.addCategory(l, name as string, short as string | undefined, color as string | undefined, index as number | undefined, palette())),
    category_update: ({ id, patch }) => mutate((l) => ops.updateCategory(l, id as string, patch as CategoryPatch)),
    category_remove: ({ id, moveCardsTo }) => mutate((l) => ops.removeCategory(l, id as string, (moveCardsTo as string | null) ?? null), true),
    category_move: ({ id, index }) => mutate((l) => ops.moveCategory(l, id as string, index as number)),

    // 브라우저를 띄울 수 없으니 열었다는 기록만 남긴다. 웨일은 이 PC에 없는 것으로 쳐서 기본 브라우저로 여는 길을 보인다.
    open_link: ({ id }) => {
      const card = library.links.categories.flatMap((c) => c.cards).find((c) => c.id === id) ?? fail({ code: 'not_found', message: '카드를 찾지 못했어요' });
      if (status.state === 'ok') mutate((l) => ops.recordOpen(l, id as string, nowUtc()));
      afterLaunch();
      return { fallback: card.browser === 'whale' };
    },
    bookmarks_scan: () => (bookmarksMode === 'none' ? [] : MOCK_BOOKMARKS.map((b) => b.profile)),
    bookmarks_import: ({ selections }) => {
      const bundles = (selections as BookmarkSelection[]).flatMap((selection) => {
        const found = MOCK_BOOKMARKS.find((b) => b.profile.browser === selection.browser && b.profile.profile === selection.profile);
        return selection.keys.flatMap((key) => found?.bundles[key] ?? []);
      });
      return mutate((l) => ops.importBookmarks(l, bundles, palette(), nowUtc()), true);
    },

    backup_now: () => {
      writable();
      return backup();
    },
    backup_list: () => backups.map((b) => b.info),
    backup_restore: ({ name }) => {
      const found = backups.find((b) => b.info.name === name) ?? fail({ code: 'not_found', message: '그 백업을 찾지 못했어요' });
      if (status.state === 'newer') writable();
      const restored = structuredClone(found.library);
      if (status.state === 'ok') backup();
      restored.updatedAt = nowUtc();
      accept(restored);
    },
  };
}

export function createMockBackend(): Backend {
  let settings = structuredClone(settingsSample) as Settings;
  const listeners = new Map<string, Set<Handler>>();

  function emit(event: string, payload: unknown): void {
    for (const handler of listeners.get(event) ?? []) handler(structuredClone(payload));
  }

  const shell = createShellMock(emit, () => settings.open.closeDelayMs);
  const afterLaunch = () => {
    // 고정해 둔 서랍은 실행해도 닫지 않는다 (Rust의 `launch_app`, `open_link`과 같다).
    const pinned = (shell.drawer_state({}) as DrawerState).pinned;
    if (settings.open.closeAfterLaunch && !pinned) shell.drawer_close({ reason: 'launch' });
  };
  // 파일 선택 창이 없으니, 테스트가 `window.__seolhapMock.picks`에 넣어 둔 경로를 고른 것으로 친다.
  const hooks: { picks: string[] } = { picks: [] };
  const dropHandlers = new Set<(event: FileDropEvent) => void>();
  // 전역 단축키는 브라우저에서 잡을 수 없다. `window.__seolhapMock.hotkey(kind)`가 누른 것으로 친다.
  // `?hotkeys=busy`는 다른 프로그램이 쓰고 있어 잡지 못한 것으로 친다.
  const { hotkey: pressHotkey, ...shellCommands } = shell;
  const hotkeysBusy = typeof location !== 'undefined' && new URLSearchParams(location.search).get('hotkeys') === 'busy';

  const commands: Record<string, (args: Record<string, unknown>) => unknown> = {
    hotkey_status: () => ({ apps: !hotkeysBusy, links: !hotkeysBusy }),
    settings_get: () => settings,
    settings_set: ({ patch }) => {
      settings = patchSettings(settings, patch, settingsSample as Settings);
      emit('settings://changed', settings);
      return settings;
    },
    pick_files: () => hooks.picks.splice(0),
    ...createDataMock(emit, () => settings.appearance.palette, scenario(), afterLaunch),
    ...shellCommands,
    drawer_open: (args) => {
      // 탭에 머무르거나 탭을 눌러 열 때마다 센다. 세 번 열면 안내 말풍선이 더 나오지 않는다 (Rust의 runner.rs와 같다).
      const fromTab = (args.reason === 'hover' || args.reason === 'click') && (shellCommands.drawer_state({}) as DrawerState).state === 'closed';
      if (fromTab && settings.hints.dwellHintShown < 3) {
        settings = { ...settings, hints: { dwellHintShown: settings.hints.dwellHintShown + 1 } };
        emit('settings://changed', settings);
      }
      return shellCommands.drawer_open(args);
    },
  };

  const calls: MockCall[] = [];

  const backend: Backend = {
    async invoke(command, args = {}) {
      const run = commands[command];
      if (!run) throw new Error(`mock에 없는 명령이에요: ${command}`);
      calls.push({ command, args });
      return structuredClone(run(args));
    },
    async listen(event, handler): Promise<Unlisten> {
      let set = listeners.get(event);
      if (!set) listeners.set(event, (set = new Set()));
      set.add(handler);
      return () => void set.delete(handler);
    },
    iconResolver: async () => mockIconUrl,
    async onFileDrop(handler): Promise<Unlisten> {
      dropHandlers.add(handler);
      return () => void dropHandlers.delete(handler);
    },
  };

  // 브라우저 모드에서 Playwright와 개발자 도구가 쓸 손잡이.
  if (typeof window !== 'undefined') {
    // `drop`은 탐색기에서 파일을 끌어다 놓는 흉내다 (진짜 창에서는 Tauri가 알려 준다).
    const drop = (event: FileDropEvent) => dropHandlers.forEach((handler) => handler(event));
    const hotkey = (kind: DrawerKind) => void pressHotkey({ kind });
    (window as unknown as { __seolhapMock?: unknown }).__seolhapMock = Object.assign(hooks, { calls, invoke: backend.invoke, drop, emit, hotkey });
  }
  return backend;
}
