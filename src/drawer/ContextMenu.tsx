import { useLayoutEffect, useRef, useState } from 'react';
import { useEscape, useHold } from './escape';

// 오른쪽 클릭 메뉴. 두 서랍이 함께 쓴다 (docs/02-ux-spec.md 3절 "고치기").
// 열려 있는 동안에는 서랍이 닫히지 않는다. 바깥을 누르거나 Esc를 누르면 닫힌다.

export interface MenuItem {
  label: string;
  onPick: () => void;
  disabled?: boolean;
  /** 지우기처럼 되돌릴 수 없는 일 */
  danger?: boolean;
}

interface Props {
  /** 누른 자리 (창 안의 좌표) */
  x: number;
  y: number;
  /** 무엇의 메뉴인가. 화면 낭독기가 읽는다 */
  label: string;
  items: MenuItem[];
  onClose: () => void;
}

export function ContextMenu({ x, y, label, items, onClose }: Props) {
  const menu = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: x, top: y });

  useHold(true, 'menu');
  useEscape(true, onClose);

  // 서랍 밖으로 나가지 않게 당긴다.
  useLayoutEffect(() => {
    const el = menu.current;
    const frame = el?.closest<HTMLElement>('.drawer-inside')?.getBoundingClientRect();
    if (!el || !frame) return;
    const margin = 8;
    setAt({
      left: Math.max(frame.left + margin, Math.min(x, frame.right - el.offsetWidth - margin)),
      top: Math.max(frame.top + margin, Math.min(y, frame.bottom - el.offsetHeight - margin)),
    });
  }, [x, y]);

  return (
    <div
      className="menu-scrim"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={menu} className="menu" role="menu" aria-label={label} style={at}>
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            className={item.danger ? 'menu-item menu-item-danger' : 'menu-item'}
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onPick();
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
    </div>
  );
}
