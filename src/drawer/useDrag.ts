import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { movedEnough, type Point } from '../lib/reorder';
import { useEscape, useHold } from './escape';

// 끌어서 순서 바꾸기의 뼈대. 두 서랍이 함께 쓴다. 포인터 이벤트로 직접 구현한다
// (서랍 창에서는 HTML5 드래그로 안의 것을 옮길 수 없다. docs/03-architecture.md 1절).
//
// 누른 채 조금(6px) 움직이면 끌기가 시작된다. 끄는 동안 화면은 "놓으면 이렇게 된다"를 미리 그리고,
// 놓으면 `onDrop`이 Rust에 옮기라고 알린다. Esc로 그만둔다.
// 어디에 놓이는지(`locate`)는 서랍마다 다르다: 앱 서랍은 칸과 아이콘의 사각형으로, 링크 서랍은 줄 배치로 찾는다.

/** 끌고 있는 것. `T`는 놓으면 들어갈 자리다 */
export type DragState<K extends string, T> = {
  type: K;
  id: string;
  /** 포인터 위치 */
  x: number;
  y: number;
  /** 누른 곳이 끌리는 것의 왼쪽 위에서 떨어진 거리 */
  dx: number;
  dy: number;
  width: number;
  height: number;
} & T;

interface Pending<K> {
  type: K;
  id: string;
  pointerId: number;
  start: Point;
  rect: DOMRect;
}

/**
 * @param root 포인터를 붙잡을 바깥 틀. 끄는 동안 다시 그려져도 바뀌지 않는 요소여야 한다
 * @param locate 포인터가 가리키는 놓을 자리. 놓을 곳 밖이면 null (마지막으로 가리킨 자리를 그대로 둔다)
 * @param nowhere 아직 아무 데도 가리킨 적이 없을 때의 자리
 */
export function useDrag<K extends string, T extends object>(
  root: RefObject<HTMLElement | null>,
  locate: (type: K, id: string, point: Point) => T | null,
  nowhere: T,
  onDrop: (drag: DragState<K, T>) => Promise<void>,
) {
  const [drag, setDrag] = useState<DragState<K, T> | null>(null);
  const pending = useRef<Pending<K> | null>(null);
  const current = useRef<DragState<K, T> | null>(null);
  const target = useRef<T>(nowhere);
  /** 끌기가 막 끝났다. 뒤따르는 클릭을 실행으로 치지 않는다 */
  const justDragged = useRef(false);
  const stop = useRef<() => void>(() => undefined);
  const latest = useRef({ locate, nowhere, onDrop });
  latest.current = { locate, nowhere, onDrop };

  const update = (next: DragState<K, T> | null) => {
    current.current = next;
    setDrag(next);
  };

  const cancel = useCallback(() => {
    stop.current();
    pending.current = null;
    update(null);
  }, []);

  const begin = useCallback((event: ReactPointerEvent<HTMLElement>, type: K, id: string) => {
    if (event.button !== 0 || pending.current) return;
    const start = { x: event.clientX, y: event.clientY };
    pending.current = { type, id, pointerId: event.pointerId, start, rect: event.currentTarget.getBoundingClientRect() };
    target.current = latest.current.nowhere;

    const move = (e: PointerEvent) => {
      const p = pending.current;
      if (!p || e.pointerId !== p.pointerId) return;
      const point = { x: e.clientX, y: e.clientY };
      const before = current.current;
      if (!before && !movedEnough(p.start, point)) return;
      if (!before) {
        // 창 밖으로 나가도 놓는 것을 알 수 있게 포인터를 붙잡는다. 끌리는 요소는 다시 그려지며
        // 바뀔 수 있으니 바뀌지 않는 바깥 틀이 붙잡는다.
        try {
          root.current?.setPointerCapture(p.pointerId);
        } catch {
          // 붙잡지 못해도 창 안에서는 끌 수 있다.
        }
      }
      // 놓을 곳 밖으로 나가 있으면 마지막으로 가리킨 자리를 그대로 둔다.
      target.current = latest.current.locate(p.type, p.id, point) ?? target.current;
      update({
        type: p.type,
        id: p.id,
        ...point,
        dx: p.start.x - p.rect.left,
        dy: p.start.y - p.rect.top,
        width: p.rect.width,
        height: p.rect.height,
        ...target.current,
      });
    };

    const up = (e: PointerEvent) => {
      const p = pending.current;
      if (!p || e.pointerId !== p.pointerId) return;
      stop.current();
      pending.current = null;
      const dropped = current.current;
      if (!dropped) return; // 움직이지 않았다. 클릭이다.
      justDragged.current = true;
      setTimeout(() => (justDragged.current = false), 0);
      // 옮겨진 데이터가 올 때까지 미리 그린 모습을 그대로 둔다. 먼저 지우면 제자리로 튀었다 돌아온다.
      void latest.current.onDrop(dropped).finally(() => update(null));
    };

    stop.current = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      try {
        root.current?.releasePointerCapture(event.pointerId);
      } catch {
        // 붙잡지 않았으면 놓을 것도 없다.
      }
      stop.current = () => undefined;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => stop.current(), []);
  useHold(drag !== null, 'drag');
  useEscape(drag !== null, cancel);

  return { drag, begin, justDragged };
}
