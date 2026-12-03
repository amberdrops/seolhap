import { useEffect, useRef, useState } from 'react';
import { invoke, listen, type Unlisten } from '../lib/ipc';
import type { DrawerKind, DrawerPhase, DrawerState, Edge } from '../lib/types';

/** 이 서랍 창이 그릴 상태. 열려 있는 서랍이 이 창이 아니면 닫힌 것으로 본다. */
export interface DrawerView {
  state: DrawerPhase;
  pinned: boolean;
  slide: boolean;
  tabTop: number;
  /** 탭이 붙은 가장자리. 왼쪽이면 틀을 좌우로 뒤집어 그린다 */
  edge: Edge;
}

const CLOSED: DrawerView = { state: 'closed', pinned: false, slide: true, tabTop: 56, edge: 'right' };

/**
 * 열림·닫힘 상태의 주인은 Rust(hover.rs)다. 창은 뜨자마자 한 번 묻고, 그 뒤로는 이벤트를 따른다.
 * 처음에는 닫힌 모습으로 그려 두었다가 상태를 받으면 미끄러져 나온다.
 *
 * 앱 서랍은 내용에 맞는 높이를 Rust에 알린 뒤에 `ready`를 켠다. 높이가 정해지기 전에
 * 서랍이 나오면 나오는 도중에 창 높이가 바뀌어 보인다.
 */
export function useDrawerState(kind: DrawerKind, ready = true, onState?: (state: DrawerState) => void): DrawerView {
  const [view, setView] = useState<DrawerView>(CLOSED);
  const watcher = useRef(onState);
  watcher.current = onState;

  useEffect(() => {
    // 준비되기 전에는 묻지 않는다. `drawer_state`는 Rust에 "그릴 준비가 됐다"는 알림이기도 하다.
    if (!ready) return;
    let alive = true;
    let unlisten: Unlisten | undefined;

    const apply = (next: DrawerState) => {
      if (!alive) return;
      // 검색창이 함께 듣는다 (검색하려고 열었는가, 넘겨받은 검색어, 닫히면 검색어 지우기).
      watcher.current?.(next);
      const mine = next.kind === kind;
      setView((prev) => ({
        state: mine ? next.state : 'closed',
        pinned: mine && next.pinned,
        slide: next.slide,
        tabTop: mine ? next.tabTop : prev.tabTop,
        edge: next.edge ?? prev.edge,
      }));
    };

    // 이벤트를 먼저 듣고 나서 지금 상태를 묻는다. 그 사이에 바뀐 것을 놓치지 않는다.
    listen('drawer://state', apply)
      .then((stop) => {
        if (!alive) return stop();
        unlisten = stop;
        return invoke('drawer_state').then(apply);
      })
      .catch((error: unknown) => console.error('서랍 상태를 읽지 못했어요', error));

    return () => {
      alive = false;
      unlisten?.();
    };
  }, [kind, ready]);

  return view;
}
