import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import { ContextMenu, type MenuItem } from '../drawer/ContextMenu';
import { DrawerFrame } from '../drawer/DrawerFrame';
import { useHold } from '../drawer/escape';
import { NoteDialog, type DialogSpec } from '../drawer/NoteDialog';
import { useDrag, type DragState } from '../drawer/useDrag';
import { useFitHeight } from '../drawer/useFitHeight';
import { useResultKeys, useSearch } from '../drawer/useSearch';
import { useToast } from '../drawer/useToast';
import { assetUrl, averageColor } from '../lib/assets';
import { inkOnTint, PAPER_CARD, PAPER_GUIDE, pickInk } from '../lib/color';
import { iconResolver, invoke, isIpcError, listen, type IconResolver } from '../lib/ipc';
import {
  addressFromText,
  arrayIndexFor,
  cardDropTarget,
  categoryDropIndex,
  layoutRows,
  layoutSearch,
  previewCardMove,
  titleFromFileName,
  urlFromShortcutText,
  visibleRows,
  type Layout,
  type Row,
} from '../lib/links';
import { moveTo, type Point } from '../lib/reorder';
import { groupHits, searchApps, searchLinks } from '../lib/search';
import { playSound } from '../lib/sound';
import type { Category, CategorySort, ImportResult, LinkBrowser, LinkCard, LinkPatch } from '../lib/types';
import { tabOn } from '../lib/tabs';
import { storedUrl } from '../lib/url';
import { useLibrary, useLibraryStatus, useSettings } from '../lib/useLibrary';
import { CardFaceEdit, CardFaceView, type FaceValues } from './CardFace';
import { ColorDialog } from './ColorDialog';
import { ImportDialog } from './ImportDialog';

// 링크 서랍: 위에서 내려다본 카드 목록함 (docs/02-ux-spec.md 4절).
// 데이터의 주인은 Rust다. 여기서는 그리고, 사용자가 한 일을 명령으로 보낸다.

const CATEGORY_NAME_MAX = 20;
const CATEGORY_SHORT_MAX = 4;
/** 카드에 이만큼 더 머무르면 카드 앞면이 나온다 */
const PEEK_MS = 600;
/** 잠깐 나온 카드 앞면은 마우스가 떠나고 이만큼 뒤에 들어간다 (카드에서 앞면으로 건너갈 틈) */
const PEEK_OUT_MS = 250;
/** 카드 앞면이 차지하는 크기: 카드 340×204에 그 아래 단추 줄까지 */
const FACE = { width: 340, height: 270 };
/** 다시 그리는 횟수를 줄이려고 넘긴 거리를 이 단위로 끊어 듣는다. 보이는 범위 밖으로 넉넉히(240) 그려 두므로 빈 곳은 보이지 않는다 */
const SCROLL_STEP = 60;
/** 찾는 것이 없을 때 목록 맨 위에 놓는 쪽지의 자리 (쪽지와 "앱 서랍에 N건 있어요" 단추) */
const SEARCH_NONE = 132;
/** 맨 끝 줄이 카드나 가이드 카드일 때 그 면이 띠 아래로 더 보이는 높이 (links.css의 `--last-face`) */
const LAST_FACE = 38;
/** 빈 서랍의 쪽지가 차지하는 높이 */
const EMPTY_NOTE = 190;
/** 서랍 높이의 범위. Rust의 `placement::DRAWER_LINKS_MIN_HEIGHT`, `DRAWER_LINKS_HEIGHT`와 같은 값이다 */
const MIN_HEIGHT = 520;
const MAX_HEIGHT = 820;

const SORT_LABELS: Record<CategorySort, string> = { manual: '직접 정한 순서', recent: '최근에 연 순서', name: '이름순' };
/** 지정한 브라우저를 찾지 못했을 때의 말에 쓴다 (조사 포함) */
const BROWSER_OBJECT: Record<LinkBrowser, string> = { default: '기본 브라우저를', edge: '엣지를', chrome: '크롬을', whale: '웨일을' };

interface Menu {
  x: number;
  y: number;
  label: string;
  items: MenuItem[];
}

/** 꺼낸 카드 */
type Face =
  | { mode: 'view'; id: string; sticky: boolean; position: { left: number; top: number } }
  | { mode: 'edit'; id: string }
  | { mode: 'new'; categoryId: string };

/** 끌어 놓으면 들어갈 자리. 카드는 카테고리와 그 안에서 보이는 순서로 센 자리, 가이드 카드는 나머지 사이의 자리 */
interface Target {
  categoryId: string | null;
  index: number;
}
type Drag = DragState<'card' | 'category', Target>;
const NOWHERE: Target = { categoryId: null, index: 0 };

/** 카테고리 색에서 나오는 값들: 가이드 카드 탭의 글자색, 탭 전체를 칠한 카드의 글자색, 배지의 글자색 */
function tintVars(color: string, papers: Papers): CSSProperties {
  return {
    '--category-color': color,
    '--tint-ink': inkOnTint(papers.guide, color),
    '--tint-ink-card': inkOnTint(papers.card, color),
    '--badge-ink': pickInk(color, '#ffffff'),
  } as CSSProperties;
}

/** 색을 얹는 종이의 색: 가이드 카드 탭과 카드 탭 */
interface Papers {
  guide: string;
  card: string;
}

/**
 * 글자색을 고를 때 기준으로 삼는 종이색. 탭 에셋이 있으면 그 그림의 평균색이고,
 * 없으면 CSS 표현의 종이색이다 (docs/05-assets.md 6절).
 */
function usePapers(): Papers {
  const [papers, setPapers] = useState<Papers>({ guide: PAPER_GUIDE, card: PAPER_CARD });
  useEffect(() => {
    let alive = true;
    const guide = assetUrl('guide-tab');
    const card = assetUrl('card-tab');
    if (!guide && !card) return;
    void Promise.all([guide ? averageColor(guide) : null, card ? averageColor(card) : null]).then(([g, c]) => {
      if (alive) setPapers({ guide: g ?? PAPER_GUIDE, card: c ?? PAPER_CARD });
    });
    return () => {
      alive = false;
    };
  }, []);
  return papers;
}

/** 끌어 온 것에서 주소와 제목을 얻는다. 브라우저 주소창에서 끌면 주소는 `text/uri-list`에, 제목은 파일 이름에 온다 (S4) */
async function linkFromDrop(data: DataTransfer): Promise<{ url: string; title?: string } | null> {
  // 이벤트가 끝나면 읽을 수 없으니 먼저 다 꺼내 둔다.
  const file = data.files[0] as File | undefined;
  const uri = data
    .getData('text/uri-list')
    .split(/\r?\n/)
    .find((line) => line.trim() !== '' && !line.startsWith('#'));
  const plain = data.getData('text/plain');

  let url = (uri ? storedUrl(uri) : null) ?? addressFromText(plain);
  // 탐색기에서 끌어 온 `.url` 파일은 내용을 읽어 주소를 찾는다 (이 창은 파일 경로를 받지 못한다).
  if (!url && file && /\.url$/i.test(file.name)) url = urlFromShortcutText(await file.text());
  if (!url) return null;
  const title = file ? titleFromFileName(file.name) : '';
  return { url, title: title || undefined };
}

const isTyping = (target: EventTarget | null): boolean => target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

export function LinksDrawer() {
  const library = useLibrary();
  const status = useLibraryStatus();
  const settings = useSettings();
  const toast = useToast();
  const { say, fail } = toast;
  const search = useSearch({ kind: 'links', label: '링크 검색', placeholder: '검색하면 맞는 카드만 위로 올라와요', hotkey: settings?.hotkeys.links });

  /** 넘기는 틀. 데이터 파일을 읽지 못한 동안에는 그려지지 않으므로 생겼을 때를 따로 듣는다 */
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  scroller.current = scrollEl;
  const [view, setView] = useState({ top: 0, height: 0 });

  const [icons, setIcons] = useState<IconResolver | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [dialog, setDialog] = useState<DialogSpec | null>(null);
  const [face, setFace] = useState<Face | null>(null);
  const [coloring, setColoring] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  /** 파일 선택 창이 떠 있다 (카드의 아이콘 바꾸기). 그동안 서랍이 닫히지 않게 한다 */
  const [picking, setPicking] = useState(false);
  const papers = usePapers();
  const tint = (color: string) => tintVars(color, papers);
  /** 이미 있는 주소를 또 넣으려 했을 때 잠깐 흔들 카드 */
  const [flash, setFlash] = useState<string | null>(null);
  /** 주소나 파일을 끌고 들어와 있다. 가리키는 카테고리의 id이고, 목록 밖이면 빈 문자열이다 */
  const [dropOver, setDropOver] = useState<string | null>(null);
  /** 볼 수만 있는 데이터(더 새 버전)에서 펼치고 접은 것. 저장할 수 없어 이 창에서만 기억한다 */
  const [localCollapsed, setLocalCollapsed] = useState<Record<string, boolean>>({});
  /** 방향키로 고른 카드. 찾는 동안 아무것도 고르지 않았으면 첫 결과를 고른 것으로 친다 */
  const [picked, setPicked] = useState<string | null>(null);

  const readOnly = status?.state === 'newer';
  const categories = useMemo(
    () => (library?.links.categories ?? []).map((c) => (c.id in localCollapsed ? { ...c, collapsed: localCollapsed[c.id] } : c)),
    [library, localCollapsed],
  );
  const count = categories.reduce((sum, c) => sum + c.cards.length, 0);
  const visiblePer = settings?.links.visiblePerCategory ?? 5;
  const mark = settings?.links.colorMark ?? 'stripe';
  const palette = settings?.appearance.palette ?? [];

  useHold(dropOver !== null, 'drop');
  useHold(picking, 'pick');

  // ── 아이콘 ──

  useEffect(() => {
    let alive = true;
    void iconResolver().then(
      (resolve) => alive && setIcons(() => resolve),
      (error: unknown) => console.error('아이콘 폴더를 알아내지 못했어요', error),
    );
    return () => {
      alive = false;
    };
  }, []);
  /** 읽지 못한 아이콘 파일 (지워졌거나 깨졌다). 배지로 대신 그린다 */
  const [badIcons, setBadIcons] = useState<ReadonlySet<string>>(new Set());
  /** 설정에서 "글자"를 골랐으면 아이콘이 있어도 글자 배지로 그린다 (아이콘은 그대로 남아 있다) */
  const lettersOnly = settings?.links.cardIcon === 'letter';
  const src = (card: LinkCard) => (!lettersOnly && card.icon && icons && !badIcons.has(card.icon) ? icons(card.icon) : null);

  // ── 끌어서 순서 바꾸기 ──

  const locate = useCallback(
    (type: Drag['type'], id: string, point: Point): Target | null => {
      const el = scroller.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      if (point.x < rect.left || point.x > rect.right) return null;
      const y = point.y - rect.top + el.scrollTop;
      // 자리는 끌고 있는 것을 뺀 나머지의 배치에서 찾는다.
      if (type === 'category') {
        const others = categories.filter((c) => c.id !== id);
        return { categoryId: null, index: categoryDropIndex(layoutRows(others, visiblePer, 0), y) };
      }
      const others = categories.map((c) => (c.cards.some((card) => card.id === id) ? { ...c, cards: c.cards.filter((card) => card.id !== id) } : c));
      return cardDropTarget(layoutRows(others, visiblePer, 0), y);
    },
    [categories, visiblePer],
  );

  const reorder = useDrag<Drag['type'], Target>(scroller, locate, NOWHERE, async (drag) => {
    try {
      if (drag.type === 'category') {
        if (categories.findIndex((c) => c.id === drag.id) !== drag.index) await invoke('category_move', { id: drag.id, index: drag.index });
        return;
      }
      const from = categories.find((c) => c.cards.some((card) => card.id === drag.id));
      const to = categories.find((c) => c.id === drag.categoryId);
      if (!from || !to) return;
      if (from.id === to.id && to.sort !== 'manual') {
        return say(`‘${to.name}’은 ${SORT_LABELS[to.sort]}로 놓여요. 직접 옮기려면 정렬 방식을 바꿔 주세요`);
      }
      const index = arrayIndexFor({ ...to, cards: to.cards.filter((card) => card.id !== drag.id) }, drag.index);
      const same = from.id === to.id && from.cards.findIndex((card) => card.id === drag.id) === index;
      if (!same) await invoke('link_move', { id: drag.id, categoryId: to.id, index });
    } catch (error) {
      fail(error);
    }
  });
  const dragged = reorder.drag;

  /** 끄는 동안 "놓으면 이렇게 된다"를 그린다 */
  const shown = useMemo(() => {
    if (!dragged) return categories;
    if (dragged.type === 'category') {
      const moving = categories.find((c) => c.id === dragged.id);
      return moving ? moveTo(categories, moving, dragged.index) : categories;
    }
    return dragged.categoryId ? previewCardMove(categories, dragged.id, dragged.categoryId, dragged.index) : categories;
  }, [categories, dragged]);

  // ── 줄 배치와 넘기기 ──

  /** 찾은 카드 (순위대로). 찾는 중이 아니면 null */
  const hits = useMemo(() => (search.active ? searchLinks(categories, search.tokens) : null), [categories, search.active, search.tokens]);
  /** 이 서랍에 없을 때 앱 서랍에는 몇 건 있는가. 앱 서랍을 꺼 두었으면(설정의 `tab.show`) 알리지 않는다 */
  const appsOn = tabOn(settings?.tab.show, 'apps');
  const elsewhere = useMemo(
    () => (appsOn && hits && hits.length === 0 ? searchApps(library?.apps.compartments ?? [], search.tokens).length : 0),
    [appsOn, hits, library, search.tokens],
  );

  // 찾는 동안에는 맞는 카드만 위로 올리고 나머지는 맨 아래 더미 하나로 내린다 (docs/02-ux-spec.md 5절).
  const layout = useMemo(
    () => (hits ? layoutSearch(groupHits(categories, hits), count - hits.length, view.height, hits.length === 0 ? SEARCH_NONE : 0) : layoutRows(shown, visiblePer, view.height)),
    [hits, categories, count, shown, visiblePer, view.height],
  );
  // ── 서랍 높이를 내용에 맞춘다 (2026-12-03 사용자 요청. 그 전에는 늘 820이었다) ──
  // 줄을 접힌 그대로 놓았을 때의 높이다. 맨 끝 더미를 서랍에 맞춰 늘리기 전의 값이라, 서랍 높이에 따라 달라지지 않는다.
  // 찾는 동안과 데이터를 읽기 전에는 그대로 둔다. 꺼낸 카드가 들어갈 만큼(520)은 남기고 시안의 높이(820)를 넘지 않는다.
  const naturalHeight = useMemo(() => {
    const natural = layoutRows(shown, visiblePer, 0);
    const last = natural.rows[natural.rows.length - 1];
    if (count === 0) return natural.height + EMPTY_NOTE;
    return natural.height + (last?.kind === 'card' || last?.kind === 'guide' ? LAST_FACE : 0);
  }, [shown, visiblePer, count]);
  const fit = useFitHeight(search.active || library === null, { contentHeight: naturalHeight, min: MIN_HEIGHT, max: MAX_HEIGHT });
  const fitScroller = fit.scroller;
  const scrollRef = useCallback(
    (el: HTMLDivElement | null) => {
      setScrollEl(el);
      fitScroller(el);
    },
    [fitScroller],
  );

  const latestLayout = useRef<Layout>(layout);
  latestLayout.current = layout;
  const rows = useMemo(() => visibleRows(layout.rows, view.top, view.height), [layout, view]);

  const peekTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const peekOutTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stopPeek = useCallback(() => {
    clearTimeout(peekTimer.current);
    clearTimeout(peekOutTimer.current);
  }, []);
  useEffect(() => stopPeek, [stopPeek]);

  useEffect(() => {
    const el = scrollEl;
    if (!el) return;
    const measure = () => {
      const top = Math.floor(el.scrollTop / SCROLL_STEP) * SCROLL_STEP;
      setView((before) => (before.top === top && before.height === el.clientHeight ? before : { top, height: el.clientHeight }));
    };
    const scrolled = () => {
      measure();
      // 넘기면 잠깐 나온 카드 앞면은 들어간다 (가리키던 카드가 자리를 떠난다).
      stopPeek();
      setFace((before) => (before?.mode === 'view' && !before.sticky ? null : before));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    el.addEventListener('scroll', scrolled, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', scrolled);
    };
  }, [scrollEl, stopPeek]);

  /** 어느 카테고리의 어디에 있는 카드인지 */
  const find = useCallback(
    (id: string): { card: LinkCard; category: Category } | null => {
      for (const category of categories) {
        const card = category.cards.find((c) => c.id === id);
        if (card) return { card, category };
      }
      return null;
    },
    [categories],
  );

  /** 그 카드를 보이는 곳으로 넘기고 잠깐 흔든다. 더미 안에 접혀 있으면 어디에 있는지만 말해 준다 */
  const reveal = useCallback(
    (id: string) => {
      const found = find(id);
      const row = latestLayout.current.rows.find((r) => r.kind === 'card' && r.card.id === id);
      const el = scroller.current;
      if (row && el) {
        if (row.top < el.scrollTop || row.top + row.height > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, row.top - el.clientHeight / 2);
        setFlash(id);
      }
      say(found ? `이미 ‘${found.category.name}’에 있는 주소예요` : '이미 있는 주소예요');
    },
    [find, say],
  );

  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), 700);
    return () => clearTimeout(timer);
  }, [flash]);

  // ── 넣기 ──

  /** 카드를 만든다. 이미 있는 주소면 그 카드를 보여 주고 null을 돌려준다 */
  const addLink = useCallback(
    async (url: string, title: string | undefined, categoryId: string, index?: number): Promise<LinkCard | null> => {
      try {
        return await invoke('link_add', { url, title, categoryId, index });
      } catch (error) {
        if (isIpcError(error) && error.code === 'duplicate' && error.existingId) reveal(error.existingId);
        else fail(error);
        return null;
      }
    },
    [reveal, fail],
  );

  // 붙여넣기: 클립보드에 주소가 있으면 카드가 생기고 앞면이 고치는 상태로 나온다.
  // 서랍 창에는 포커스가 없어서 진짜 창에서는 Rust가 Ctrl+V를 대신 듣고 클립보드의 글을 보내 준다 (`links://paste`).
  // 창에 포커스가 있을 때(브라우저 모드, 글자를 넣다 만 뒤)는 웹의 paste 이벤트로 듣는다.
  const busy = menu !== null || dialog !== null || coloring !== null || importing || (face !== null && face.mode !== 'view');
  const pasteState = useRef({ busy, categories, addLink, say });
  pasteState.current = { busy, categories, addLink, say };

  useEffect(() => {
    const paste = (text: string) => {
      const now = pasteState.current;
      const first = now.categories[0];
      if (now.busy || !first) return;
      const url = addressFromText(text);
      if (!url) return now.say('클립보드에 웹 주소가 없어요');
      void now.addLink(url, undefined, first.id).then((card) => card && setFace({ mode: 'edit', id: card.id }));
    };
    const onPaste = (e: ClipboardEvent) => {
      if (isTyping(e.target)) return;
      e.preventDefault();
      paste(e.clipboardData?.getData('text/plain') ?? '');
    };
    window.addEventListener('paste', onPaste);
    const watching = listen('links://paste', ({ text }) => paste(text));
    return () => {
      window.removeEventListener('paste', onPaste);
      void watching.then((stop) => stop());
    };
  }, []);

  // 끌어다 놓기: 브라우저 주소창에서 주소 앞의 아이콘(사이트 정보)이나 링크, `.url` 파일. 놓는 위치의 카테고리에 들어간다.
  const dropState = useRef({ categories, addLink, say, searching: hits !== null });
  dropState.current = { categories, addLink, say, searching: hits !== null };

  useEffect(() => {
    /** 포인터가 가리키는 카테고리와 그 안의 자리 (배열 자리). 목록 밖이면 첫 카테고리의 끝 */
    const locateDrop = (clientY: number): { category: Category; index: number | undefined } | null => {
      const { categories: now, searching } = dropState.current;
      const el = scroller.current;
      if (!now[0]) return null;
      const rect = el?.getBoundingClientRect();
      const to = el && rect && clientY >= rect.top && clientY <= rect.bottom ? cardDropTarget(latestLayout.current, clientY - rect.top + el.scrollTop) : null;
      const category = now.find((c) => c.id === to?.categoryId);
      // 찾는 동안에는 카드가 일부만 보여서 "그 자리"가 없다. 가리킨 카테고리의 끝에 넣는다.
      return category && to ? { category, index: searching ? undefined : arrayIndexFor(category, to.index) } : { category: now[0], index: undefined };
    };

    const carriesLink = (data: DataTransfer | null) => !!data && ['text/uri-list', 'text/plain', 'Files'].some((type) => data.types.includes(type));

    const over = (e: DragEvent) => {
      // 받지 않는 것도 기본 동작은 막는다. 그대로 두면 창이 놓인 파일로 넘어가 버린다.
      e.preventDefault();
      if (!e.dataTransfer) return;
      const ok = carriesLink(e.dataTransfer);
      e.dataTransfer.dropEffect = ok ? 'copy' : 'none';
      if (ok) setDropOver(locateDrop(e.clientY)?.category.id ?? '');
    };
    const leave = (e: DragEvent) => {
      if (e.relatedTarget === null) setDropOver(null);
    };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      setDropOver(null);
      const to = locateDrop(e.clientY);
      if (!e.dataTransfer || !to) return;
      const { addLink: add, say: tell } = dropState.current;
      void linkFromDrop(e.dataTransfer).then((link) => {
        if (!link) return tell('웹 주소만 넣을 수 있어요', 'error');
        void add(link.url, link.title, to.category.id, to.index).then((card) => card && tell(`‘${card.title}’ 카드를 ‘${to.category.name}’에 넣었어요`));
      });
    };

    window.addEventListener('dragenter', over);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', over);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);

  // ── 열기 ──

  const open = (card: LinkCard) => {
    stopPeek();
    invoke('open_link', { id: card.id }).then((result) => {
      if (result.fallback) say(`${BROWSER_OBJECT[card.browser]} 찾지 못해 기본 브라우저로 열었어요`);
    }, fail);
  };

  // ── 카드 앞면 ──

  /** 카드 탭 곁에 앞면을 놓을 자리. 아래에 자리가 없으면 위에 놓는다 */
  const facePosition = (tab: Element): { left: number; top: number } => {
    const frame = tab.closest('.drawer-inside')?.getBoundingClientRect();
    const box = tab.getBoundingClientRect();
    if (!frame) return { left: 24, top: 80 };
    const margin = 12;
    const left = Math.max(margin, Math.min(box.left - frame.left - 60, frame.width - FACE.width - margin));
    const below = box.bottom - frame.top + 10;
    const top = below + FACE.height <= frame.height - margin ? below : Math.max(margin, box.top - frame.top - FACE.height - 16);
    return { left, top };
  };

  const pullOut = (id: string, sticky: boolean, tab?: Element | null) => {
    const el = tab ?? scroller.current?.querySelector(`[data-card-id="${id}"]`);
    if (!el) return;
    stopPeek();
    setFace({ mode: 'view', id, sticky, position: facePosition(el) });
    // 카드를 꺼내는 소리 (설정에서 켰고 소리 파일이 있을 때만)
    playSound('sound-flip', settings?.behavior.sound ?? false);
  };

  /** 카드의 아이콘을 그림 파일로 바꾼다. 파일 선택 창이 떠 있는 동안 서랍이 닫히지 않게 한다 */
  const changeIcon = (card: LinkCard) => {
    setPicking(true);
    invoke('pick_files', { what: 'icon' })
      .then(([imagePath]) => (imagePath ? invoke('link_set_icon', { id: card.id, imagePath }) : undefined))
      .catch(fail)
      .finally(() => setPicking(false));
  };

  /** 아이콘이 없는 카드에 브라우저가 저장해 둔 사이트 아이콘을 찾아 붙인다. ids가 없으면 모든 카드를 본다 */
  const findIcons = (ids?: string[]) => {
    invoke('link_find_icons', ids ? { ids } : {})
      .then((found) => {
        if (found > 0) say(ids ? '사이트 아이콘을 붙였어요' : `카드 ${found}장에 사이트 아이콘을 붙였어요`);
        else say(ids ? '브라우저에 저장된 아이콘을 찾지 못했어요' : '새로 붙일 아이콘을 찾지 못했어요');
      })
      .catch(fail);
  };

  // 카드에 0.6초 더 머무르면 앞면이 잠깐 나온다. 마우스가 카드와 앞면을 모두 떠나면 들어간다.
  const enterCard = (id: string, tab: Element) => {
    clearTimeout(peekOutTimer.current);
    clearTimeout(peekTimer.current);
    if (busy || dragged || (face?.mode === 'view' && (face.sticky || face.id === id))) return;
    peekTimer.current = setTimeout(() => pullOut(id, false, tab), PEEK_MS);
  };
  const leaveCard = () => {
    clearTimeout(peekTimer.current);
    clearTimeout(peekOutTimer.current);
    peekOutTimer.current = setTimeout(() => setFace((before) => (before?.mode === 'view' && !before.sticky ? null : before)), PEEK_OUT_MS);
  };

  const saveCard = async (card: LinkCard | null, home: Category, values: FaceValues) => {
    const title = values.title.trim();
    if (!card) {
      const made = await invoke('link_add', { url: values.url, title: title || undefined, categoryId: values.categoryId });
      const patch: LinkPatch = {};
      if (values.memo.trim() !== '') patch.memo = values.memo;
      if (values.badge.trim() !== '' && values.badge.trim() !== made.badge) patch.badge = values.badge;
      if (values.browser !== 'default') patch.browser = values.browser;
      if (Object.keys(patch).length > 0) await invoke('link_update', { id: made.id, patch });
      return;
    }
    const patch: LinkPatch = {};
    if (title !== card.title) patch.title = title;
    if (values.url !== card.url) patch.url = values.url;
    if (values.memo.trim() !== card.memo) patch.memo = values.memo;
    // 배지 글자를 비우면 이름의 첫 글자로 되돌린다. 손대지 않은 배지(이름의 첫 글자 그대로)는 이름을 따라 바뀐다.
    const typed = values.badge.trim();
    const followsTitle = typed === '' || (typed === card.badge && card.badge === [...card.title][0]);
    const badge = (followsTitle ? [...title][0] : typed) || card.badge;
    if (badge !== card.badge) patch.badge = badge;
    if (values.browser !== card.browser) patch.browser = values.browser;
    if (Object.keys(patch).length > 0) await invoke('link_update', { id: card.id, patch });
    if (values.categoryId !== home.id) {
      const to = categories.find((c) => c.id === values.categoryId);
      await invoke('link_move', { id: card.id, categoryId: values.categoryId, index: to?.cards.length ?? 0 });
    }
  };

  const removeCard = (card: LinkCard) =>
    setDialog({
      kind: 'confirm',
      title: `‘${card.title}’ 카드를 지울까요?`,
      body: '서랍에서만 빠져요. 브라우저의 즐겨찾기는 그대로예요.',
      confirm: '지우기',
      danger: true,
      onConfirm: () => invoke('link_remove', { id: card.id }),
    });

  const togglePin = (card: LinkCard) => void invoke('link_update', { id: card.id, patch: { pinned: !card.pinned } }).catch(fail);

  // 꺼내 둔 카드가 지워졌으면 앞면도 닫는다.
  const faceCard = face && face.mode !== 'new' ? find(face.id) : null;
  useEffect(() => {
    if (face && face.mode !== 'new' && library && !faceCard) setFace(null);
  }, [face, faceCard, library]);

  // ── 검색과 키보드 (docs/02-ux-spec.md 5절) ──

  /** 화면에 놓인 카드의 순서 (더미 안의 카드는 뺀다) */
  const order = useMemo(() => layout.rows.flatMap((row) => (row.kind === 'card' ? [row.card.id] : [])), [layout]);
  const selected = picked !== null && order.includes(picked) ? picked : (hits?.[0]?.card.id ?? null);

  // 검색어가 바뀌면 다시 첫 결과부터 고르고, 목록을 맨 위로 넘긴다 (맞는 카드는 위에 모인다).
  useEffect(() => {
    setPicked(null);
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [search.text]);

  const goApps = () => void invoke('drawer_open', { kind: 'apps', reason: 'click', search: search.text }).catch(fail);

  const cardTabOf = (id: string) => scroller.current?.querySelector<HTMLElement>(`[data-card-id="${id}"]`) ?? null;
  const focusedCard = () => (document.activeElement instanceof HTMLElement ? document.activeElement.dataset.cardId : undefined);

  const select = (id: string) => {
    // Tab으로 카드에 포커스를 옮겨 둔 사람에게는 포커스도 함께 옮긴다. 검색창에서 고를 때는 커서를 검색창에 둔다.
    const roving = focusedCard() !== undefined;
    setPicked(id);
    // 보이는 줄만 그리므로, 고른 카드가 화면 밖이면 먼저 그 자리로 넘긴다.
    const row = latestLayout.current.rows.find((r) => r.kind === 'card' && r.card.id === id);
    const el = scroller.current;
    if (row && el) {
      if (row.top < el.scrollTop) el.scrollTop = Math.max(0, row.top - 8);
      else if (row.top + row.height > el.scrollTop + el.clientHeight) el.scrollTop = row.top + row.height - el.clientHeight + 8;
    }
    if (roving) requestAnimationFrame(() => requestAnimationFrame(() => cardTabOf(id)?.focus({ preventScroll: true })));
  };

  useResultKeys(!busy && !dragged && !(face?.mode === 'view' && face.sticky), search, {
    move: (_dx, dy) => {
      if (order.length === 0 || dy === 0) return;
      const focused = focusedCard();
      const from = focused !== undefined && order.includes(focused) ? focused : selected;
      if (from === null) return select(order[0]);
      select(order[Math.max(0, Math.min(order.length - 1, order.indexOf(from) + dy))]);
    },
    enter: () => {
      const found = selected === null ? null : find(selected);
      if (found) open(found.card);
      // 이 서랍에는 없고 앱 서랍에 있으면 그리로 넘어간다.
      else if (elsewhere > 0) goApps();
    },
    // Space는 카드 꺼내기다 (카드에 포커스가 있을 때는 카드가 직접 받는다).
    space: () => {
      if (selected === null || !cardTabOf(selected)) return false;
      pullOut(selected, true);
      return true;
    },
  });

  // ── 메뉴 ──

  const openMenu = (event: MouseEvent, label: string, items: MenuItem[]) => {
    event.preventDefault();
    event.stopPropagation();
    stopPeek();
    setFace((before) => (before?.mode === 'view' ? null : before));
    setMenu({ x: event.clientX, y: event.clientY, label, items });
  };

  const cardMenu = (card: LinkCard, home: Category): MenuItem[] => {
    const others = categories.filter((c) => c.id !== home.id);
    const iconItems: MenuItem[] = [{ label: '아이콘 바꾸기', onPick: () => changeIcon(card) }];
    // 아이콘을 떼면 첫 글자 배지로 돌아간다. 아이콘이 없는 카드는 브라우저에 저장된 사이트 아이콘을 다시 찾을 수 있다.
    if (card.icon) iconItems.push({ label: '글자로 바꾸기', onPick: () => void invoke('link_set_icon', { id: card.id, imagePath: null }).catch(fail) });
    else iconItems.push({ label: '사이트 아이콘 찾기', onPick: () => findIcons([card.id]) });
    return [
      { label: '열기', onPick: () => open(card) },
      { label: '카드 꺼내기', onPick: () => pullOut(card.id, true) },
      { label: '고치기', onPick: () => setFace({ mode: 'edit', id: card.id }) },
      { label: card.pinned ? '고정 풀기' : '맨 앞에 고정', onPick: () => togglePin(card) },
      ...iconItems,
      {
        label: '다른 카테고리로 옮기기',
        disabled: others.length === 0,
        onPick: () =>
          setDialog({
            kind: 'choose',
            title: `‘${card.title}’을 어느 카테고리로 옮길까요?`,
            options: others.map((c) => ({
              label: c.name,
              onPick: () => invoke('link_move', { id: card.id, categoryId: c.id, index: c.cards.length }),
            })),
          }),
      },
      { label: '지우기', danger: true, onPick: () => removeCard(card) },
    ];
  };

  const removeCategory = (category: Category) => {
    const others = categories.filter((c) => c.id !== category.id);
    if (category.cards.length === 0) {
      return setDialog({
        kind: 'confirm',
        title: `‘${category.name}’ 카테고리를 지울까요?`,
        confirm: '카테고리 지우기',
        danger: true,
        onConfirm: () => invoke('category_remove', { id: category.id, moveCardsTo: null }),
      });
    }
    setDialog({
      kind: 'choose',
      title: `‘${category.name}’ 카테고리를 지워요`,
      body: `안에 있는 카드 ${category.cards.length}장을 어디로 옮길까요?`,
      options: [
        ...others.map((c) => ({
          label: `‘${c.name}’으로 옮기기`,
          onPick: () => invoke('category_remove', { id: category.id, moveCardsTo: c.id }),
        })),
        { label: '카드도 함께 지우기', danger: true, onPick: () => invoke('category_remove', { id: category.id, moveCardsTo: null }) },
      ],
    });
  };

  const categoryMenu = (category: Category): MenuItem[] => [
    { label: '카드 더하기', onPick: () => setFace({ mode: 'new', categoryId: category.id }) },
    {
      label: '이름 바꾸기',
      onPick: () =>
        setDialog({
          kind: 'prompt',
          title: '카테고리 이름 바꾸기',
          label: '가이드 카드에 적힐 이름',
          value: category.name,
          max: CATEGORY_NAME_MAX,
          confirm: '바꾸기',
          onConfirm: (name) => invoke('category_update', { id: category.id, patch: { name } }),
        }),
    },
    {
      label: '약칭 바꾸기',
      onPick: () =>
        setDialog({
          kind: 'prompt',
          title: '약칭 바꾸기',
          label: '분류번호에 쓰는 짧은 이름 (네 글자까지)',
          value: category.short,
          max: CATEGORY_SHORT_MAX,
          confirm: '바꾸기',
          onConfirm: (short) => invoke('category_update', { id: category.id, patch: { short } }),
        }),
    },
    { label: '색 바꾸기', onPick: () => setColoring(category.id) },
    {
      label: '정렬 방식',
      onPick: () =>
        setDialog({
          kind: 'choose',
          title: `‘${category.name}’의 카드를 어떤 순서로 놓을까요?`,
          body: `지금은 ${SORT_LABELS[category.sort]}예요. 고정한 카드는 늘 맨 앞이에요.`,
          options: (Object.keys(SORT_LABELS) as CategorySort[]).map((sort) => ({
            label: SORT_LABELS[sort],
            onPick: () => invoke('category_update', { id: category.id, patch: { sort } }),
          })),
        }),
    },
    { label: '카테고리 지우기', danger: true, disabled: categories.length < 2, onPick: () => removeCategory(category) },
  ];

  const addCategory = () =>
    setDialog({
      kind: 'prompt',
      title: '카테고리 더하기',
      label: '새 가이드 카드의 이름',
      value: '',
      max: CATEGORY_NAME_MAX,
      confirm: '더하기',
      onConfirm: (name) => invoke('category_add', { name }),
    });

  const drawerMenu = (event: MouseEvent<HTMLButtonElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setMenu({
      x: box.left,
      y: box.bottom + 4,
      label: '링크 서랍 메뉴',
      items: [
        { label: '카테고리 더하기', onPick: addCategory },
        { label: '즐겨찾기 가져오기', onPick: () => setImporting(true) },
        { label: '사이트 아이콘 모두 찾기', onPick: () => findIcons() },
      ],
    });
  };

  // ── 접기와 펼치기 ──

  const toggle = (category: Category) => {
    // 찾는 동안에는 맞는 카드만 보이므로 펼치고 접을 것이 없다.
    if (reorder.justDragged.current || hits) return;
    // 볼 수만 있는 데이터는 저장할 수 없으니 이 창에서만 펼친다.
    if (readOnly) return setLocalCollapsed((before) => ({ ...before, [category.id]: !category.collapsed }));
    invoke('category_update', { id: category.id, patch: { collapsed: !category.collapsed } }).catch(fail);
  };

  const imported = (result: ImportResult) => {
    if (result.added === 0) return say(result.skipped > 0 ? `${result.skipped}개 모두 이미 있어서 넣지 않았어요` : '가져올 주소가 없었어요');
    say(result.skipped > 0 ? `${result.added}개를 넣었어요. ${result.skipped}개는 이미 있어서 건너뛰었어요` : `${result.added}개를 넣었어요`);
  };

  // ── 그리기 ──

  const cardKeys = (e: KeyboardEvent<HTMLButtonElement>, card: LinkCard) => {
    // Space는 카드 꺼내기다. 단추의 기본 동작(누르기)으로 링크가 열리지 않게 막는다.
    if (e.key !== ' ') return;
    e.preventDefault();
    if (e.type === 'keydown' && !e.repeat) pullOut(card.id, true, e.currentTarget);
  };

  // 맨 끝 줄이 카드나 가이드 카드면 앞을 가릴 것이 없으니 면을 길게 그린다 (links.css의 `.is-last`).
  // 카드가 한 장도 없으면 그 자리에 빈 서랍의 쪽지가 놓이므로 늘리지 않는다.
  const lastRow = count > 0 ? layout.rows[layout.rows.length - 1] : undefined;
  const lastFace = lastRow?.kind === 'card' || lastRow?.kind === 'guide' ? LAST_FACE : 0;

  const renderRow = (row: Row) => {
    if (row.kind === 'rest') {
      // 찾는 동안 맞지 않아 내려간 카드들. 누를 것이 아니라 보이기만 한다.
      return (
        <li key={row.key} className="card-stack card-rest" style={{ top: row.top, height: row.height }}>
          <span className="stack-label">그 외 {row.hidden}장</span>
        </li>
      );
    }
    const { category } = row;
    if (row.kind === 'guide') {
      return (
        <li
          key={row.key}
          className={['guide-row', row.top === 0 && 'is-first', row === lastRow && 'is-last', dragged?.id === category.id && 'is-dragging', dropOver === category.id && 'is-drop-target'].filter(Boolean).join(' ')}
          style={{ top: row.top, ...tint(category.color) }}
          data-category-id={category.id}
        >
          <span className="guide-edge" aria-hidden="true" />
          <button
            type="button"
            className="guide-tab"
            aria-expanded={hits ? undefined : !category.collapsed}
            title={hits ? undefined : category.collapsed ? '누르면 펼쳐져요. 끌면 순서를 바꿔요' : '누르면 접혀요. 끌면 순서를 바꿔요'}
            onClick={() => toggle(category)}
            onContextMenu={(e) => openMenu(e, `${category.name} 카테고리`, categoryMenu(category))}
            // 찾는 동안에는 순서를 바꿀 수 없다 (보이는 것이 일부뿐이다).
            onPointerDown={hits ? undefined : (e) => reorder.begin(e, 'category', category.id)}
          >
            <span className="guide-name">{category.name}</span>
            <span className="guide-count">{category.cards.length}장</span>
          </button>
        </li>
      );
    }
    if (row.kind === 'stack') {
      return (
        <li key={row.key} style={{ display: 'contents' }}>
          <button
            type="button"
            className="card-stack"
            style={{ top: row.top, height: row.height }}
            aria-label={`${category.name}의 나머지 ${row.hidden}장 펼치기`}
            onClick={() => toggle(category)}
            onContextMenu={(e) => openMenu(e, `${category.name} 카테고리`, categoryMenu(category))}
          >
            <span className="stack-label">그 외 {row.hidden}장 · 누르면 펼쳐져요</span>
          </button>
        </li>
      );
    }
    const { card } = row;
    const icon = src(card);
    const out = face?.mode === 'view' && face.id === card.id;
    return (
      <li
        key={row.key}
        className={['card-row', row === lastRow && 'is-last', out && 'is-out', dragged?.id === card.id && 'is-dragging', flash === card.id && 'is-flash', selected === card.id && 'is-selected']
          .filter(Boolean)
          .join(' ')}
        style={{ top: row.top, '--slot': `${row.slot}px`, ...tint(category.color) } as CSSProperties}
      >
        <span className="card-edge" aria-hidden="true" />
        <button
          type="button"
          className="card-tab"
          data-card-id={card.id}
          title={card.title}
          onClick={() => {
            if (!reorder.justDragged.current) open(card);
          }}
          onContextMenu={(e) => openMenu(e, card.title, cardMenu(card, category))}
          onPointerDown={hits ? undefined : (e) => reorder.begin(e, 'card', card.id)}
          onPointerEnter={(e) => enterCard(card.id, e.currentTarget)}
          onPointerLeave={leaveCard}
          onKeyDown={(e) => cardKeys(e, card)}
          onKeyUp={(e) => cardKeys(e, card)}
        >
          <span className="card-tab-paper">
            {icon ? (
              <img className="card-icon" src={icon} alt="" draggable={false} onError={() => setBadIcons((before) => new Set(before).add(card.icon ?? ''))} />
            ) : (
              <span className="card-badge" aria-hidden="true">
                {card.badge}
              </span>
            )}
            <span className="card-title">{card.title}</span>
            {card.pinned && (
              <svg className="card-pin" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="고정함">
                <path d="M9 4h6l-1 6 3 3v2H7v-2l3-3z" />
                <path d="M12 15v6" />
              </svg>
            )}
          </span>
        </button>
      </li>
    );
  };

  const draggedCard = dragged?.type === 'card' ? find(dragged.id) : null;
  const draggedCategory = dragged?.type === 'category' ? categories.find((c) => c.id === dragged.id) : undefined;
  const empty = library !== null && count === 0 && !hits;
  // 높이를 잰 뒤에 서랍을 내보낸다 (처음 열릴 때 시안의 높이로 나왔다가 줄어들지 않게).
  const ready = status?.state === 'broken' || (library !== null && fit.height !== null);
  const coloringCategory = coloring ? categories.find((c) => c.id === coloring) : undefined;
  const newCategory = face?.mode === 'new' ? (categories.find((c) => c.id === face.categoryId) ?? categories[0]) : undefined;

  const actions = (
    <>
      <button
        type="button"
        className="icon-button"
        aria-label="카드 더하기"
        title="주소를 적어 카드를 더해요"
        disabled={!categories[0]}
        onClick={() => categories[0] && setFace({ mode: 'new', categoryId: categories[0].id })}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
          <path d="M12 5v14M5 12h14" />
        </svg>
      </button>
      <button type="button" className="icon-button" aria-label="더 보기" aria-haspopup="menu" title="카테고리 더하기, 즐겨찾기 가져오기" onClick={drawerMenu}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="2" />
          <circle cx="12" cy="12" r="2" />
          <circle cx="19" cy="12" r="2" />
        </svg>
      </button>
    </>
  );

  return (
    <DrawerFrame kind="links" title="링크" count={library ? `카드 ${count}장` : ''} actions={actions} height={fit.height} ready={ready} onState={search.onState}>
      {search.box}
      <div className={dropOver !== null ? 'card-tray is-drop-target' : 'card-tray'} data-mark={mark} onContextMenu={(e) => e.preventDefault()}>
        <div ref={scrollRef} className="card-scroll" data-testid="card-scroll">
          <ul className="card-list" style={{ height: layout.height + lastFace + (empty ? EMPTY_NOTE : 0) }} data-dragging={dragged ? dragged.type : undefined}>
            {hits && hits.length === 0 && (
              <li className="search-none links-none">
                <p className="paper-note">‘{search.text.trim()}’에 맞는 카드가 없어요</p>
                {elsewhere > 0 && (
                  <button type="button" className="button" onClick={goApps}>
                    앱 서랍에 {elsewhere}건 있어요
                  </button>
                )}
              </li>
            )}
            {rows.map(renderRow)}
            {empty && (
              <li className="links-empty" style={{ top: layout.height + 20 }}>
                <p className="paper-note">
                  주소를 복사해서 Ctrl+V로 붙여넣거나,
                  <br />
                  브라우저에서 끌어다 놓으세요
                </p>
                <button type="button" className="button" onClick={() => setImporting(true)}>
                  즐겨찾기 가져오기
                </button>
              </li>
            )}
          </ul>
        </div>
      </div>

      {dragged && (
        <div className="link-ghost" style={{ left: dragged.x - dragged.dx, top: dragged.y - dragged.dy }} aria-hidden="true">
          {draggedCard && (
            <span className="card-tab-paper" style={tint(draggedCard.category.color)}>
              <span className="card-badge">{draggedCard.card.badge}</span>
              <span className="card-title">{draggedCard.card.title}</span>
            </span>
          )}
          {draggedCategory && (
            <span className="guide-tab" style={tint(draggedCategory.color)}>
              <span className="guide-name">{draggedCategory.name}</span>
              <span className="guide-count">{draggedCategory.cards.length}장</span>
            </span>
          )}
        </div>
      )}

      {face?.mode === 'view' && faceCard && (
        <CardFaceView
          card={faceCard.card}
          category={faceCard.category}
          position={face.position}
          sticky={face.sticky}
          clip={settings?.links.faceClip ?? 'flower'}
          onOpen={() => {
            setFace(null);
            open(faceCard.card);
          }}
          onEdit={() => setFace({ mode: 'edit', id: face.id })}
          onPin={() => togglePin(faceCard.card)}
          onRemove={() => {
            setFace(null);
            removeCard(faceCard.card);
          }}
          onClose={() => setFace(null)}
          onPointerEnter={() => clearTimeout(peekOutTimer.current)}
          onPointerLeave={leaveCard}
        />
      )}
      {face?.mode === 'edit' && faceCard && (
        <CardFaceEdit
          key={face.id}
          card={faceCard.card}
          category={faceCard.category}
          categories={categories}
          onSave={(values) => saveCard(faceCard.card, faceCard.category, values)}
          onClose={() => setFace(null)}
        />
      )}
      {face?.mode === 'new' && newCategory && (
        <CardFaceEdit key="new" card={null} category={newCategory} categories={categories} onSave={(values) => saveCard(null, newCategory, values)} onClose={() => setFace(null)} />
      )}

      {toast.node}
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      {dialog && <NoteDialog key={dialog.title} spec={dialog} onClose={() => setDialog(null)} />}
      {coloringCategory && (
        <ColorDialog
          category={coloringCategory}
          palette={palette}
          onPick={(color) => invoke('category_update', { id: coloringCategory.id, patch: { color } })}
          onClose={() => setColoring(null)}
        />
      )}
      {importing && <ImportDialog onDone={imported} onClose={() => setImporting(false)} />}
    </DrawerFrame>
  );
}
