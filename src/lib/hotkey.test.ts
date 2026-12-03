import { describe, expect, it } from 'vitest';
import { captureMessage, comboFromKey, type KeyPress } from './hotkey';

const press = (code: string, mods: Partial<KeyPress> = {}): KeyPress => ({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

describe('comboFromKey', () => {
  it('기본 단축키와 같은 글을 만든다', () => {
    expect(comboFromKey(press('Space', { ctrlKey: true, altKey: true }))).toEqual({ ok: true, combo: 'Ctrl+Alt+Space' });
    expect(comboFromKey(press('KeyL', { ctrlKey: true, altKey: true }))).toEqual({ ok: true, combo: 'Ctrl+Alt+L' });
  });

  it('보조 글쇠는 Ctrl, Alt, Shift 순서로 적는다', () => {
    expect(comboFromKey(press('F9', { shiftKey: true, altKey: true, ctrlKey: true }))).toEqual({ ok: true, combo: 'Ctrl+Alt+Shift+F9' });
    expect(comboFromKey(press('Digit1', { altKey: true }))).toEqual({ ok: true, combo: 'Alt+1' });
    expect(comboFromKey(press('ArrowUp', { ctrlKey: true, shiftKey: true }))).toEqual({ ok: true, combo: 'Ctrl+Shift+ArrowUp' });
    expect(comboFromKey(press('Numpad3', { ctrlKey: true }))).toEqual({ ok: true, combo: 'Ctrl+Numpad3' });
  });

  it('보조 글쇠만 누른 동안에는 기다린다', () => {
    for (const code of ['ControlLeft', 'AltRight', 'ShiftLeft', 'MetaLeft']) {
      expect(comboFromKey(press(code, { ctrlKey: true }))).toEqual({ ok: false, why: 'waiting' });
    }
  });

  it('Ctrl이나 Alt 없이는 받지 않는다', () => {
    expect(comboFromKey(press('KeyA'))).toEqual({ ok: false, why: 'no-modifier' });
    expect(comboFromKey(press('KeyA', { shiftKey: true }))).toEqual({ ok: false, why: 'no-modifier' });
  });

  it('Windows 글쇠가 든 조합과 쓸 수 없는 글쇠는 받지 않는다', () => {
    expect(comboFromKey(press('KeyD', { metaKey: true, ctrlKey: true }))).toEqual({ ok: false, why: 'windows-key' });
    for (const code of ['Enter', 'Tab', 'Escape', 'Backspace', 'F25', 'F0', 'IntlRo']) {
      expect(comboFromKey(press(code, { ctrlKey: true, altKey: true }))).toEqual({ ok: false, why: 'unsupported' });
    }
  });

  it('받지 못한 까닭마다 말이 있다', () => {
    for (const why of ['waiting', 'no-modifier', 'windows-key', 'unsupported'] as const) {
      expect(captureMessage(why)).toMatch(/요$/);
    }
  });
});
