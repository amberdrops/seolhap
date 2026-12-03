import { describe, expect, it } from 'vitest';
import { handleBox } from './handle';

// 탭 열은 서랍 안에서 tabTop부터 232만큼 차지한다. 보통 tabTop은 56이다.

describe('handleBox', () => {
  it('시안의 높이에서는 시안의 자리에 그대로 둔다', () => {
    expect(handleBox(520, 56, 300)).toEqual({ top: 300, height: 140 });
    expect(handleBox(820, 56, 580)).toEqual({ top: 580, height: 140 });
  });

  it('앱 서랍이 낮으면 탭 열 바로 아래에서 남는 만큼만 그린다', () => {
    // 탭 열은 56~288, 12를 띄우면 300. 아래 끝은 높이 − 벽 22 − 12
    expect(handleBox(434, 56, 300)).toEqual({ top: 300, height: 100 });
    expect(handleBox(400, 56, 300)).toEqual({ top: 300, height: 66 });
  });

  it('가장 낮은 서랍(360)에서는 놓을 자리가 없어 그리지 않는다', () => {
    expect(handleBox(360, 56, 300)).toBeNull();
  });

  it('서랍이 위로 당겨져 탭 열이 내려오면 탭 열과 겹치지 않는 곳으로 옮긴다', () => {
    // 링크 서랍, 탭 열이 500~732: 시안의 자리(580~720)와 겹친다. 아래는 42뿐이라 넓은 위로 간다.
    expect(handleBox(820, 500, 580)).toEqual({ top: 348, height: 140 });
    // 앱 서랍, 탭 열이 200~432: 시안의 자리(300~440)와 겹친다. 위쪽 빈 곳(34~188)에 놓는다.
    expect(handleBox(520, 200, 300)).toEqual({ top: 48, height: 140 });
  });

  it('탭을 하나만 켜 두면 탭 열이 짧아져 그 아래에 놓을 자리가 넓다', () => {
    // 높이 434, 탭 둘(56~288): 아래에 100만 들어간다. 탭 하나(56~168): 제 길이 140이 다 들어간다.
    expect(handleBox(434, 56, 300, 2)).toEqual({ top: 300, height: 100 });
    expect(handleBox(434, 56, 300, 1)).toEqual({ top: 180, height: 140 });
  });

  it('아래와 위에 똑같이 놓을 수 있으면 아래에 둔다', () => {
    expect(handleBox(820, 300, 580)).toEqual({ top: 580, height: 140 }); // 겹치지 않는다
    expect(handleBox(820, 400, 580)).toEqual({ top: 644, height: 140 }); // 탭 열 400~632 아래
  });
});
