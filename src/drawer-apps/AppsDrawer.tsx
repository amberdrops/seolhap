import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { ContextMenu, type MenuItem } from '../drawer/ContextMenu';
import { DrawerFrame } from '../drawer/DrawerFrame';
import { useDrawerFocus, useEscape, useHold } from '../drawer/escape';
import { NoteDialog, type DialogSpec } from '../drawer/NoteDialog';
import { useFitHeight } from '../drawer/useFitHeight';
import { useResultKeys, useSearch } from '../drawer/useSearch';
import { iconResolver, invoke, isIpcError, listen, onFileDrop, type IconResolver } from '../lib/ipc';
import { dropIndex, inside, moveTo } from '../lib/reorder';
import { searchApps, searchLinks } from '../lib/search';
import type { AddPathsResult, AppItem, Compartment, FileDropEvent, PickWhat } from '../lib/types';
import { tabOn } from '../lib/tabs';
import { useLibrary, useLibraryStatus, useSettings } from '../lib/useLibrary';
import { AppIcon, AppTile } from './AppTile';
import { useReorder, type Drag } from './useReorder';

// 앱 서랍: 칸막이로 나뉜 원목 서랍에 실행파일 바로가기를 담는다 (docs/02-ux-spec.md 3절).
// 데이터의 주인은 Rust다. 여기서는 그리고, 사용자가 한 일을 명령으로 보낸다.

const COMPARTMENT_NAME_MAX = 20;
const APP_NAME_MAX = 40;

interface Menu {
  x: number;
  y: number;
  label: string;
  items: MenuItem[];
}

interface Toast {
  text: string;
  tone: 'info' | 'error';
  key: number;
}

/** 서랍의 폭 (탭 열 56 + 몸체 704). tokens.css의 `--drawer-width` */
const FULL_WIDTH = 760;
/** 칸이 하나뿐일 때의 폭: 칸 한 열(301)과 열 사이(10)를 뺀다 */
const NARROW_WIDTH = 449;

/** 끄는 동안 "놓으면 이렇게 된다"를 그린다. */
function preview(compartments: Compartment[], drag: Drag | null): Compartment[] {
  if (!drag) return compartments;
  if (drag.type === 'compartment') {
    const moving = compartments.find((c) => c.id === drag.id);
    return moving ? moveTo(compartments, moving, drag.index) : compartments;
  }
  const item = compartments.flatMap((c) => c.items).find((i) => i.id === drag.id);
  if (!item || !drag.compartmentId || !compartments.some((c) => c.id === drag.compartmentId)) return compartments;
  return compartments.map((c) => {
    const rest = c.items.filter((i) => i.id !== drag.id);
    if (c.id !== drag.compartmentId) return rest.length === c.items.length ? c : { ...c, items: rest };
    return { ...c, items: moveTo([...rest, item], item, drag.index) };
  });
}

/** 칸 이름을 그 자리에서 고친다. Enter나 다른 곳을 누르면 바뀌고, Esc로 그만둔다. */
function RenameInput({ name, onDone }: { name: string; onDone: (next: string | null) => void }) {
  const [value, setValue] = useState(name);
  const done = useRef(false);
  const finish = (next: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(next);
  };

  useHold(true, 'edit');
  useDrawerFocus(true);
  useEscape(true, () => finish(null));

  return (
    <input
      type="text"
      className="text-input compartment-rename"
      aria-label="칸 이름"
      value={value}
      maxLength={COMPARTMENT_NAME_MAX}
      autoFocus
      onFocus={(e) => e.target.select()}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(value);
      }}
      onBlur={() => finish(value)}
    />
  );
}

export function AppsDrawer() {
  const library = useLibrary();
  const status = useLibraryStatus();
  const settings = useSettings();
  const search = useSearch({ kind: 'apps', label: '서랍 검색', placeholder: '검색', hotkey: settings?.hotkeys.apps });
  const root = useRef<HTMLDivElement>(null);

  const [icons, setIcons] = useState<IconResolver | null>(null);
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const [shaking, setShaking] = useState<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = useState<Menu | null>(null);
  const [dialog, setDialog] = useState<DialogSpec | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** 파일을 끌고 들어와 있다. 가리키는 칸의 id이고, 칸 밖이면 빈 문자열이다 */
  const [fileOver, setFileOver] = useState<string | null>(null);
  /** 파일 선택 창이 떠 있다 */
  const [picking, setPicking] = useState(false);
  /** 방향키로 고른 앱. 찾는 동안 아무것도 고르지 않았으면 첫 결과를 고른 것으로 친다 */
  const [picked, setPicked] = useState<string | null>(null);

  const compartments = useMemo(() => library?.apps.compartments ?? [], [library]);
  const count = compartments.reduce((sum, c) => sum + c.items.length, 0);
  const double = settings?.open.launchClick === 'double';
  // 칸이 하나뿐이면 두 번째 열 자리가 비므로 서랍을 한 열 폭으로 좁힌다 (2026-12-03 사용자 요청).
  // 데이터 파일을 읽지 못해 안내를 보이는 동안에는 좁히지 않는다 (안내 글이 좁은 서랍에 다 들어가지 않는다).
  const narrow = library !== null && compartments.length <= 1 && status?.state !== 'broken';
  const width = narrow ? NARROW_WIDTH : FULL_WIDTH;
  // 찾는 동안에는 서랍 크기를 그대로 둔다. 글자를 칠 때마다 창 높이가 바뀌면 출렁여 보인다.
  const fit = useFitHeight(search.active, { width });

  useHold(picking, 'pick');
  useHold(fileOver !== null, 'drop');

  // ── 알림 줄 ──

  const say = useCallback((text: string, tone: Toast['tone'] = 'info') => setToast({ text, tone, key: Date.now() }), []);
  const fail = useCallback((error: unknown) => say(isIpcError(error) ? error.message : '하지 못했어요. 다시 해 주세요', 'error'), [say]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.tone === 'error' ? 7000 : 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (shaking.size === 0) return;
    const timer = setTimeout(() => setShaking(new Set()), 700);
    return () => clearTimeout(timer);
  }, [shaking]);

  // ── 아이콘과 대상 파일 확인 ──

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

  const checkTargets = useCallback(() => {
    invoke('apps_missing').then(
      (ids) => setMissing(new Set(ids)),
      (error: unknown) => console.error('대상 파일을 확인하지 못했어요', error),
    );
  }, []);

  // 데이터가 바뀌었을 때와 서랍이 열릴 때마다 대상 파일이 있는지 다시 본다.
  useEffect(() => {
    if (library) checkTargets();
  }, [library, checkTargets]);

  useEffect(() => {
    const watching = listen('drawer://state', (state) => {
      if (state.kind === 'apps' && state.state === 'opening') checkTargets();
    });
    return () => void watching.then((stop) => stop());
  }, [checkTargets]);

  // ── 넣기 ──

  const reportAdded = useCallback(
    (result: AddPathsResult) => {
      const links = result.rejected.filter((r) => r.reason === 'link' && r.url);
      const others = result.rejected.filter((r) => !links.includes(r));
      const parts: string[] = [];
      if (others.length > 0) parts.push(others.length > 1 ? `${others[0].message} (${others.length}개)` : others[0].message);
      if (result.duplicates.length > 0) {
        setShaking(new Set(result.duplicates.map((d) => d.existingId)));
        parts.push('이미 서랍에 있어요');
      }
      if (parts.length > 0) say(parts.join(' · '), others.length > 0 ? 'error' : 'info');

      const category = library?.links.categories[0];
      if (links.length > 0 && category) {
        setDialog({
          kind: 'confirm',
          title: '웹 링크예요. 링크 서랍에 넣을까요?',
          body: links.map((l) => l.title ?? l.name).join(', '),
          confirm: '링크 서랍에 넣기',
          onConfirm: async () => {
            let added = 0;
            for (const link of links) {
              try {
                await invoke('link_add', { url: link.url!, title: link.title, categoryId: category.id });
                added += 1;
              } catch (error) {
                // 이미 있는 주소는 건너뛴다.
                if (!isIpcError(error) || error.code !== 'duplicate') throw error;
              }
            }
            say(added > 0 ? `링크 서랍의 ‘${category.name}’에 ${added}개를 넣었어요` : '이미 링크 서랍에 있어요');
          },
        });
      }
    },
    [library, say],
  );

  const addPaths = useCallback(
    (paths: string[], compartmentId: string, index?: number) => {
      if (paths.length === 0) return;
      invoke('app_add_paths', { paths, compartmentId, index }).then(reportAdded, fail);
    },
    [reportAdded, fail],
  );

  /** 파일 선택 창을 띄운다. 떠 있는 동안 서랍이 닫히지 않게 한다. */
  const pick = useCallback(async (what: PickWhat): Promise<string[]> => {
    setPicking(true);
    try {
      return await invoke('pick_files', { what });
    } finally {
      setPicking(false);
    }
  }, []);

  const pickAndAdd = (compartmentId: string) => {
    pick('apps').then((paths) => addPaths(paths, compartmentId), fail);
  };

  // 탐색기나 바탕화면에서 끌어다 놓기. 놓는 위치의 칸에 들어간다.
  const dropState = useRef({ compartments, addPaths });
  dropState.current = { compartments, addPaths };

  useEffect(() => {
    const compartmentAt = (x: number, y: number): HTMLElement | undefined =>
      [...(root.current?.querySelectorAll<HTMLElement>('[data-compartment-id]') ?? [])].find((el) => inside(el.getBoundingClientRect(), { x, y }));

    const handle = (event: FileDropEvent) => {
      if (event.type === 'leave') return setFileOver(null);
      const over = compartmentAt(event.x, event.y);
      if (event.type !== 'drop') return setFileOver(over?.dataset.compartmentId ?? '');

      setFileOver(null);
      const { compartments: now, addPaths: add } = dropState.current;
      const first = now[0];
      if (!first) return;
      if (!over) return add(event.paths, first.id);
      const tiles = [...over.querySelectorAll<HTMLElement>('[data-app-id]')].map((tile) => tile.getBoundingClientRect());
      add(event.paths, over.dataset.compartmentId ?? first.id, dropIndex(tiles, event));
    };

    const watching = onFileDrop(handle);
    return () => void watching.then((stop) => stop());
  }, []);

  // ── 실행 ──

  const askRelink = useCallback(
    (item: AppItem) => {
      setDialog({
        kind: 'confirm',
        title: '파일을 찾을 수 없어요',
        body: `‘${item.name}’의 실행파일이 옮겨졌거나 지워졌어요. 다시 연결할까요?`,
        confirm: '다시 연결',
        onConfirm: async () => {
          const [path] = await pick('app');
          if (!path) return;
          await invoke('app_relink', { id: item.id, path });
          say(`‘${item.name}’을 다시 연결했어요`);
        },
      });
    },
    [pick, say],
  );

  const launch = (item: AppItem) => {
    if (missing.has(item.id)) return askRelink(item);
    invoke('launch_app', { id: item.id }).catch((error: unknown) => {
      if (isIpcError(error) && error.code === 'target_missing') {
        checkTargets();
        askRelink(item);
      } else {
        // 실패하면 서랍을 닫지 않고 이유를 한 줄로 보여 준다.
        fail(error);
      }
    });
  };

  // ── 끌어서 순서 바꾸기 ──

  const reorder = useReorder(root, async (drag) => {
    try {
      if (drag.type === 'compartment') {
        if (compartments.findIndex((c) => c.id === drag.id) !== drag.index) await invoke('compartment_move', { id: drag.id, index: drag.index });
        return;
      }
      if (!drag.compartmentId) return;
      const from = compartments.find((c) => c.items.some((i) => i.id === drag.id));
      const same = from?.id === drag.compartmentId && from.items.findIndex((i) => i.id === drag.id) === drag.index;
      if (!same) await invoke('app_move', { id: drag.id, compartmentId: drag.compartmentId, index: drag.index });
    } catch (error) {
      fail(error);
    }
  });
  const shown = useMemo(() => preview(compartments, reorder.drag), [compartments, reorder.drag]);
  const dragged = reorder.drag;
  const draggedItem = dragged?.type === 'app' ? compartments.flatMap((c) => c.items).find((i) => i.id === dragged.id) : undefined;
  const draggedCompartment = dragged?.type === 'compartment' ? compartments.find((c) => c.id === dragged.id) : undefined;

  // ── 검색과 키보드 (docs/02-ux-spec.md 5절) ──

  /** 찾은 앱 (순위대로). 찾는 중이 아니면 null */
  const hits = useMemo(() => (search.active ? searchApps(compartments, search.tokens) : null), [compartments, search.active, search.tokens]);
  /** 이 서랍에 없을 때 링크 서랍에는 몇 건 있는가. 링크 서랍을 꺼 두었으면(설정의 `tab.show`) 알리지 않는다 */
  const linksOn = tabOn(settings?.tab.show, 'links');
  const elsewhere = useMemo(
    () => (linksOn && hits && hits.length === 0 ? searchLinks(library?.links.categories ?? [], search.tokens).length : 0),
    [linksOn, hits, library, search.tokens],
  );
  /** 화면에 놓인 순서 */
  const order = useMemo(() => (hits ? hits.map((hit) => hit.item.id) : shown.flatMap((c) => c.items.map((item) => item.id))), [hits, shown]);
  const selected = picked !== null && order.includes(picked) ? picked : (hits?.[0]?.item.id ?? null);

  // 검색어가 바뀌면 다시 첫 결과부터 고른다.
  useEffect(() => setPicked(null), [search.text]);

  const goLinks = () => void invoke('drawer_open', { kind: 'links', reason: 'click', search: search.text }).catch(fail);

  const tileOf = (id: string) => document.querySelector<HTMLElement>(`.apps-content [data-app-id="${id}"]`);
  const focusedTile = () => (document.activeElement instanceof HTMLElement ? document.activeElement.dataset.appId : undefined);

  const select = (id: string) => {
    // Tab으로 아이콘에 포커스를 옮겨 둔 사람에게는 포커스도 함께 옮긴다. 검색창에서 고를 때는 커서를 검색창에 둔다.
    const roving = focusedTile() !== undefined;
    setPicked(id);
    requestAnimationFrame(() => {
      const tile = tileOf(id);
      tile?.scrollIntoView({ block: 'nearest' });
      if (roving) tile?.focus({ preventScroll: true });
    });
  };

  useResultKeys(menu === null && dialog === null && renaming === null && !picking && !dragged, search, {
    horizontal: true,
    move: (dx, dy) => {
      if (order.length === 0) return;
      const focused = focusedTile();
      const from = focused !== undefined && order.includes(focused) ? focused : selected;
      if (from === null) return select(order[0]);
      const at = order.indexOf(from);
      const step = (by: number) => order[Math.max(0, Math.min(order.length - 1, at + by))];
      if (dx !== 0) return select(step(dx));
      // 위아래: 화면에서 그쪽 줄의 가장 가까운 아이콘으로 간다. 그쪽에 줄이 없으면 앞뒤 것으로 간다
      // (결과가 한 줄뿐이어도 ↑↓로 옮겨 다닐 수 있다).
      const boxes = order.map((id) => tileOf(id)?.getBoundingClientRect());
      const here = boxes[at];
      let best = -1;
      let bestScore = Infinity;
      boxes.forEach((box, index) => {
        if (!box || !here) return;
        const gap = (box.top - here.top) * dy;
        if (gap < 4) return;
        const score = gap * 1000 + Math.abs(box.left - here.left);
        if (score < bestScore) [best, bestScore] = [index, score];
      });
      select(best >= 0 ? order[best] : step(dy));
    },
    enter: () => {
      const item = selected === null ? undefined : compartments.flatMap((c) => c.items).find((i) => i.id === selected);
      if (item) launch(item);
      // 이 서랍에는 없고 링크 서랍에 있으면 그리로 넘어간다.
      else if (elsewhere > 0) goLinks();
    },
  });

  // ── 메뉴 ──

  const openMenu = (event: MouseEvent, label: string, items: MenuItem[]) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, label, items });
  };

  const appMenu = (item: AppItem, home: Compartment): MenuItem[] => {
    const others = compartments.filter((c) => c.id !== home.id);
    const items: MenuItem[] = [
      {
        label: '이름 바꾸기',
        onPick: () =>
          setDialog({
            kind: 'prompt',
            title: '이름 바꾸기',
            label: '서랍에 보일 이름',
            value: item.name,
            max: APP_NAME_MAX,
            confirm: '바꾸기',
            onConfirm: (name) => invoke('app_update', { id: item.id, patch: { name } }),
          }),
      },
      {
        label: '아이콘 바꾸기',
        onPick: () => {
          pick('icon')
            .then(([imagePath]) => (imagePath ? invoke('app_set_icon', { id: item.id, imagePath }) : undefined))
            .catch(fail);
        },
      },
    ];
    if (item.customIcon) {
      items.push({ label: '원래 아이콘으로', onPick: () => void invoke('app_set_icon', { id: item.id, imagePath: null }).catch(fail) });
    }
    items.push(
      {
        label: '다른 칸으로 옮기기',
        disabled: others.length === 0,
        onPick: () =>
          setDialog({
            kind: 'choose',
            title: `‘${item.name}’을 어느 칸으로 옮길까요?`,
            options: others.map((c) => ({
              label: c.name,
              onPick: () => invoke('app_move', { id: item.id, compartmentId: c.id, index: c.items.length }),
            })),
          }),
      },
      { label: '파일 위치 열기', onPick: () => void invoke('reveal_in_explorer', { id: item.id }).catch(fail) },
      {
        label: '지우기',
        danger: true,
        onPick: () =>
          setDialog({
            kind: 'confirm',
            title: `‘${item.name}’을 서랍에서 지울까요?`,
            body: '서랍에서만 빠져요. 프로그램은 지워지지 않아요.',
            confirm: '지우기',
            danger: true,
            onConfirm: () => invoke('app_remove', { id: item.id }),
          }),
      },
    );
    return items;
  };

  const removeCompartment = (compartment: Compartment) => {
    const others = compartments.filter((c) => c.id !== compartment.id);
    if (compartment.items.length === 0) {
      return setDialog({
        kind: 'confirm',
        title: `‘${compartment.name}’ 칸을 지울까요?`,
        confirm: '칸 지우기',
        danger: true,
        onConfirm: () => invoke('compartment_remove', { id: compartment.id, moveItemsTo: null }),
      });
    }
    setDialog({
      kind: 'choose',
      title: `‘${compartment.name}’ 칸을 지워요`,
      body: `안에 있는 앱 ${compartment.items.length}개를 어디로 옮길까요?`,
      options: [
        ...others.map((c) => ({
          label: `‘${c.name}’ 칸으로 옮기기`,
          onPick: () => invoke('compartment_remove', { id: compartment.id, moveItemsTo: c.id }),
        })),
        { label: '앱도 함께 지우기', danger: true, onPick: () => invoke('compartment_remove', { id: compartment.id, moveItemsTo: null }) },
      ],
    });
  };

  const compartmentMenu = (compartment: Compartment): MenuItem[] => [
    { label: '이름 바꾸기', onPick: () => setRenaming(compartment.id) },
    { label: '앱 넣기', onPick: () => pickAndAdd(compartment.id) },
    { label: '칸 지우기', danger: true, disabled: compartments.length < 2, onPick: () => removeCompartment(compartment) },
  ];

  const rename = (compartment: Compartment, next: string | null) => {
    setRenaming(null);
    const name = next?.trim();
    if (!name || name === compartment.name) return;
    invoke('compartment_update', { id: compartment.id, patch: { name } }).catch(fail);
  };

  const addCompartment = () =>
    setDialog({
      kind: 'prompt',
      title: '칸 더하기',
      label: '새 칸의 이름',
      value: '',
      max: COMPARTMENT_NAME_MAX,
      confirm: '더하기',
      onConfirm: (name) => invoke('compartment_add', { name }),
    });

  // ── 그리기 ──

  // 데이터 파일을 읽지 못했을 때는 내용 대신 안내만 보이므로 높이를 기다리지 않는다.
  const ready = status?.state === 'broken' || (library !== null && fit.height !== null);
  const src = (item: AppItem) => (item.icon && icons ? icons(item.icon) : null);

  const actions = (
    <button type="button" className="icon-button" aria-label="칸 더하기" title="칸을 더해요" onClick={addCompartment}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="4" y="4" width="16" height="16" rx="2" />
        <path d="M12 8.5v7M8.5 12h7" />
      </svg>
    </button>
  );

  return (
    <DrawerFrame kind="apps" title="앱" count={library ? `실행파일 ${count}개` : ''} actions={actions} height={fit.height} width={width} ready={ready} onState={search.onState}>
      {search.box}
      <div ref={fit.scroller} className="apps-scroll" onContextMenu={(e) => e.preventDefault()}>
        <div ref={fit.content} className={narrow ? 'apps-content is-narrow' : 'apps-content'}>
          {/* 찾는 동안: 맞는 앱만 칸 구분 없이 한 격자로 보여 준다 */}
          {hits && hits.length > 0 && (
            <section className="compartment search-results" aria-label="찾은 앱">
              <div className="compartment-head">
                <span className="compartment-label" data-testid="found">
                  찾은 앱 {hits.length}개
                </span>
              </div>
              <div className="app-grid app-grid-wide">
                {hits.map(({ item, compartment }) => (
                  <AppTile
                    key={item.id}
                    item={item}
                    src={src(item)}
                    missing={missing.has(item.id)}
                    shaking={shaking.has(item.id)}
                    dragging={false}
                    double={double}
                    selected={selected === item.id}
                    onLaunch={() => launch(item)}
                    onMenu={(e) => openMenu(e, item.name, appMenu(item, compartment))}
                  />
                ))}
              </div>
            </section>
          )}
          {hits && hits.length === 0 && (
            <div className="search-none">
              <p className="paper-note">‘{search.text.trim()}’에 맞는 앱이 없어요</p>
              {elsewhere > 0 && (
                <button type="button" className="button" onClick={goLinks}>
                  링크 서랍에 {elsewhere}건 있어요
                </button>
              )}
            </div>
          )}

          <div ref={root} className="compartments" data-dragging={dragged ? dragged.type : undefined} hidden={hits !== null}>
            {(hits ? [] : shown).map((compartment) => (
              <section
                key={compartment.id}
                className={['compartment', fileOver === compartment.id && 'is-drop-target', dragged?.id === compartment.id && 'is-dragging'].filter(Boolean).join(' ')}
                data-compartment-id={compartment.id}
                aria-label={`${compartment.name} 칸`}
                onContextMenu={(e) => openMenu(e, `${compartment.name} 칸`, compartmentMenu(compartment))}
              >
                <div className="compartment-head">
                  {renaming === compartment.id ? (
                    <RenameInput name={compartment.name} onDone={(next) => rename(compartment, next)} />
                  ) : (
                    <button
                      type="button"
                      className="compartment-label"
                      title="두 번 누르면 이름을 고쳐요. 끌면 칸을 옮겨요"
                      onDoubleClick={() => setRenaming(compartment.id)}
                      onPointerDown={(e) => reorder.begin(e, 'compartment', compartment.id)}
                    >
                      {compartment.name}
                    </button>
                  )}
                  <button
                    type="button"
                    className="icon-button compartment-add"
                    aria-label={`${compartment.name} 칸에 앱 넣기`}
                    title="실행파일이나 바로가기를 골라 넣어요"
                    onClick={() => pickAndAdd(compartment.id)}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                  </button>
                </div>
                <div className="app-grid">
                  {compartment.items.map((item) => (
                    <AppTile
                      key={item.id}
                      item={item}
                      src={src(item)}
                      missing={missing.has(item.id)}
                      shaking={shaking.has(item.id)}
                      dragging={dragged?.id === item.id}
                      double={double}
                      selected={selected === item.id}
                      onLaunch={() => {
                        if (!reorder.justDragged.current) launch(item);
                      }}
                      onMenu={(e) => openMenu(e, item.name, appMenu(item, compartment))}
                      onPointerDown={(e) => reorder.begin(e, 'app', item.id)}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>

          {library && count === 0 && !hits && <p className="paper-note empty-note">실행파일이나 바로가기를 여기로 끌어다 놓으세요</p>}
        </div>
      </div>

      {dragged && (
        <div className="drag-ghost" style={{ left: dragged.x - dragged.dx, top: dragged.y - dragged.dy, width: dragged.width }} aria-hidden="true">
          {draggedItem && (
            <span className="app-tile">
              <AppIcon src={src(draggedItem)} />
              <span className="app-name">{draggedItem.name}</span>
            </span>
          )}
          {draggedCompartment && <span className="compartment-label">{draggedCompartment.name}</span>}
        </div>
      )}

      {toast && (
        <p key={toast.key} className={toast.tone === 'error' ? 'toast toast-error' : 'toast'} role={toast.tone === 'error' ? 'alert' : 'status'}>
          {toast.text}
        </p>
      )}
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      {dialog && <NoteDialog key={dialog.title} spec={dialog} onClose={() => setDialog(null)} />}
    </DrawerFrame>
  );
}
