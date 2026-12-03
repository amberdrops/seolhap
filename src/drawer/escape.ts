import { useEffect, useRef } from 'react';
import { invoke } from '../lib/ipc';

// 서랍 안에서 열려 있는 것들(메뉴, 쪽지 창, 이름 고치기, 끌기)의 Esc와 닫힘 막기.
//
// Esc는 맨 나중에 열린 것부터 닫는다. 닫을 것이 없을 때만 서랍이 닫힌다.
// 서랍 창은 보통 포커스가 없어서 Esc를 Rust가 전역 단축키로 잡는다. 그때 무언가 열려 있으면
// (닫힘을 막아 둔 동안이면) Rust는 서랍을 닫지 않고 `drawer://esc`를 보낸다.

type Handler = () => void;

const stack: Handler[] = [];

/** 맨 위의 것을 닫는다. 닫을 것이 없었으면 false */
export function handleEscape(): boolean {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top();
  return true;
}

/** 열려 있는 동안 Esc를 받는다. */
export function useEscape(active: boolean, onEscape: Handler): void {
  const latest = useRef(onEscape);
  latest.current = onEscape;

  useEffect(() => {
    if (!active) return;
    const handler = () => latest.current();
    stack.push(handler);
    return () => {
      const at = stack.lastIndexOf(handler);
      if (at >= 0) stack.splice(at, 1);
    };
  }, [active]);
}

function report(error: unknown): void {
  console.error('서랍 명령이 실패했어요', error);
}

/**
 * 열려 있는 동안 서랍이 저절로 닫히지 않게 막는다 (마우스가 나가도, 바깥을 눌러도).
 * `why`마다 따로 센다 (docs/03-architecture.md 4절 `drawer_hold`).
 */
export function useHold(active: boolean, why: string): void {
  useEffect(() => {
    if (!active) return;
    void invoke('drawer_hold', { hold: true, why }).catch(report);
    return () => void invoke('drawer_hold', { hold: false, why }).catch(report);
  }, [active, why]);
}

/**
 * 글자를 입력하는 동안 서랍 창에 포커스를 가져온다. 끝나면 쓰던 창에 돌려준다.
 * 서랍 창은 평소에 포커스를 받지 않는다 (docs/02-ux-spec.md 2절 "포커스").
 */
export function useDrawerFocus(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    // 포커스를 쓰는 것이 여럿일 수 있다 (검색창에 글을 치다가 이름 고치는 창을 연다).
    // 쓰기 시작할 때마다 청하고(이미 가져와 있으면 Rust가 그대로 둔다), 마지막 것이 끝날 때 돌려준다.
    focusUsers += 1;
    void invoke('drawer_focus', { focus: true }).catch(report);
    return () => {
      if (--focusUsers === 0) void invoke('drawer_focus', { focus: false }).catch(report);
    };
  }, [active]);
}

/** 이 창에서 포커스를 쓰고 있는 것의 수 (창마다 따로 센다) */
let focusUsers = 0;
