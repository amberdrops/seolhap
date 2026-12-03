// 설정의 "움직임 줄이기"를 창에 입힌다. 켜면 html에 `reduce-motion`이 붙고,
// 스타일은 OS의 동작 줄이기(`prefers-reduced-motion`)일 때와 같은 모습으로 그린다
// (docs/02-ux-spec.md 2절: 미끄러짐 없이 80ms 페이드).

import type { Settings } from './types';

export function applyMotion(settings: Settings): void {
  document.documentElement.classList.toggle('reduce-motion', settings.behavior.reduceMotion);
}
