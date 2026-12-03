import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { invoke, listen } from '../lib/ipc';
import { parseQuery, type Token } from '../lib/search';
import type { DrawerKind, DrawerState, HotkeyStatus } from '../lib/types';
import { useDrawerFocus, useEscape } from './escape';

// 검색창과 결과 고르기. 두 서랍이 함께 쓴다 (docs/02-ux-spec.md 5절).
//
// 검색어는 창이 들고 있고, 걸러 내는 일(src/lib/search.ts)은 서랍마다 한다.
// 서랍 창은 평소에 포커스를 받지 않는다. 검색창을 누르거나 단축키로 열었을 때만 포커스를 가져와 글자를 받는다.
// 글자를 치는 동안 커서는 검색창에 머문다. 결과는 방향키로 "고르고" Enter로 연다.
// (아이콘이나 카드로 포커스를 옮기면 한글 입력기가 꺼져서, 이어 친 글자가 영문으로 들어온다.)

function report(error: unknown): void {
  console.error('서랍 명령이 실패했어요', error);
}

interface Options {
  kind: DrawerKind;
  /** 화면 낭독기가 읽는 이름 */
  label: string;
  placeholder: string;
  /** 이 서랍을 여는 단축키 (설정의 `hotkeys`). 검색창 오른쪽에 적는다 */
  hotkey: string | undefined;
}

export interface Search {
  /** 검색창에 적힌 글 그대로 */
  text: string;
  /** 낱말로 나눈 검색어 */
  tokens: Token[];
  /** 찾는 중인가 (검색어에 낱말이 하나라도 있다) */
  active: boolean;
  /** 검색창. 서랍 내용의 맨 위에 그린다 */
  box: ReactNode;
  /** 서랍 틀에 넘긴다 (`DrawerFrame`의 `onState`) */
  onState: (state: DrawerState) => void;
  /** 검색창 안에서 일어난 일인가 */
  owns: (target: EventTarget | null) => boolean;
}

export function useSearch({ kind, label, placeholder, hotkey }: Options): Search {
  const [text, setText] = useState('');
  /** 글자를 받으려고 창의 포커스를 가져와 있는가 */
  const [typing, setTyping] = useState(false);
  const [input, setInput] = useState<HTMLInputElement | null>(null);
  const [hotkeys, setHotkeys] = useState<HotkeyStatus | null>(null);
  /** 지난번 상태에서 본 것. 바뀐 순간에만 따른다 (같은 상태가 여러 번 온다) */
  const seen = useRef<{ search: string | null; focus: boolean }>({ search: null, focus: false });
  const field = useRef<HTMLInputElement | null>(null);
  field.current = input;

  useDrawerFocus(typing);
  // Esc: 검색어가 있으면 먼저 검색어를 지운다. 한 번 더 누르면 서랍이 닫힌다.
  useEscape(text !== '', () => setText(''));

  useEffect(() => {
    let alive = true;
    invoke('hotkey_status').then(
      (status) => alive && setHotkeys(status),
      (error: unknown) => console.error('단축키 상태를 읽지 못했어요', error),
    );
    const watching = listen('hotkeys://status', (status) => alive && setHotkeys(status));
    return () => {
      alive = false;
      void watching.then((stop) => stop());
    };
  }, []);

  // 포커스를 가져오면 커서를 검색창에 둔다. 검색창이 나중에 그려져도(데이터를 읽는 중) 그때 둔다.
  useEffect(() => {
    if (typing && input && document.activeElement !== input) input.focus({ preventScroll: true });
  }, [typing, input]);

  const onState = useCallback(
    (state: DrawerState) => {
      const showing = state.kind === kind && (state.state === 'opening' || state.state === 'open');
      if (!showing) {
        // 닫히면 검색어를 지우고 포커스를 놓는다. 다음에 열 때는 처음 모습이다.
        seen.current = { search: null, focus: false };
        setText('');
        setTyping(false);
        field.current?.blur();
        return;
      }
      // 다른 서랍에서 검색어를 들고 넘어왔다.
      if (state.search !== null && state.search !== seen.current.search) setText(state.search);
      // 검색하려고 열었다 (단축키). 포커스는 Rust가 이미 가져왔다.
      if (state.focusSearch && !seen.current.focus) setTyping(true);
      seen.current = { search: state.search, focus: state.focusSearch };
    },
    [kind],
  );

  /** 검색창을 눌렀다. 포커스를 가져온다. 이미 가져온 줄 아는데 그 사이 다른 창으로 넘어갔을 수 있으니 한 번 더 청한다 */
  const wake = () => {
    if (typing) void invoke('drawer_focus', { focus: true }).catch(report);
    else setTyping(true);
  };

  const tokens = useMemo(() => parseQuery(text), [text]);
  const owns = useCallback((target: EventTarget | null) => target !== null && target === field.current, []);
  const mine = hotkey && hotkeys ? hotkeys[kind] : true;

  const box = (
    <label className="search-box" onPointerDown={wake}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <circle cx="11" cy="11" r="7" />
        <path d="M20 20l-4-4" />
      </svg>
      <span className="visually-hidden">{label}</span>
      <input
        ref={setInput}
        type="text"
        className="search-input"
        value={text}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => setText(e.target.value)}
        onFocus={wake}
      />
      {text !== '' && (
        <button
          type="button"
          className="icon-button search-clear"
          aria-label="검색어 지우기"
          title="검색어를 지워요 (Esc)"
          onClick={() => {
            setText('');
            input?.focus({ preventScroll: true });
          }}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      )}
      {hotkey && (
        <span
          className={mine ? 'search-key' : 'search-key is-off'}
          title={mine ? '이 단축키로 서랍을 열고 닫아요' : '다른 프로그램이 쓰고 있어서 이 단축키는 지금 쓸 수 없어요'}
          data-testid="hotkey"
        >
          {hotkey}
        </span>
      )}
    </label>
  );

  return { text, tokens, active: tokens.length > 0, box, onState, owns };
}

export interface ResultKeys {
  /** 방향키. `dx`는 좌우(−1, 0, 1), `dy`는 위아래 */
  move: (dx: number, dy: number) => void;
  /** Enter: 고른 것을 연다 */
  enter: () => void;
  /** Space: 고른 카드를 꺼낸다 (링크 서랍). 한 일이 있으면 true */
  space?: () => boolean;
  /** 좌우 방향키도 쓰는가 (앱 서랍의 격자) */
  horizontal?: boolean;
}

const isTextField = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/**
 * 결과를 키보드로 고르고 연다. 커서가 검색창에 있어도, 아이콘이나 카드에 있어도 듣는다.
 * 메뉴나 편집 창이 열려 있는 동안에는 `active`를 꺼서 듣지 않는다.
 */
export function useResultKeys(active: boolean, search: Search, keys: ResultKeys): void {
  const latest = useRef({ active, search, keys });
  latest.current = { active, search, keys };

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const now = latest.current;
      // 한글을 조합하는 중의 키는 입력기의 것이다.
      if (!now.active || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
      const inSearch = now.search.owns(e.target);
      if (!inSearch && isTextField(e.target)) return;
      const onButton = !inSearch && e.target instanceof HTMLElement && e.target.closest('button, a') !== null;
      // 검색어가 있을 때 검색창 안의 좌우 방향키와 Space는 글을 고치는 데 쓴다.
      const editing = inSearch && now.search.text !== '';

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (e.shiftKey) return;
        e.preventDefault();
        now.keys.move(0, e.key === 'ArrowDown' ? 1 : -1);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (!now.keys.horizontal || editing || e.shiftKey) return;
        e.preventDefault();
        now.keys.move(e.key === 'ArrowRight' ? 1 : -1, 0);
      } else if (e.key === 'Enter') {
        // 단추 위에서의 Enter는 그 단추를 누르는 것이다.
        if (onButton) return;
        e.preventDefault();
        now.keys.enter();
      } else if (e.key === ' ') {
        if (onButton || editing || !now.keys.space) return;
        if (now.keys.space()) e.preventDefault();
      }
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, []);
}
