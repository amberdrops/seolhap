// 저장 데이터의 형식. 기준은 docs/04-data-model.md와 schema/*.json이다.

export type DrawerKind = 'apps' | 'links';

/** 서랍의 열림·닫힘 상태 (src-tauri/src/hover.rs의 Phase) */
export type DrawerPhase = 'closed' | 'opening' | 'open' | 'closing';
export type OpenReason = 'hover' | 'click' | 'hotkey' | 'tray';
export type CloseReason = 'esc' | 'outside' | 'tab' | 'launch' | 'hotkey' | 'tray';

/** `drawer://state` 이벤트와 `drawer_state` 명령의 내용 */
export interface DrawerState {
  /** 열려 있는 서랍. 닫혀 있으면 null */
  kind: DrawerKind | null;
  state: DrawerPhase;
  pinned: boolean;
  /** 미끄러지며 여닫는가. 서랍 안에서 탭을 바꿀 때는 false */
  slide: boolean;
  /** 서랍 창 안에서 탭 열이 놓일 세로 위치 (논리 픽셀) */
  tabTop: number;
  /** 검색하려고 연 서랍인가 (단축키로 열었거나 다른 서랍에서 검색어를 들고 넘어왔다). 창은 검색창에 커서를 둔다 */
  focusSearch: boolean;
  /** 다른 서랍에서 넘겨받은 검색어. 없으면 null */
  search: string | null;
  /** 탭이 붙은 가장자리. 왼쪽이면 서랍 틀을 좌우로 뒤집어 그린다 */
  edge: Edge;
}

/** 탭이 붙는 가장자리 */
export type Edge = 'left' | 'right';

/** 탭이 붙어 있는 자리 (`anchor_get` 명령, `anchor://changed` 이벤트) */
export interface AnchorState {
  /** 모니터 이름 (예: \\.\DISPLAY1) */
  monitor: string;
  edge: Edge;
}

/** 설정 화면이 보여 줄 자리 하나 (`anchor_options`). 다른 모니터와 맞닿지 않은 가장자리만 나온다 */
export interface AnchorOption extends AnchorState {
  /** 화면에 그대로 보일 이름. 예: "오른쪽 모니터의 오른쪽" */
  label: string;
  /** 지금 탭이 붙어 있는 자리인가 */
  current: boolean;
}

/** 전역 단축키가 잡혀 있는가 (`hotkey_status` 명령, `hotkeys://status` 이벤트). 다른 프로그램이 쓰고 있으면 false */
export interface HotkeyStatus {
  apps: boolean;
  links: boolean;
}

export interface TabVisibility {
  visible: boolean;
  why: string;
}

export interface AppItem {
  id: string;
  name: string;
  target: string;
  args: string;
  workingDir: string;
  icon: string | null;
  customIcon: boolean;
  addedAt: string;
  lastLaunchedAt: string | null;
  launchCount: number;
}

export interface Compartment {
  id: string;
  name: string;
  items: AppItem[];
}

export type CategorySort = 'manual' | 'recent' | 'name';
export type LinkBrowser = 'default' | 'edge' | 'chrome' | 'whale';

export interface LinkCard {
  id: string;
  title: string;
  url: string;
  memo: string;
  badge: string;
  icon: string | null;
  browser: LinkBrowser;
  pinned: boolean;
  addedAt: string;
  lastOpenedAt: string | null;
  openCount: number;
}

export interface Category {
  id: string;
  name: string;
  short: string;
  color: string;
  collapsed: boolean;
  sort: CategorySort;
  cards: LinkCard[];
}

export interface Library {
  schemaVersion: number;
  updatedAt: string;
  apps: { compartments: Compartment[] };
  links: { categories: Category[] };
}

export interface Anchor {
  monitor: string;
  edge: Edge;
  offsetY: number;
}

export interface Settings {
  schemaVersion: number;
  anchors: Record<string, Anchor>;
  open: {
    mode: 'hover' | 'click';
    dwellMs: number;
    closeDelayMs: number;
    closeAfterLaunch: boolean;
    launchClick: 'single' | 'double';
  };
  /** `show`: 켜 둔 탭. 하나만 켜면 다른 서랍은 탭도 단축키도 쓰지 않는다 (src/lib/tabs.ts) */
  tab: { restThickness: number; show: 'both' | 'apps' | 'links' };
  hotkeys: { apps: string; links: string };
  links: {
    visiblePerCategory: number;
    colorMark: 'stripe' | 'tab' | 'dot';
    /** 꺼낸 카드 윗변의 장식 클립. 꽃 클립 또는 꽃 없는 황동 클립 */
    faceClip: 'flower' | 'plain';
    /** 카드 탭에 그릴 것. 사이트 아이콘(없으면 글자 배지) 또는 늘 글자 배지 */
    cardIcon: 'site' | 'letter';
    fetchFaviconOnline: boolean;
  };
  behavior: {
    hideOnFullscreen: boolean;
    autostart: boolean;
    reduceMotion: boolean;
    sound: boolean;
  };
  appearance: { theme: string; palette: string[] };
  hints: { dwellHintShown: number };
}

// ── 데이터 명령 (docs/03-architecture.md 4절) ──

/** 백업 하나. `createdAt`은 이 PC의 시각이다 (예: 2026-11-15T09:00:00) */
export interface BackupInfo {
  name: string;
  createdAt: string;
  /** 읽을 수 없는 백업이면 null */
  apps: number | null;
  links: number | null;
}

/** 데이터를 쓸 수 있는 상태인가 (`library_status` 명령, `library://status` 이벤트) */
export type LibraryStatus =
  | { state: 'ok' }
  /** library.json을 읽지 못했다. 백업에서 읽을지 빈 서랍으로 시작할지 정할 때까지 아무것도 저장하지 않는다 */
  | { state: 'broken'; brokenFile: string | null; backup: BackupInfo | null }
  /** 더 새 버전에서 만든 데이터. 볼 수만 있다 */
  | { state: 'newer' };

export type IpcErrorCode =
  | 'not_found'
  | 'duplicate'
  | 'invalid'
  | 'last_one'
  | 'read_only'
  | 'broken'
  | 'io'
  /** 앱의 대상 파일이 없다. 다시 연결할지 묻는다 */
  | 'target_missing';

/** 데이터 명령이 실패했을 때 받는 값. `message`는 그대로 화면에 보여도 되는 말이다 */
export interface IpcError {
  code: IpcErrorCode;
  message: string;
  /** 중복일 때 이미 있는 항목의 id */
  existingId?: string;
}

/** 놓인 파일을 서랍에 넣지 않은 까닭 (`app_add_paths`) */
export type RejectReason =
  /** 실행파일이 아니다 (폴더, 문서, 그런 것을 가리키는 바로가기) */
  | 'not_executable'
  /** 웹 링크다 (`.url` 파일). `url`과 `title`이 함께 온다 */
  | 'link'
  /** 대상 경로가 없는 바로가기 (스토어 앱) */
  | 'store_app'
  /** 파일이나 바로가기의 대상이 없다 */
  | 'missing'
  /** 바로가기를 읽지 못했다 */
  | 'unreadable';

export interface RejectedPath {
  path: string;
  /** 파일 이름에서 확장자를 뗀 것 */
  name: string;
  reason: RejectReason;
  /** 그대로 화면에 보여도 되는 말 */
  message: string;
  url?: string;
  title?: string;
}

/** `app_add_paths`의 결과. 놓인 파일마다 셋 중 하나에 들어간다 */
export interface AddPathsResult {
  added: AppItem[];
  /** 이미 서랍에 있던 것 */
  duplicates: { path: string; existingId: string }[];
  rejected: RejectedPath[];
}

/** 파일 선택 창의 종류: 넣을 실행파일 여럿, 다시 연결할 실행파일 하나, 아이콘으로 쓸 그림 하나 */
export type PickWhat = 'apps' | 'app' | 'icon';

/** 창에 파일을 끌어다 놓는 동안 오는 알림. 좌표는 창 안의 CSS 픽셀이다 */
export type FileDropEvent =
  | { type: 'enter' | 'drop'; paths: string[]; x: number; y: number }
  | { type: 'over'; x: number; y: number }
  | { type: 'leave' };

// ── 링크 서랍 명령 (4단계) ──

/** `open_link`의 결과. 지정한 브라우저를 찾지 못해 기본 브라우저로 열었으면 `fallback`이 true다 */
export interface OpenLinkResult {
  fallback: boolean;
}

/** 즐겨찾기 묶음 하나. 가져오면 카테고리 하나가 된다 (docs/04-data-model.md 8절) */
export interface BookmarkGroup {
  /** 즐겨찾기 파일 안의 자리. 가져올 때 그대로 돌려보낸다 */
  key: string;
  name: string;
  /** 안에 든 웹 주소의 수 */
  count: number;
}

/** 즐겨찾기를 찾은 브라우저 프로필 하나 (`bookmarks_scan`) */
export interface BookmarkProfile {
  browser: 'chrome' | 'edge' | 'whale';
  /** 화면에 보일 브라우저 이름 (크롬, 엣지, 웨일) */
  browserName: string;
  /** 프로필 폴더 이름 */
  profile: string;
  profileName: string;
  groups: BookmarkGroup[];
}

export interface BookmarkSelection {
  browser: string;
  profile: string;
  keys: string[];
}

/** `bookmarks_import`의 결과 */
export interface ImportResult {
  added: number;
  /** 이미 있는 주소라 건너뛴 수 */
  skipped: number;
  /** 새로 만든 카테고리의 수 */
  categories: number;
}

export interface AppPatch {
  name?: string;
  args?: string;
  workingDir?: string;
}

export interface CompartmentPatch {
  name?: string;
}

export interface LinkPatch {
  title?: string;
  url?: string;
  memo?: string;
  badge?: string;
  browser?: LinkBrowser;
  pinned?: boolean;
}

export interface CategoryPatch {
  name?: string;
  short?: string;
  color?: string;
  collapsed?: boolean;
  sort?: CategorySort;
}
