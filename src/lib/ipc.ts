// Rust와 이야기하는 하나뿐인 통로.
// Tauri 안에서는 진짜 invoke/listen을, 브라우저(npm run dev, Playwright)에서는
// data-sample을 읽는 mock을 쓴다. 화면 코드는 어느 쪽인지 몰라도 된다.
//
// 명령과 이벤트 이름은 docs/03-architecture.md 4절의 표를 따른다.
// 명령을 새로 만들면 여기 Commands에 먼저 적고, Rust와 mock 양쪽에 구현한다.

import type {
  AddPathsResult,
  AnchorOption,
  AnchorState,
  AppPatch,
  BackupInfo,
  BookmarkProfile,
  BookmarkSelection,
  Category,
  CategoryPatch,
  CloseReason,
  Compartment,
  CompartmentPatch,
  DrawerKind,
  DrawerState,
  Edge,
  FileDropEvent,
  HotkeyStatus,
  ImportResult,
  IpcError,
  Library,
  LibraryStatus,
  LinkCard,
  LinkPatch,
  OpenLinkResult,
  OpenReason,
  PickWhat,
  Settings,
  TabVisibility,
} from './types';

export interface Commands {
  settings_get: { args: undefined; result: Settings };
  /** 일부만 바꾼다. 범위를 벗어난 값은 당겨서 받고, null은 기본값으로 되돌린다. */
  settings_set: { args: { patch: DeepPartial<Settings> }; result: Settings };

  // 데이터. 바뀐 내용은 `library://changed`로 온다. 실패하면 IpcError로 거절된다.
  library_get: { args: undefined; result: Library };
  library_status: { args: undefined; result: LibraryStatus };
  /** 데이터 파일이 깨져 있을 때 빈 서랍으로 시작한다. */
  library_start_empty: { args: undefined; result: void };
  /** 놓인 파일들을 해석해 칸에 넣는다. 바로가기는 대상을 풀고 아이콘을 뽑는다. */
  app_add_paths: { args: { paths: string[]; compartmentId: string; index?: number }; result: AddPathsResult };
  app_update: { args: { id: string; patch: AppPatch }; result: void };
  app_remove: { args: { id: string }; result: void };
  /** `index`는 옮긴 뒤의 자리다. */
  app_move: { args: { id: string; compartmentId: string; index: number }; result: void };
  /** 대상을 다시 연결한다. `path`는 실행파일이나 바로가기다. 아이콘도 다시 뽑는다 (바꿔 둔 아이콘은 그대로). */
  app_relink: { args: { id: string; path: string }; result: void };
  /** 아이콘을 그림 파일로 바꾼다. null이면 원래 아이콘으로 되돌린다. */
  app_set_icon: { args: { id: string; imagePath: string | null }; result: void };
  /** 실행하고 사용 기록을 올린다. 대상 파일이 없으면 `target_missing`으로 거절된다. */
  launch_app: { args: { id: string }; result: void };
  /** 탐색기에서 파일 위치를 연다. */
  reveal_in_explorer: { args: { id: string }; result: void };
  /** 대상 파일이 없는 앱의 id들 */
  apps_missing: { args: undefined; result: string[] };
  /** 파일 선택 창을 띄운다. 고르지 않고 닫으면 빈 배열이다. */
  pick_files: { args: { what: PickWhat }; result: string[] };
  /** 아이콘 파일이 있는 폴더. 화면 코드는 `iconResolver`를 쓴다. */
  icons_dir: { args: undefined; result: string };
  compartment_add: { args: { name: string; index?: number }; result: Compartment };
  compartment_update: { args: { id: string; patch: CompartmentPatch }; result: void };
  /** 안의 앱은 `moveItemsTo` 칸으로 옮기고, null이면 함께 지운다. */
  compartment_remove: { args: { id: string; moveItemsTo: string | null }; result: void };
  compartment_move: { args: { id: string; index: number }; result: void };
  /** 이름을 주지 않으면 호스트 이름을 쓴다. 이미 있는 주소면 `duplicate`로 거절된다. */
  link_add: { args: { url: string; title?: string; categoryId: string; index?: number }; result: LinkCard };
  link_update: { args: { id: string; patch: LinkPatch }; result: void };
  link_remove: { args: { id: string }; result: void };
  link_move: { args: { id: string; categoryId: string; index: number }; result: void };
  /** 카드의 아이콘을 그림 파일로 바꾼다. null이면 아이콘을 떼고 첫 글자 배지로 돌아간다. */
  link_set_icon: { args: { id: string; imagePath: string | null }; result: void };
  /** 아이콘이 없는 카드에 브라우저가 저장해 둔 사이트 아이콘을 찾아 붙인다 (ids가 없으면 모든 카드). 붙인 수를 돌려준다. */
  link_find_icons: { args: { ids?: string[] }; result: number };
  /** 약칭을 주지 않으면 이름의 앞 두 글자, 색을 주지 않으면 기본 색 목록에서 차례로 준다. */
  category_add: { args: { name: string; short?: string; color?: string; index?: number }; result: Category };
  category_update: { args: { id: string; patch: CategoryPatch }; result: void };
  category_remove: { args: { id: string; moveCardsTo: string | null }; result: void };
  category_move: { args: { id: string; index: number }; result: void };
  /** 카드의 주소를 기본 브라우저나 카드에 지정한 브라우저로 열고 사용 기록을 올린다. */
  open_link: { args: { id: string }; result: OpenLinkResult };
  /** 크롬·엣지·웨일에서 찾은 즐겨찾기 묶음 목록 */
  bookmarks_scan: { args: undefined; result: BookmarkProfile[] };
  /** 고른 묶음을 카테고리로 가져온다. 이미 있는 주소는 건너뛴다. 가져오기 직전 상태를 백업한다. */
  bookmarks_import: { args: { selections: BookmarkSelection[] }; result: ImportResult };
  backup_now: { args: undefined; result: BackupInfo };
  /** 최근 것부터 */
  backup_list: { args: undefined; result: BackupInfo[] };
  backup_restore: { args: { name: string }; result: void };

  // 창과 상태
  tab_pointer: { args: { tab: DrawerKind; phase: 'enter' | 'leave' }; result: void };
  tab_get_offset: { args: undefined; result: number };
  tab_set_offset: { args: { offsetY: number }; result: void };
  /** `search`를 주면 그 검색어를 들고 넘어가 검색창에 커서를 둔다 ("링크 서랍에 3건 있어요") */
  drawer_open: { args: { kind: DrawerKind; reason: OpenReason; search?: string }; result: void };
  drawer_close: { args: { reason: CloseReason }; result: void };
  drawer_pointer: { args: { inside: boolean }; result: void };
  drawer_hold: { args: { hold: boolean; why: string }; result: void };
  drawer_pin: { args: { pinned: boolean }; result: void };
  /** 서랍 창이 뜨자마자 부른다. 지금 상태를 받고, 그릴 준비가 됐음을 알린다. */
  drawer_state: { args: undefined; result: DrawerState };
  /** 앱 서랍이 내용에 맞는 높이(논리 픽셀)를 알린다. Rust가 최소·최대 안으로 당겨 창 높이를 맞춘다. */
  drawer_set_height: { args: { height: number; width?: number }; result: void };
  /** 글자를 입력하려고 서랍 창에 포커스를 가져오거나, 쓰던 창에 돌려준다. */
  drawer_focus: { args: { focus: boolean }; result: void };
  /** 전역 단축키가 잡혀 있는가 */
  hotkey_status: { args: undefined; result: HotkeyStatus };

  // 자리, 설정 창, 데이터 폴더 (6단계)
  /** 지금 탭을 둘 수 있는 자리들. 다른 모니터와 맞닿지 않은 가장자리만 나온다 */
  anchor_options: { args: undefined; result: AnchorOption[] };
  /** 탭이 붙어 있는 자리. 모니터를 아직 읽지 못했으면 null */
  anchor_get: { args: undefined; result: AnchorState | null };
  /** 탭을 붙일 자리를 바꾼다. 지금 모니터 구성의 자리로 기억한다 */
  anchor_set: { args: { monitor: string; edge: Edge }; result: void };
  /** 설정 창을 연다. 이미 열려 있으면 앞으로 가져온다 */
  settings_open: { args: undefined; result: void };
  /** 데이터 폴더를 탐색기로 연다 */
  data_dir_open: { args: undefined; result: void };
}

export interface Events {
  'library://changed': Library;
  'library://status': LibraryStatus;
  'settings://changed': Settings;
  'drawer://state': DrawerState;
  'tab://visibility': TabVisibility;
  /** 메뉴나 편집 창이 열려 있을 때 Esc가 눌렸다 (서랍을 닫지 않고 그것부터 닫는다) */
  'drawer://esc': null;
  /** 링크 서랍 위에서 Ctrl+V가 눌렸다. `text`는 클립보드의 글이다 (서랍 창은 포커스가 없어 Rust가 대신 읽는다) */
  'links://paste': { text: string };
  /** 전역 단축키를 잡거나 놓았다 (시작할 때, 설정에서 조합을 바꿨을 때) */
  'hotkeys://status': HotkeyStatus;
  /** 탭이 붙은 자리가 바뀌었다 (설정에서 골랐거나 모니터 구성이 바뀌었다) */
  'anchor://changed': AnchorState;
}

export type DeepPartial<T> = T extends object ? { [K in keyof T]?: DeepPartial<T[K]> | null } : T;

/** 데이터 명령이 거절한 값인가. Rust와 mock 모두 `{ code, message }`로 거절한다. */
export function isIpcError(error: unknown): error is IpcError {
  return typeof error === 'object' && error !== null && typeof (error as IpcError).code === 'string' && typeof (error as IpcError).message === 'string';
}

export type Unlisten = () => void;

/** `icons/` 폴더 안의 파일 이름을 그림 주소로 바꾼다. 그릴 것이 없으면 null */
export type IconResolver = (file: string) => string | null;

export interface Backend {
  invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
  listen(event: string, handler: (payload: unknown) => void): Promise<Unlisten>;
  iconResolver?(): Promise<IconResolver>;
  /** 이 창에 파일을 끌어다 놓는 것을 듣는다 (앱 서랍 창) */
  onFileDrop?(handler: (event: FileDropEvent) => void): Promise<Unlisten>;
}

/** Tauri 창 안에서 돌고 있는가. 브라우저 모드에서는 false다. */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

let backend: Promise<Backend> | undefined;

function loadBackend(): Promise<Backend> {
  backend ??= isTauri() ? loadTauri() : import('./ipc-mock').then((m) => m.createMockBackend());
  return backend;
}

async function loadTauri(): Promise<Backend> {
  const [core, event] = await Promise.all([import('@tauri-apps/api/core'), import('@tauri-apps/api/event')]);
  let resolver: Promise<IconResolver> | undefined;
  return {
    invoke: (command, args) => core.invoke(command, args),
    listen: (name, handler) => event.listen(name, (e) => handler(e.payload)),
    // 아이콘은 데이터 폴더의 icons/에 있고 asset 프로토콜로 읽는다 (docs/03-architecture.md 8절).
    // 파일 이름은 영문 소문자·숫자·밑줄뿐이라 주소 끝에 그대로 붙여도 된다.
    iconResolver: () =>
      (resolver ??= core.invoke<string>('icons_dir').then((dir) => {
        const base = core.convertFileSrc(`${dir}\\`);
        return (file: string) => base + file;
      })),
    onFileDrop: async (handler) => {
      const { getCurrentWebview } = await import('@tauri-apps/api/webview');
      // 좌표는 물리 픽셀로 온다. 화면 코드가 쓰는 CSS 픽셀로 바꾼다.
      const css = (p: { x: number; y: number }) => ({ x: p.x / window.devicePixelRatio, y: p.y / window.devicePixelRatio });
      return getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (payload.type === 'leave') handler({ type: 'leave' });
        else if (payload.type === 'over') handler({ type: 'over', ...css(payload.position) });
        else handler({ type: payload.type, paths: payload.paths, ...css(payload.position) });
      });
    },
  };
}

type ArgsOf<K extends keyof Commands> = Commands[K]['args'] extends undefined ? [] : [args: Commands[K]['args']];

export async function invoke<K extends keyof Commands>(command: K, ...args: ArgsOf<K>): Promise<Commands[K]['result']> {
  const b = await loadBackend();
  return b.invoke(command, args[0] as Record<string, unknown> | undefined) as Promise<Commands[K]['result']>;
}

export async function listen<K extends keyof Events>(event: K, handler: (payload: Events[K]) => void): Promise<Unlisten> {
  const b = await loadBackend();
  return b.listen(event, handler as (payload: unknown) => void);
}

const NO_ICONS: IconResolver = () => null;

export async function iconResolver(): Promise<IconResolver> {
  const b = await loadBackend();
  return b.iconResolver ? b.iconResolver() : NO_ICONS;
}

export async function onFileDrop(handler: (event: FileDropEvent) => void): Promise<Unlisten> {
  const b = await loadBackend();
  return b.onFileDrop ? b.onFileDrop(handler) : () => undefined;
}

/** 테스트에서 backend를 바꿔 끼울 때 쓴다. */
export function setBackendForTest(b: Backend | undefined): void {
  backend = b ? Promise.resolve(b) : undefined;
}
