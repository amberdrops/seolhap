import { useId, useState, type CSSProperties, type FormEvent } from 'react';
import { useDrawerFocus, useEscape, useHold } from '../drawer/escape';
import { inkOnTint, isHexColor, PAPER_GUIDE, pickInk } from '../lib/color';
import { isIpcError } from '../lib/ipc';
import type { Category } from '../lib/types';

// 카테고리 색 고르기 (docs/02-ux-spec.md 4절 "카테고리 색").
// 기본 색 8개 가운데 고르거나 직접 색을 고른다. 고른 색을 입힌 가이드 카드 탭을 미리 보여 준다.

/** 기본 색의 이름. 설정에서 색 목록을 바꿨으면 이름 대신 색 값을 보인다 */
const NAMES: Record<string, string> = {
  '#3e7a6f': '청록',
  '#3d6b8c': '파랑',
  '#44617a': '남색',
  '#6b5a8c': '보라',
  '#8c4a6b': '자주',
  '#a3563a': '벽돌',
  '#5a7a3a': '올리브',
  '#6b5440': '회갈',
};

interface Props {
  category: Category;
  /** 설정의 기본 색 목록 */
  palette: string[];
  onPick: (color: string) => Promise<unknown>;
  onClose: () => void;
}

export function ColorDialog({ category, palette, onPick, onClose }: Props) {
  const titleId = useId();
  const [color, setColor] = useState(category.color.toLowerCase());
  /** 직접 적는 칸의 글. 색 꼴이 될 때만 `color`에 반영한다 */
  const [typed, setTyped] = useState(category.color.toLowerCase());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  useHold(true, 'dialog');
  useEscape(true, onClose);
  // 색 값을 적을 수 있게 창에 포커스를 가져온다.
  useDrawerFocus(true);

  const choose = (next: string) => {
    setColor(next.toLowerCase());
    setTyped(next.toLowerCase());
    setProblem('');
  };

  const type = (text: string) => {
    setTyped(text);
    const value = text.trim().startsWith('#') ? text.trim() : `#${text.trim()}`;
    if (isHexColor(value)) setColor(value.toLowerCase());
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem('');
    onPick(color)
      .then(onClose)
      .catch((error: unknown) => {
        setProblem(isIpcError(error) ? error.message : '색을 바꾸지 못했어요. 다시 해 주세요');
        setBusy(false);
      });
  };

  const typedOk = isHexColor(typed.trim().startsWith('#') ? typed.trim() : `#${typed.trim()}`);
  const swatches = palette.filter(isHexColor).map((c) => c.toLowerCase());

  return (
    <div className="dialog-scrim">
      <form className="paper-note dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onSubmit={submit}>
        <h2 id={titleId} className="dialog-title">
          ‘{category.name}’의 색 바꾸기
        </h2>

        <div className="color-preview" aria-hidden="true">
          <span className="guide-tab" style={{ '--category-color': color, '--tint-ink': inkOnTint(PAPER_GUIDE, color) } as CSSProperties}>
            <span className="guide-name">{category.name}</span>
            <span className="guide-count">{category.cards.length}장</span>
          </span>
        </div>

        <div className="swatches" role="group" aria-label="기본 색">
          {swatches.map((swatch) => (
            <button
              key={swatch}
              type="button"
              className="swatch"
              aria-pressed={swatch === color}
              style={{ '--swatch': swatch, '--swatch-ink': pickInk(swatch, '#ffffff') } as CSSProperties}
              onClick={() => choose(swatch)}
            >
              {NAMES[swatch] ?? swatch}
            </button>
          ))}
        </div>

        <div className="dialog-field">
          <span id={`${titleId}-custom`}>직접 고르기</span>
          <div className="color-custom">
            <input type="color" aria-label="색 고르기" value={color} onChange={(e) => choose(e.target.value)} />
            <input
              type="text"
              className="text-input"
              aria-labelledby={`${titleId}-custom`}
              placeholder="#rrggbb"
              maxLength={7}
              spellCheck={false}
              value={typed}
              onChange={(e) => type(e.target.value)}
            />
          </div>
        </div>

        {(problem || !typedOk) && (
          <p className="dialog-problem" role="alert">
            {problem || '색은 #3d6b8c처럼 적어 주세요'}
          </p>
        )}

        <div className="dialog-actions">
          <button type="submit" className="button button-primary" disabled={busy || !typedOk}>
            바꾸기
          </button>
          <button type="button" className="button" onClick={onClose}>
            그만두기
          </button>
        </div>
      </form>
    </div>
  );
}
