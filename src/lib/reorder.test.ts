import { describe, expect, it } from 'vitest';
import { dropIndex, inside, movedEnough, moveTo, type Box } from './reorder';

// 3열 격자에 놓인 아이콘 다섯 개: 윗줄 셋, 아랫줄 둘 (폭 90, 높이 82, 간격 8)
const grid: Box[] = [0, 1, 2, 3, 4].map((i) => ({ left: (i % 3) * 98, top: Math.floor(i / 3) * 90, width: 90, height: 82 }));

describe('dropIndex', () => {
  it('같은 줄에서 가운데보다 왼쪽이면 그 앞, 오른쪽이면 그 뒤다', () => {
    expect(dropIndex(grid, { x: 10, y: 40 })).toBe(0);
    expect(dropIndex(grid, { x: 60, y: 40 })).toBe(1);
    expect(dropIndex(grid, { x: 120, y: 40 })).toBe(1);
    expect(dropIndex(grid, { x: 160, y: 40 })).toBe(2);
  });

  it('줄의 마지막 것보다 오른쪽이면 다음 줄의 첫 자리다', () => {
    expect(dropIndex(grid, { x: 280, y: 40 })).toBe(3);
  });

  it('아랫줄도 같은 규칙이고, 맨 끝을 지나면 끝자리다', () => {
    expect(dropIndex(grid, { x: 10, y: 120 })).toBe(3);
    expect(dropIndex(grid, { x: 120, y: 120 })).toBe(4);
    expect(dropIndex(grid, { x: 250, y: 120 })).toBe(5);
    expect(dropIndex(grid, { x: 10, y: 400 })).toBe(5);
  });

  it('맨 위보다 위에 있으면 첫 자리, 빈 칸이면 0이다', () => {
    expect(dropIndex(grid, { x: 200, y: -5 })).toBe(0);
    expect(dropIndex([], { x: 50, y: 50 })).toBe(0);
  });

  it('줄 사이의 틈은 아랫줄의 앞이다', () => {
    expect(dropIndex(grid, { x: 250, y: 86 })).toBe(3);
  });

  it('끌리는 것을 뺀 나머지로 계산하면 놓일 자리 위에서 흔들리지 않는다', () => {
    // 둘째를 끌어 둘째 자리(빈자리) 위에 둔다: 나머지는 첫째(0번 칸), 셋째(2번 칸)
    const others = [grid[0], grid[2]];
    expect(dropIndex(others, { x: 140, y: 40 })).toBe(1);
  });
});

describe('moveTo', () => {
  it('하나를 빼서 뺀 뒤의 자리에 넣는다', () => {
    expect(moveTo(['가', '나', '다', '라'], '가', 2)).toEqual(['나', '다', '가', '라']);
    expect(moveTo(['가', '나', '다', '라'], '라', 0)).toEqual(['라', '가', '나', '다']);
    expect(moveTo(['가', '나', '다'], '나', 1)).toEqual(['가', '나', '다']);
  });

  it('범위를 넘으면 끝으로 간다', () => {
    expect(moveTo(['가', '나', '다'], '가', 99)).toEqual(['나', '다', '가']);
    expect(moveTo(['가', '나', '다'], '다', -3)).toEqual(['다', '가', '나']);
  });
});

describe('끌기 판정', () => {
  it('6px보다 적게 움직이면 클릭이다', () => {
    expect(movedEnough({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(false);
    expect(movedEnough({ x: 0, y: 0 }, { x: 6, y: 0 })).toBe(true);
    expect(movedEnough({ x: 10, y: 10 }, { x: 6, y: 6 })).toBe(false);
    expect(movedEnough({ x: 10, y: 10 }, { x: 5, y: 5 })).toBe(true);
  });

  it('사각형 안인지는 오른쪽·아래 끝을 빼고 본다', () => {
    const box = { left: 10, top: 10, width: 20, height: 20 };
    expect(inside(box, { x: 10, y: 10 })).toBe(true);
    expect(inside(box, { x: 29.9, y: 29.9 })).toBe(true);
    expect(inside(box, { x: 30, y: 15 })).toBe(false);
    expect(inside(box, { x: 15, y: 9 })).toBe(false);
  });
});
