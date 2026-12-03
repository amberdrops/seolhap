// 켜 둔 탭 (설정의 `tab.show`). 하나만 켜면 다른 서랍은 탭도 단축키도 트레이 메뉴도 쓰지 않는다.
// 기준 구현은 src-tauri/src/settings.rs의 `TabShow`와 runner.rs의 `allows`다.

import type { DrawerKind, Settings } from './types';

export type TabShow = Settings['tab']['show'];

/** 이 서랍을 켜 두었는가. 설정을 아직 읽지 못했으면 둘 다 켠 것으로 본다 */
export function tabOn(show: TabShow | undefined, kind: DrawerKind): boolean {
  return show === undefined || show === 'both' || show === kind;
}

/** 켜 둔 탭의 수 (1 또는 2) */
export function tabCount(show: TabShow | undefined): 1 | 2 {
  return show === 'apps' || show === 'links' ? 1 : 2;
}
