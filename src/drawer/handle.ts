// 앞판 손잡이의 자리 (장식).
//
// 시안의 자리(앱 서랍은 위에서 300, 링크 서랍은 580)에 높이 140으로 둔다. 다만 앱 서랍은 높이가
// 내용에 따라 달라지고(최소 360), 탭이 화면 아래쪽에 있으면 서랍이 위로 당겨져 탭 열이 내려온다.
// 그럴 때 손잡이가 탭 열과 겹치지 않게, 탭 열 아래나 위의 빈 곳으로 옮기고 모자라면 줄인다.

const TAB_HEIGHT = 112;
const TAB_GAP = 8;
const GAP = 12; // 탭 열, 서랍 모서리와 띄우는 거리
const WALL = 22; // 서랍 벽 두께
const FULL = 140;
const SHORTEST = 40; // 이보다 짧게는 그리지 않는다

export interface HandleBox {
  top: number;
  height: number;
}

/**
 * @param height 서랍 높이
 * @param tabTop 서랍 안에서 탭 열이 시작하는 세로 위치
 * @param preferredTop 시안의 손잡이 자리
 * @param tabs 탭 열에 놓인 탭의 수 (설정에서 하나만 켜 두면 1). 탭 112, 간격 8
 */
export function handleBox(height: number, tabTop: number, preferredTop: number, tabs = 2): HandleBox | null {
  const first = WALL + GAP;
  const last = height - WALL - GAP;
  const tabsStart = tabTop - GAP;
  const tabsEnd = tabTop + TAB_HEIGHT * tabs + TAB_GAP * (tabs - 1) + GAP;

  const fits = preferredTop >= first && preferredTop + FULL <= last;
  const clear = preferredTop + FULL <= tabsStart || preferredTop >= tabsEnd;
  if (fits && clear) return { top: preferredTop, height: FULL };

  // 탭 열의 아래와 위 가운데 더 길게 그릴 수 있는 쪽에 둔다. 같으면 아래다.
  const below = Math.min(FULL, last - tabsEnd);
  const above = Math.min(FULL, tabsStart - first);
  if (Math.max(below, above) < SHORTEST) return null;
  return below >= above ? { top: tabsEnd, height: below } : { top: tabsStart - above, height: above };
}
