import { describe, expect, it } from 'vitest';
import settings from '../../data-sample/settings.sample.json';
import { contrast, INK_DARK, INK_LIGHT, inkOnTint, isHexColor, luminance, multiply, PAPER_CARD, PAPER_GUIDE, parseHex, pickInk } from './color';

describe('색 계산', () => {
  it('#rrggbb만 색으로 읽는다', () => {
    expect(parseHex('#3d6b8c')).toEqual([0x3d, 0x6b, 0x8c]);
    expect(parseHex('#3D6B8C')).toEqual([0x3d, 0x6b, 0x8c]);
    for (const bad of ['', '3d6b8c', '#3d6b8', '#3d6b8cff', 'red', '#gggggg']) expect(isHexColor(bad)).toBe(false);
  });

  it('밝기와 대비는 WCAG 값과 같다', () => {
    expect(luminance('#000000')).toBe(0);
    expect(luminance('#ffffff')).toBeCloseTo(1, 5);
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrast('#777777', '#ffffff')).toBeCloseTo(4.48, 2);
    expect(contrast('#ffffff', '#777777')).toBe(contrast('#777777', '#ffffff'));
  });

  it('곱하기는 바탕이 흰색이면 그 색, 검정이면 검정이다', () => {
    expect(multiply('#ffffff', '#3d6b8c')).toBe('#3d6b8c');
    expect(multiply('#000000', '#3d6b8c')).toBe('#000000');
    // 0x3d×0xef÷255=57.2, 0x6b×0xe6÷255=96.5, 0x8c×0xd4÷255=116.4
    expect(multiply('#efe6d4', '#3d6b8c')).toBe('#396174');
  });

  it('글자색은 대비 4.5:1을 넘는 쪽을 고른다', () => {
    expect(pickInk('#1a1a1a')).toBe(INK_LIGHT);
    expect(pickInk('#f0f0f0')).toBe(INK_DARK);
    // 밝은 글자가 넘으면 밝은 글자가 먼저다.
    expect(pickInk('#396174')).toBe(INK_LIGHT);
    // 둘 다 못 넘는 어중간한 바탕에서는 대비가 큰 쪽
    const middle = '#84807a';
    const picked = pickInk(middle);
    expect(contrast(middle, picked)).toBe(Math.max(contrast(middle, INK_LIGHT), contrast(middle, INK_DARK)));
  });

  it('기본 색 8개는 가이드 카드와 카드 탭 위에서 모두 4.5:1을 넘는다', () => {
    const palette = settings.appearance.palette;
    expect(palette).toHaveLength(8);
    for (const color of palette) {
      for (const paper of [PAPER_GUIDE, PAPER_CARD]) {
        const tinted = multiply(paper, color);
        expect(contrast(tinted, inkOnTint(paper, color)), `${color} on ${paper}`).toBeGreaterThanOrEqual(4.5);
      }
      // 배지: 카테고리 색 동그라미 위의 흰 글자
      expect(contrast(color, pickInk(color, '#ffffff')), `badge ${color}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('사용자가 고른 밝은 색에는 어두운 글자를 쓴다', () => {
    expect(inkOnTint(PAPER_GUIDE, '#ffe9a8')).toBe(INK_DARK);
    expect(pickInk('#bfe3d0', '#ffffff')).toBe(INK_DARK);
  });
});
