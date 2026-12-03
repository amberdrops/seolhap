import { describe, expect, it } from 'vitest';
import { tabCount, tabOn } from './tabs';

describe('켜 둔 탭 (tab.show)', () => {
  it('둘 다 켰으면 두 서랍 모두, 하나만 켰으면 그 서랍만이다', () => {
    expect([tabOn('both', 'apps'), tabOn('both', 'links')]).toEqual([true, true]);
    expect([tabOn('apps', 'apps'), tabOn('apps', 'links')]).toEqual([true, false]);
    expect([tabOn('links', 'apps'), tabOn('links', 'links')]).toEqual([false, true]);
  });

  it('설정을 아직 읽지 못했으면 둘 다 켠 것으로 본다', () => {
    expect([tabOn(undefined, 'apps'), tabOn(undefined, 'links')]).toEqual([true, true]);
    expect(tabCount(undefined)).toBe(2);
  });

  it('탭의 수는 둘 아니면 하나다', () => {
    expect([tabCount('both'), tabCount('apps'), tabCount('links')]).toEqual([2, 1, 1]);
  });
});
