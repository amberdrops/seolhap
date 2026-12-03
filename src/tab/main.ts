// 탭 창. 프레임워크 없이 만든다 (항상 떠 있는 창이라 가벼워야 한다).
// 머무르기 상태 기계(dwell.ts)를 탭 단추에 잇고, 창 폭 전환과 세로 끌기를 Rust에 알린다.

import '../styles/tokens.css';
import '../styles/base.css';
import './tab.css';
import { applyAssets } from '../lib/assets';
import { invoke, isTauri, listen } from '../lib/ipc';
import { applyMotion } from '../lib/motion';
import { tabOn } from '../lib/tabs';
import type { DrawerKind, Settings } from '../lib/types';
import { Dwell } from './dwell';

/** 탭이 들어가는 시간. 다 들어간 뒤에 창의 보이는 폭을 줄인다 (docs/02-ux-spec.md 1절). */
const RETRACT_MS = 120;
/** 탭 창이 다시 보인 직후 마우스 알림을 듣지 않는 시간. 아래 `tab://visibility` 참고. */
const QUIET_MS = 250;
/**
 * 서랍을 열라고 한 뒤, 탭이 나와 있던 모습을 지키는 시간.
 *
 * Rust는 서랍이 미끄러져 나와 탭 자리를 덮은 뒤에 탭 창을 숨긴다 (runner.rs의 `TAB_HANDOVER_MS`, 200ms).
 * 그 사이 서랍 창이 탭 창 위에 올라와 마우스가 탭을 떠난 것으로 알려지는데, 그때 탭이 들어가 버리면
 * 서랍이 나오는 옆에서 탭이 거꾸로 움직인다. 탭 창이 숨을 때(`tab://visibility`)까지 그대로 둔다.
 * 열리지 않았을 때(꺼 둔 서랍 등)를 대비해 이 시간이 지나면 마우스가 정말 떠났는지 다시 본다.
 */
const HANDOVER_MS = 400;
/** 이만큼 위아래로 움직여야 끌기로 본다. 그 전에는 클릭이다. */
const DRAG_THRESHOLD = 6;

const root = document.documentElement;
const tabs = [...document.querySelectorAll<HTMLButtonElement>('.edge-tab')];
const kindOf = (el: HTMLElement): DrawerKind => el.dataset.kind as DrawerKind;

if (!isTauri()) root.classList.add('browser-mode');
// 설정을 읽기 전에 기본 나무 종류의 에셋을 입혀 둔다. 읽으면 그 종류로 다시 입힌다 (아래 `apply`).
applyAssets(undefined);

function report(error: unknown): void {
  console.error('[tab] 명령이 실패했어요', error);
}

// ── 보이는 폭 전환 ─────────────────────────────────────────
// 창은 늘 나온 두께만큼의 폭이고, 쉬는 동안에는 Rust가 가장자리 쪽 띠만 보이게 잘라 둔다.
// 탭이 나오면 창 전체를 보이게 하고, 다 들어간 뒤에 다시 자른다.
// 움직임 자체는 창 안에서 CSS가 만든다 (docs/03-architecture.md 1절).

let windowOut = false;
let shrinkTimer: ReturnType<typeof setTimeout> | undefined;
let lastTab: DrawerKind = 'apps';

function widen(tab: DrawerKind): void {
  clearTimeout(shrinkTimer);
  shrinkTimer = undefined;
  lastTab = tab;
  if (windowOut) return;
  windowOut = true;
  invoke('tab_pointer', { tab, phase: 'enter' }).catch(report);
}

function shrinkSoon(): void {
  if (!windowOut || shrinkTimer) return;
  shrinkTimer = setTimeout(() => {
    shrinkTimer = undefined;
    windowOut = false;
    invoke('tab_pointer', { tab: lastTab, phase: 'leave' }).catch(report);
  }, RETRACT_MS);
}

// ── 머무르기 ───────────────────────────────────────────────

// ── 처음 사용 안내 ─────────────────────────────────────────
// 서랍을 세 번 열 때까지, 탭이 나와 있는 동안 그 옆에 말풍선을 보인다 (docs/02-ux-spec.md 1절).
// 몇 번 열었는지는 Rust가 세어 설정(`hints.dwellHintShown`)에 적는다.

/** 이만큼 열고 나면 안내를 더 보이지 않는다. Rust의 `settings::HINT_OPENS`와 같은 값이다 */
const HINT_OPENS = 3;
const hint = document.querySelector<HTMLElement>('.tab-hint');
let hintLeft = false;

function showHint(tab: DrawerKind | null): void {
  if (!hint) return;
  if (tab) hint.dataset.tab = tab;
  hint.classList.toggle('is-shown', tab !== null && hintLeft);
}

function writeHint(settings: Settings): void {
  hintLeft = settings.hints.dwellHintShown < HINT_OPENS;
  if (!hint) return;
  const hover = settings.open.mode === 'hover';
  hint.querySelector('.tab-hint-title')!.textContent = hover ? `${settings.open.dwellMs / 1000}초 머무르면 열려요` : '클릭하면 열려요';
  hint.querySelector('.tab-hint-body')!.textContent = hover ? '스쳐 지나가면 반응하지 않아요.\n클릭하면 바로 열려요.' : '머무르기로 여는 방식은 설정에서 켤 수 있어요.';
  if (!hintLeft) hint.classList.remove('is-shown');
}

const dwell = new Dwell<DrawerKind>({
  onChange(tab, phase) {
    for (const el of tabs) {
      const mine = kindOf(el) === tab;
      el.classList.toggle('is-out', mine);
      el.classList.toggle('is-counting', mine && phase === 'counting');
    }
    showHint(tab);
    if (tab) widen(tab);
    else shrinkSoon();
  },
  onOpen(tab, reason) {
    handoverUntil = performance.now() + HANDOVER_MS;
    invoke('drawer_open', { kind: tab, reason }).catch(report);
  },
});

// ── 서랍에 넘겨주기 ────────────────────────────────────────

let handoverUntil = 0;
let handoverTimer: ReturnType<typeof setTimeout> | undefined;

function endHandover(): void {
  handoverUntil = 0;
  clearTimeout(handoverTimer);
  handoverTimer = undefined;
}

/** 마우스가 탭을 떠났다. 서랍에 넘겨주는 중이면 탭을 그대로 두고, 그 시간이 지난 뒤에 다시 본다. */
function out(el: HTMLElement): void {
  const wait = handoverUntil - performance.now();
  if (wait <= 0) {
    dwell.leave(kindOf(el));
    return;
  }
  clearTimeout(handoverTimer);
  handoverTimer = setTimeout(() => {
    endHandover();
    if (!el.matches(':hover')) dwell.leave(kindOf(el));
  }, wait);
}

let quietUntil = 0;

function over(el: HTMLElement): void {
  if (drag || performance.now() < quietUntil) return;
  dwell.enter(kindOf(el));
}

// ── 세로 끌기 ──────────────────────────────────────────────
// 탭을 누른 채 위아래로 움직이면 탭 창이 따라온다. 화면 좌표의 차이만 쓰므로
// 창이 움직이는 중에도 값이 흔들리지 않는다.

interface Drag {
  el: HTMLButtonElement;
  pointerId: number;
  startY: number;
  /** 끌기 시작할 때의 세로 위치. Rust에서 받아 오기 전에는 null */
  startOffset: number | null;
  moved: boolean;
  next: number | null;
  frame: number;
}

let drag: Drag | null = null;
let suppressClick = false;

function setOffset(offsetY: number): void {
  invoke('tab_set_offset', { offsetY }).catch(report);
  // 브라우저 모드에는 움직일 창이 없으니 탭 묶음을 대신 옮겨 보여 준다.
  if (!isTauri()) root.style.setProperty('--tab-offset-y', `${Math.max(0, offsetY)}px`);
}

function flushDrag(): void {
  if (!drag) return;
  drag.frame = 0;
  if (drag.next !== null) setOffset(drag.next);
  drag.next = null;
}

function startDrag(el: HTMLButtonElement, e: PointerEvent): void {
  if (e.button !== 0) return;
  dwell.press();
  const started: Drag = { el, pointerId: e.pointerId, startY: e.screenY, startOffset: null, moved: false, next: null, frame: 0 };
  drag = started;
  el.setPointerCapture(e.pointerId);
  invoke('tab_get_offset')
    .then((offset) => (started.startOffset = offset))
    .catch(report);
}

function moveDrag(e: PointerEvent): void {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const dy = e.screenY - drag.startY;
  if (!drag.moved) {
    if (Math.abs(dy) < DRAG_THRESHOLD) return;
    drag.moved = true;
    root.classList.add('is-dragging');
  }
  if (drag.startOffset === null) return;
  drag.next = drag.startOffset + dy;
  drag.frame ||= requestAnimationFrame(flushDrag);
}

function endDrag(e: PointerEvent): void {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const ended = drag;
  drag = null;
  cancelAnimationFrame(ended.frame);
  if (ended.next !== null) setOffset(ended.next);
  root.classList.remove('is-dragging');
  if (ended.moved) {
    // 끌고 나서 손을 떼면 click이 따라온다. 그 클릭으로 서랍이 열리면 안 된다.
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 0);
  }
  if (!ended.el.matches(':hover')) out(ended.el);
}

for (const el of tabs) {
  el.addEventListener('mouseenter', () => over(el));
  // 조용한 시간에 놓친 들어옴은 다음 움직임에서 잡는다.
  el.addEventListener('mousemove', () => {
    if (dwell.tab !== kindOf(el)) over(el);
  });
  el.addEventListener('mouseleave', () => {
    if (!drag) out(el);
  });
  el.addEventListener('pointerdown', (e) => startDrag(el, e));
  el.addEventListener('pointermove', moveDrag);
  el.addEventListener('pointerup', endDrag);
  el.addEventListener('pointercancel', endDrag);
  el.addEventListener('click', () => {
    if (!suppressClick) dwell.click(kindOf(el));
  });
}

// ── 설정과 이벤트 ──────────────────────────────────────────

/**
 * 켜 둔 탭만 보인다 (설정의 `tab.show`). 꺼 둔 탭의 단추는 숨기고, 탭 창의 높이는 Rust가 탭 수에 맞춘다
 * (placement.rs의 `tab_window_height`). 탭이 하나면 그 탭이 늘 첫 자리다 (tab.css의 `data-tabs`).
 */
function showTabs(show: Settings['tab']['show']): void {
  if (root.dataset.tabs === show) return;
  root.dataset.tabs = show;
  // 나와 있던 탭이 꺼질 수 있다. 세던 것을 그만두고 쉬는 상태로 돌린다.
  dwell.reset();
  for (const el of tabs) el.hidden = !tabOn(show, kindOf(el));
}

function apply(settings: Settings): void {
  showTabs(settings.tab.show);
  root.style.setProperty('--tab-rest', `${settings.tab.restThickness}px`);
  dwell.configure({ mode: settings.open.mode, dwellMs: settings.open.dwellMs });
  root.style.setProperty('--dwell-ring-ms', `${dwell.ringMs}ms`);
  applyMotion(settings);
  applyAssets(settings.appearance.theme);
  writeHint(settings);
}

async function start(): Promise<void> {
  await listen('tab://visibility', ({ visible }) => {
    // 서랍이 탭 자리를 덮기도 전에 닫히면 탭 창은 숨지 않은 채로 "다시 보임"만 온다.
    const handing = handoverUntil > 0;
    endHandover();
    if (visible) {
      // 서랍이 닫히면 탭 창이 마우스 바로 아래에 다시 나타날 수 있다. 그때 오는
      // 들어옴 알림으로 세기 시작하면 닫자마자 다시 열린다. 마우스가 실제로 움직일 때까지 기다린다.
      quietUntil = performance.now() + QUIET_MS;
    }
    if (!visible || handing) {
      // 서랍이 열려 탭 창이 숨었다 (또는 숨기 전에 서랍이 닫혔다). Rust가 보이는 폭을 쉬는 두께로 되돌려 둔다.
      dwell.reset();
      clearTimeout(shrinkTimer);
      shrinkTimer = undefined;
      windowOut = false;
    }
  });
  await listen('settings://changed', apply);
  apply(await invoke('settings_get'));
  // 왼쪽 가장자리에 붙었으면 좌우를 뒤집어 그린다 (tab.css의 `data-edge`).
  // 브라우저 모드에서는 주소의 `?edge=left`로 본다.
  await listen('anchor://changed', ({ edge }) => (root.dataset.edge = edge));
  root.dataset.edge = (await invoke('anchor_get'))?.edge ?? 'right';
}

start().catch((error: unknown) => console.warn('[tab] 설정을 읽지 못해 기본값으로 돌아요', error));
