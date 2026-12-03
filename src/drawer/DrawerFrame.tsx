import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { invoke, isTauri, listen } from '../lib/ipc';
import type { DrawerKind, DrawerState } from '../lib/types';
import { applyAssets } from '../lib/assets';
import { applyMotion } from '../lib/motion';
import { playSound } from '../lib/sound';
import { tabOn } from '../lib/tabs';
import { useLibraryStatus, useSettings } from '../lib/useLibrary';
import { handleEscape } from './escape';
import { handleBox } from './handle';
import { LibraryNotice } from './LibraryNotice';
import { useDrawerState } from './useDrawerState';

// 두 서랍 창이 함께 쓰는 틀: 탭 열, 원목 몸체, 손잡이, 제목 줄.
// 모양은 reference/mockup.html, 치수와 동작은 docs/02-ux-spec.md 2절.

const TABS: { kind: DrawerKind; label: string }[] = [
  { kind: 'apps', label: '앱' },
  { kind: 'links', label: '링크' },
];

/** 시안의 손잡이 자리 (서랍 위에서) */
const HANDLE_TOP: Record<DrawerKind, number> = { apps: 300, links: 580 };

function report(error: unknown): void {
  console.error('서랍 명령이 실패했어요', error);
}

interface Props {
  kind: DrawerKind;
  title: string;
  /** 제목 오른쪽의 개수 표시. 예: "실행파일 12개" */
  count: string;
  /** 제목 줄 오른쪽, 고정 단추 앞에 놓을 단추 */
  actions?: ReactNode;
  /**
   * 내용에 맞춘 서랍 높이 (앱 서랍). 진짜 창에서는 Rust가 창 높이를 맞추고,
   * 창이 없는 브라우저 모드에서는 이 값으로 그린다.
   */
  height?: number | null;
  /** 서랍의 폭 (탭 열까지). 주지 않으면 시안의 폭(760)이다. 진짜 창에서는 Rust가 창 폭도 이 값에 맞춘다 */
  width?: number;
  /** 그릴 준비가 됐는가. false인 동안에는 열렸다는 알림을 듣지 않아 서랍이 나오지 않는다 */
  ready?: boolean;
  /** 서랍 상태가 올 때마다 그대로 받는다 (검색창이 쓴다: `useSearch`의 `onState`) */
  onState?: (state: DrawerState) => void;
  children: ReactNode;
}

export function DrawerFrame({ kind, title, count, actions, height, width, ready = true, onState, children }: Props) {
  const view = useDrawerState(kind, ready, onState);
  const status = useLibraryStatus();
  const settings = useSettings();
  const body = useRef<HTMLElement>(null);

  // 설정의 "움직임 줄이기"와 나무 종류를 따른다.
  useEffect(() => {
    if (!settings) return;
    applyMotion(settings);
    applyAssets(settings.appearance.theme);
  }, [settings]);

  // 서랍이 나오기 시작할 때 여는 소리를 낸다 (설정에서 켰고 소리 파일이 있을 때만).
  const soundOn = settings?.behavior.sound ?? false;
  useEffect(() => {
    if (view.state === 'opening') playSound('sound-open', soundOn);
    // 소리 설정을 바꿨다고 소리를 내지는 않는다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.state]);
  const [bodyHeight, setBodyHeight] = useState(0);

  // 손잡이 자리는 서랍의 실제 높이와 탭 열의 위치로 정한다.
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setBodyHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // 탭 열에는 켜 둔 탭만 둔다 (설정의 `tab.show`). 이 서랍의 탭은 늘 있다.
  const show = settings?.tab.show;
  const tabs = TABS.filter((tab) => tab.kind === kind || tabOn(show, tab.kind));
  const handle = bodyHeight > 0 ? handleBox(bodyHeight, view.tabTop, HANDLE_TOP[kind], tabs.length) : null;
  // 데이터 파일을 읽지 못했으면 어떻게 할지 정할 때까지 서랍 내용 대신 안내만 보인다.
  const broken = status?.state === 'broken';

  useEffect(() => {
    const root = document.documentElement;
    if (!isTauri()) root.classList.add('browser-mode');

    // 마우스가 창을 드나드는 것을 Rust에 알린다. 닫힘 지연은 Rust가 센다.
    const enter = () => void invoke('drawer_pointer', { inside: true }).catch(report);
    const leave = () => void invoke('drawer_pointer', { inside: false }).catch(report);
    // Esc는 맨 나중에 열린 것부터 닫는다 (메뉴, 쪽지 창, 검색어). 닫을 것이 없으면 서랍을 닫는다.
    const escape = () => {
      if (!handleEscape()) void invoke('drawer_close', { reason: 'esc' }).catch(report);
    };
    // 서랍이 열려 있는 동안의 Esc는 Rust가 전역 단축키로 잡는다. 무언가 열려 있거나 글자를 받는 중이면
    // 서랍을 닫지 않고 `drawer://esc`로 이 창에 묻는다. 고정해 둔 동안에는 잡지 않으므로 창이 직접 받는다.
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') escape();
    };
    const esc = listen('drawer://esc', escape);
    // 창 안이지만 서랍이 그려지지 않은 투명한 곳을 누르면 바깥을 누른 것으로 본다.
    // 누른 것이 그 자리에서 사라지기도 한다 (메뉴나 꺼낸 카드의 바깥을 눌러 닫을 때). 사라진 뒤에는
    // 부모를 따라 올라갈 수 없으니, 누른 순간의 경로로 서랍 안이었는지 본다.
    const press = (e: PointerEvent) => {
      const inDrawer = e.composedPath().some((el) => el instanceof Element && el.matches('.drawer-body, .drawer-tabs'));
      if (!inDrawer) void invoke('drawer_close', { reason: 'outside' }).catch(report);
    };

    root.addEventListener('mouseenter', enter);
    root.addEventListener('mouseleave', leave);
    window.addEventListener('keydown', key);
    window.addEventListener('pointerdown', press);
    return () => {
      void esc.then((stop) => stop());
      root.removeEventListener('mouseenter', enter);
      root.removeEventListener('mouseleave', leave);
      window.removeEventListener('keydown', key);
      window.removeEventListener('pointerdown', press);
    };
  }, []);

  const pickTab = (picked: DrawerKind) => {
    // 열린 쪽 탭을 다시 누르면 닫고, 다른 탭을 누르면 서랍을 바꾼다.
    const request =
      picked === kind
        ? invoke('drawer_close', { reason: 'tab' })
        : invoke('drawer_open', { kind: picked, reason: 'click' });
    request.catch(report);
  };

  return (
    <div
      className="drawer"
      data-kind={kind}
      data-state={view.state}
      data-edge={view.edge}
      data-slide={view.slide ? 'on' : 'off'}
      style={{ ...(height ? { '--drawer-height': `${height}px` } : null), ...(width ? { '--drawer-width': `${width}px` } : null) } as CSSProperties}
    >
      <nav className="drawer-tabs" aria-label="서랍" style={{ top: view.tabTop }}>
        {tabs.map((tab) => (
          <button
            key={tab.kind}
            type="button"
            className="drawer-tab"
            aria-label={`${tab.label} 서랍`}
            aria-current={tab.kind === kind ? 'true' : undefined}
            onClick={() => pickTab(tab.kind)}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      {/* 제목 줄에는 "앱", "링크"만 적는다 (2026-12-03 사용자 결정). 읽어 주는 이름은 "앱 서랍"처럼 그대로 둔다 */}
      <section ref={body} className="drawer-body wood-wall-wide" aria-label={`${title} 서랍`}>
        {/* 앞판의 황동 손잡이. 장식이다. 놓을 자리가 없으면 그리지 않는다. */}
        {handle && <div className="drawer-handle brass" aria-hidden="true" style={{ top: handle.top, height: handle.height }} />}

        <div className="drawer-inside wood-floor">
          <header className="drawer-head">
            <h1 className="drawer-title">{title}</h1>
            <div className="drawer-head-side">
              <span className="drawer-count" data-testid="count">
                {broken ? '' : count}
              </span>
              {!broken && actions}
              <button
                type="button"
                className="icon-button"
                aria-label="설정"
                title="설정을 열어요"
                onClick={() => void invoke('settings_open').catch(report)}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              </button>
              <button
                type="button"
                className="pin-button"
                aria-pressed={view.pinned}
                aria-label="서랍 고정"
                title={view.pinned ? '고정을 풀어요' : '마우스가 나가도 열어 둬요'}
                onClick={() => void invoke('drawer_pin', { pinned: !view.pinned }).catch(report)}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M9 4h6l-1 6 3 3v2H7v-2l3-3z" />
                  <path d="M12 15v6" />
                </svg>
              </button>
            </div>
          </header>
          {status && <LibraryNotice status={status} />}
          {!broken && children}
        </div>
      </section>
    </div>
  );
}
