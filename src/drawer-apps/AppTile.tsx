import { useState, type MouseEvent, type PointerEvent } from 'react';
import type { AppItem } from '../lib/types';

// 앱 하나. 54×54 받침 위의 아이콘과 그 아래 이름 (docs/02-ux-spec.md 3절 "구성").

/** 아이콘 파일이 없을 때 그리는 그림 */
function PlainIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <path d="M4 9h16" />
    </svg>
  );
}

/** 대상 파일이 없다는 표시 */
function MissingMark() {
  return (
    <svg className="app-missing-mark" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="9" fill="currentColor" />
      <path d="M10 5.5v5.5M10 14.2v.3" stroke="#fff" strokeWidth="2" strokeLinecap="round" fill="none" />
    </svg>
  );
}

export function AppIcon({ src, missing }: { src: string | null; missing?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <span className="app-icon">
      {src && failed !== src ? <img src={src} alt="" width="32" height="32" draggable={false} onError={() => setFailed(src)} /> : <PlainIcon />}
      {missing && <MissingMark />}
    </span>
  );
}

interface Props {
  item: AppItem;
  src: string | null;
  /** 대상 파일이 없다 */
  missing: boolean;
  /** 이미 있는 앱을 또 넣으려 했을 때 잠깐 흔든다 */
  shaking: boolean;
  /** 끌려가는 중이다. 놓일 자리에 흐리게 그린다 */
  dragging: boolean;
  /** 두 번 눌러야 실행하는가 (설정의 `open.launchClick`) */
  double: boolean;
  /** 키보드로 골라 둔 것인가 (방향키). Enter로 실행한다 */
  selected?: boolean;
  onLaunch: () => void;
  onMenu: (event: MouseEvent) => void;
  /** 끌어서 옮기기의 시작. 찾는 동안에는 옮길 수 없어서 없다 */
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void;
}

export function AppTile({ item, src, missing, shaking, dragging, double, selected, onLaunch, onMenu, onPointerDown }: Props) {
  const classes = ['app-tile', missing && 'is-missing', shaking && 'is-shaking', dragging && 'is-dragging', selected && 'is-selected'].filter(Boolean).join(' ');
  return (
    <button
      type="button"
      className={classes}
      data-app-id={item.id}
      // 이름이 길어 잘렸을 때 전체 이름을 보여 준다.
      title={missing ? `${item.name} (파일을 찾을 수 없어요)` : item.name}
      onClick={double ? undefined : onLaunch}
      onDoubleClick={double ? onLaunch : undefined}
      // 두 번 눌러 실행하는 설정이어도 키보드의 Enter는 한 번이면 된다.
      onKeyDown={
        double
          ? (e) => {
              if (e.key === 'Enter' && !e.repeat) onLaunch();
            }
          : undefined
      }
      onContextMenu={onMenu}
      onPointerDown={onPointerDown}
    >
      <AppIcon src={src} missing={missing} />
      <span className="app-name">{item.name}</span>
    </button>
  );
}
