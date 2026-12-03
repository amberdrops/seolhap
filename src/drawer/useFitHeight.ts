import { useEffect, useState } from 'react';
import { invoke, isTauri } from '../lib/ipc';

// 서랍의 높이를 내용에 맞춘다 (docs/02-ux-spec.md 2절: 내용에 맞춤. 앱 서랍은 최소 360, 링크 서랍은 520~820,
// 둘 다 최대 작업 영역 − 80). 앱 서랍은 칸이 하나뿐이면 폭도 알린다.
//
// 내용(`content`)의 높이에 서랍의 나머지 부분(벽, 제목 줄, 여백)을 더한 값을 Rust에 알린다.
// Rust가 최소·최대 안으로 당겨 창 높이를 바꾼다. 내용이 최대 높이를 넘으면 `scroller` 안에서 스크롤한다.

const MIN_HEIGHT = 360;
/** 브라우저 모드에는 작업 영역이 없으니 보이는 화면에서 80을 뺀 값을 최대로 본다 */
const MARGIN = 80;

export interface FitHeight {
  /** 스크롤하는 틀에 붙인다 (남는 높이를 다 차지하는 요소) */
  scroller: (el: HTMLDivElement | null) => void;
  /** 그 안의 내용에 붙인다 (제 높이대로 놓이는 요소) */
  content: (el: HTMLDivElement | null) => void;
  /** 잰 높이. 아직 재지 않았으면 null */
  height: number | null;
}

export interface FitOptions {
  /**
   * 내용의 높이를 재지 않고 이 값으로 친다. 링크 서랍이 쓴다: 카드 목록은 줄을 계산한 자리에 놓고
   * 보이는 범위만 그리므로, 잴 수 있는 것은 이미 서랍에 맞춘 높이뿐이다.
   */
  contentHeight?: number;
  /** 가장 낮은 높이와 가장 높은 높이. Rust의 `placement::fit_height`와 같은 값이다 */
  min?: number;
  max?: number;
  /** 서랍의 폭. 주면 높이와 함께 알린다 (앱 서랍: 칸이 하나뿐이면 좁힌다) */
  width?: number;
}

/**
 * `frozen`인 동안에는 다시 재지 않고 마지막 높이를 지킨다. 찾는 동안 글자를 칠 때마다
 * 서랍 높이가 출렁이지 않게 한다 (결과는 원래 내용보다 늘 낮다).
 */
export function useFitHeight(frozen = false, { contentHeight, min = MIN_HEIGHT, max = Infinity, width }: FitOptions = {}): FitHeight {
  // 요소가 나중에 생기기도 한다 (데이터 파일을 읽지 못했을 때는 내용을 그리지 않는다).
  const [frame, scroller] = useState<HTMLDivElement | null>(null);
  const [inner, content] = useState<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number | null>(null);
  // 찾는 동안에는 폭도 그대로 둔다.
  const [sentWidth, setSentWidth] = useState(width);
  useEffect(() => {
    if (!frozen) setSentWidth(width);
  }, [frozen, width]);

  useEffect(() => {
    const body = frame?.closest<HTMLElement>('.drawer-body');
    if (!frame || !body || frozen) return;
    if (contentHeight === undefined && !inner) return;

    const measure = () => {
      // 서랍에서 스크롤 틀을 뺀 나머지는 창 높이가 바뀌어도 그대로다.
      const chrome = body.offsetHeight - frame.clientHeight;
      const wanted = Math.min(max, Math.max(min, Math.ceil(chrome + (contentHeight ?? inner!.offsetHeight))));
      setHeight(isTauri() ? wanted : Math.min(wanted, window.innerHeight - MARGIN));
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (inner) observer.observe(inner);
    observer.observe(body);
    return () => observer.disconnect();
  }, [frame, inner, frozen, contentHeight, min, max]);

  useEffect(() => {
    if (height === null) return;
    void invoke('drawer_set_height', sentWidth === undefined ? { height } : { height, width: sentWidth }).catch((error: unknown) =>
      console.error('서랍 크기를 알리지 못했어요', error),
    );
  }, [height, sentWidth]);

  return { scroller, content, height };
}
