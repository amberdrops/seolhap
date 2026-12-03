import { useCallback, type RefObject } from 'react';
import { useDrag, type DragState } from '../drawer/useDrag';
import { dropIndex, inside, type Box, type Point } from '../lib/reorder';

// 앱과 칸을 끌어서 순서를 바꾼다. 포인터를 듣는 뼈대는 두 서랍이 함께 쓰는 `src/drawer/useDrag.ts`에 있고,
// 여기서는 앱 서랍에서 "어디에 놓이는가"만 정한다: 칸과 아이콘의 사각형으로 찾는다.

interface Target {
  /** 놓으면 들어갈 칸 (앱을 끌 때). 칸 밖에 있으면 제자리 */
  compartmentId: string | null;
  /** 놓으면 들어갈 자리: 끌리는 것을 뺀 나머지 사이에서 */
  index: number;
}

export type Drag = DragState<'app' | 'compartment', Target>;

const NOWHERE: Target = { compartmentId: null, index: 0 };

const boxOf = (el: Element): Box => el.getBoundingClientRect();

export function useReorder(root: RefObject<HTMLElement | null>, onDrop: (drag: Drag) => Promise<void>) {
  const locate = useCallback(
    (type: Drag['type'], id: string, point: Point): Target | null => {
      const el = root.current;
      if (!el) return null;
      const compartments = [...el.querySelectorAll<HTMLElement>('[data-compartment-id]')];
      if (type === 'compartment') {
        const others = compartments.filter((c) => c.dataset.compartmentId !== id);
        return { compartmentId: null, index: dropIndex(others.map(boxOf), point) };
      }
      const over = compartments.find((c) => inside(boxOf(c), point));
      if (!over) return null;
      const tiles = [...over.querySelectorAll<HTMLElement>('[data-app-id]')].filter((tile) => tile.dataset.appId !== id);
      return { compartmentId: over.dataset.compartmentId ?? null, index: dropIndex(tiles.map(boxOf), point) };
    },
    [root],
  );

  return useDrag(root, locate, NOWHERE, onDrop);
}
