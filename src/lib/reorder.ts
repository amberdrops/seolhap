// 끌어서 순서 바꾸기에 쓰는 계산 (docs/03-architecture.md 1절).
// 서랍 창에서는 HTML5 드래그가 동작하지 않아서 포인터 이벤트로 직접 구현한다.
// 여기에는 화면을 모르는 순수한 계산만 둔다. 포인터를 듣는 일은 서랍 화면이 한다.

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

/** 이만큼 움직여야 끌기로 본다. 그보다 적으면 클릭이다 */
export const DRAG_THRESHOLD = 6;

export function movedEnough(from: Point, to: Point): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) >= DRAG_THRESHOLD;
}

export function inside(box: Box, point: Point): boolean {
  return point.x >= box.left && point.x < box.left + box.width && point.y >= box.top && point.y < box.top + box.height;
}

/**
 * 격자(왼쪽에서 오른쪽, 위에서 아래)에 놓인 것들 사이에서 포인터가 가리키는 끼워 넣을 자리.
 * `boxes`는 끌고 있는 것을 뺀 나머지의 사각형이고 화면 순서대로다. 돌려주는 값은 그 나머지 사이의 자리(0~길이)다.
 *
 * 포인터가 어떤 것의 윗줄에 있거나, 같은 줄에서 그것의 가운데보다 왼쪽에 있으면 그 앞이다.
 */
export function dropIndex(boxes: Box[], point: Point): number {
  const at = boxes.findIndex((box) => point.y < box.top || (point.y < box.top + box.height && point.x < box.left + box.width / 2));
  return at < 0 ? boxes.length : at;
}

/** 목록에서 하나를 빼서 `index` 자리에 넣은 새 목록. `index`는 뺀 뒤의 자리다 */
export function moveTo<T>(list: T[], item: T, index: number): T[] {
  const rest = list.filter((other) => other !== item);
  rest.splice(Math.max(0, Math.min(index, rest.length)), 0, item);
  return rest;
}
