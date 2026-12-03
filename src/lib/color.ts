// 색 계산: 밝기, 대비, 곱하기, 글자색 고르기 (docs/02-ux-spec.md 4절 "카테고리 색").
// 카테고리 색은 종이 위에 곱하기(multiply)로 얹는다. 그 위의 글자는 얹은 뒤의 색을 기준으로
// 어두운 색과 밝은 색 가운데 대비가 4.5:1을 넘는 쪽을 고른다.

/** 색 탭 위의 어두운 글자 (tokens.css의 --ink) */
export const INK_DARK = '#2b1d12';
/** 색 탭 위의 밝은 글자 (tokens.css의 --ink-on-dark) */
export const INK_LIGHT = '#f6f0e4';
/** 색을 얹는 종이의 색. CSS 대체 표현의 값이다 (tokens.css의 --paper, --paper-label) */
export const PAPER_GUIDE = '#efe6d4';
export const PAPER_CARD = '#f6f0e4';

export type Rgb = [r: number, g: number, b: number];

export function isHexColor(value: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(value);
}

/** `#rrggbb` → [r, g, b]. 꼴이 맞지 않으면 null */
export function parseHex(value: string): Rgb | null {
  if (!isHexColor(value)) return null;
  return [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16)) as Rgb;
}

export function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`;
}

/** 상대 밝기 (WCAG 2.x). 0(검정)~1(흰색) */
export function luminance(color: string): number {
  const rgb = parseHex(color) ?? [0, 0, 0];
  const [r, g, b] = rgb.map((n) => {
    const c = n / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 두 색의 대비 (1~21) */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** 바탕 위에 색을 곱하기로 얹은 결과 (CSS의 mix-blend-mode: multiply) */
export function multiply(base: string, color: string): string {
  const a = parseHex(base) ?? [255, 255, 255];
  const b = parseHex(color) ?? [255, 255, 255];
  return toHex(a.map((n, i) => (n * b[i]) / 255) as Rgb);
}

/**
 * 이 바탕 위에 쓸 글자색. 밝은 글자가 4.5:1을 넘으면 밝은 글자, 아니면 어두운 글자.
 * 둘 다 못 넘는 어중간한 바탕이면 대비가 더 큰 쪽이다.
 */
export function pickInk(background: string, light: string = INK_LIGHT, dark: string = INK_DARK): string {
  const withLight = contrast(background, light);
  const withDark = contrast(background, dark);
  if (withLight >= 4.5) return light;
  if (withDark >= 4.5) return dark;
  return withLight >= withDark ? light : dark;
}

/** 종이 위에 카테고리 색을 얹었을 때의 글자색 */
export function inkOnTint(paper: string, color: string): string {
  return pickInk(multiply(paper, color));
}
