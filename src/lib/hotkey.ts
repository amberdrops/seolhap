// 설정 창에서 누른 글쇠를 단축키 글("Ctrl+Alt+Space")로 바꾼다.
// 글의 꼴은 Rust의 global-shortcut 플러그인이 읽는 것이다 (docs/03-architecture.md 6절).
// 그 플러그인은 글쇠 이름으로 KeyboardEvent.code의 값(Space, F9, ArrowUp, Numpad1)과
// 글자·숫자 한 자(L, 1)를 받는다 (global-hotkey 0.7의 해석 표에서 확인).

export interface KeyPress {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

export type Capture =
  | { ok: true; combo: string }
  /** 아직 Ctrl, Alt 같은 보조 글쇠만 눌렀다. 이어서 누르기를 기다린다 */
  | { ok: false; why: 'waiting' }
  /** Ctrl이나 Alt 없이 눌렀다. 글자를 칠 때마다 서랍이 열리면 안 된다 */
  | { ok: false; why: 'no-modifier' }
  /** Windows 글쇠가 든 조합은 Windows가 쓴다 */
  | { ok: false; why: 'windows-key' }
  /** 단축키로 쓸 수 없는 글쇠 (Enter, Tab, Esc 등) */
  | { ok: false; why: 'unsupported' };

const MODIFIER_CODES = /^(Control|Alt|Shift|Meta|OS)(Left|Right)?$/;

/** 그대로 글쇠 이름으로 쓰는 code 값 */
const NAMED = new Set([
  'Space',
  'Backquote',
  'Minus',
  'Equal',
  'BracketLeft',
  'BracketRight',
  'Backslash',
  'Semicolon',
  'Quote',
  'Comma',
  'Period',
  'Slash',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Insert',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]);

/** code를 단축키 글의 글쇠 이름으로. 쓸 수 없는 글쇠면 null */
function keyName(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit(\d)$/.exec(code);
  if (digit) return digit[1];
  const fn = /^F(\d{1,2})$/.exec(code);
  if (fn) return Number(fn[1]) >= 1 && Number(fn[1]) <= 24 ? code : null;
  if (/^Numpad\d$/.test(code)) return code;
  return NAMED.has(code) ? code : null;
}

/** 누른 글쇠를 단축키 글로 바꾼다. 보조 글쇠는 늘 Ctrl, Alt, Shift 순서로 적는다. */
export function comboFromKey(press: KeyPress): Capture {
  if (MODIFIER_CODES.test(press.code)) return { ok: false, why: 'waiting' };
  if (press.metaKey) return { ok: false, why: 'windows-key' };
  const key = keyName(press.code);
  if (!key) return { ok: false, why: 'unsupported' };
  if (!press.ctrlKey && !press.altKey) return { ok: false, why: 'no-modifier' };
  const parts = [press.ctrlKey && 'Ctrl', press.altKey && 'Alt', press.shiftKey && 'Shift', key].filter(Boolean);
  return { ok: true, combo: parts.join('+') };
}

/** 받지 못한 까닭을 화면에 보일 말로 */
export function captureMessage(why: Exclude<Capture, { ok: true }>['why']): string {
  switch (why) {
    case 'waiting':
      return '쓸 조합을 눌러 주세요. Esc를 누르면 그만둬요';
    case 'no-modifier':
      return 'Ctrl이나 Alt와 함께 눌러 주세요';
    case 'windows-key':
      return 'Windows 글쇠가 든 조합은 쓸 수 없어요';
    case 'unsupported':
      return '이 글쇠는 단축키로 쓸 수 없어요';
  }
}
