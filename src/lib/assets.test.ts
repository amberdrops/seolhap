import { describe, expect, it } from 'vitest';
import { assetClasses, assetPath, assetVars, findAssets, manifest, pickTheme, themeName, type Manifest } from './assets';

const sample: Manifest = {
  version: 1,
  themes: ['walnut', 'oak'],
  defaultTheme: 'walnut',
  assets: [
    { id: 'wood-floor', file: 'wood-floor.webp', kind: 'tile', themed: true, display: [512, 512], source: [1024, 1024], fallback: 'css' },
    { id: 'card-tab', file: 'card-tab.webp', kind: 'slice3h', themed: false, display: [120, 30], source: [240, 60], slice: { left: 28, right: 28 }, tintable: true, fallback: 'css' },
    { id: 'drawer-frame', file: 'drawer-frame.webp', kind: 'slice9', themed: true, display: [320, 320], source: [640, 640], slice: { top: 96, right: 96, bottom: 96, left: 96 }, fallback: 'css' },
    { id: 'app-icon', file: 'app-icon.png', kind: 'icon', themed: false, source: [1024, 1024], fallback: 'none' },
    { id: 'sound-open', file: 'sound-open.ogg', kind: 'sound', themed: false, fallback: 'none' },
  ],
};

describe('에셋 찾기', () => {
  it('파일이 하나도 없으면 아무것도 내보내지 않는다 (CSS 표현으로 그린다)', () => {
    const found = findAssets(sample, {}, 'walnut');
    expect(found).toEqual({});
    expect(assetVars(found)).toEqual({});
    expect(assetClasses(found)).toEqual([]);
  });

  it('파일을 하나 넣으면 그 에셋만 나온다', () => {
    const found = findAssets(sample, { 'common/card-tab.webp': '/a/card-tab.webp' }, 'walnut');
    expect(Object.keys(found)).toEqual(['card-tab']);
    expect(assetClasses(found)).toEqual(['has-card-tab']);
  });

  it('나무 에셋은 고른 종류의 폴더에서만 찾고, 종이와 금속은 common에서 찾는다', () => {
    const files = { 'walnut/wood-floor.webp': '/w/floor.webp', 'oak/drawer-frame.webp': '/o/frame.webp', 'common/card-tab.webp': '/c/tab.webp' };
    expect(Object.keys(findAssets(sample, files, 'walnut')).sort()).toEqual(['card-tab', 'wood-floor']);
    expect(Object.keys(findAssets(sample, files, 'oak')).sort()).toEqual(['card-tab', 'drawer-frame']);
    expect(assetPath(sample.assets[0], 'oak')).toBe('oak/wood-floor.webp');
    expect(assetPath(sample.assets[1], 'oak')).toBe('common/card-tab.webp');
  });

  it('manifest에 없는 나무 종류를 청하면 기본 종류를 쓴다', () => {
    expect(pickTheme(sample, 'oak')).toBe('oak');
    expect(pickTheme(sample, 'bamboo')).toBe('walnut');
    expect(pickTheme(sample, undefined)).toBe('walnut');
    expect(themeName('walnut')).toBe('호두');
    expect(themeName('bamboo')).toBe('bamboo');
  });
});

describe('CSS 변수', () => {
  it('타일은 주소와 표시 크기를 내보낸다', () => {
    const vars = assetVars(findAssets(sample, { 'walnut/wood-floor.webp': '/w/floor.webp' }, 'walnut'));
    expect(vars).toEqual({ '--asset-wood-floor': 'url("/w/floor.webp")', '--asset-wood-floor-w': '512px', '--asset-wood-floor-h': '512px' });
  });

  it('표시 크기 그대로의 그림(@1x)이 함께 있으면 그 주소도 내보낸다', () => {
    const both = assetVars(findAssets(sample, { 'common/card-tab.webp': '/c/tab.webp', 'common/card-tab@1x.webp': '/c/tab-1x.webp' }, 'walnut'));
    expect(both['--asset-card-tab']).toBe('url("/c/tab.webp")');
    expect(both['--asset-card-tab-1x']).toBe('url("/c/tab-1x.webp")');
    // 큰 그림 없이 @1x만 있으면 에셋이 없는 것이다.
    expect(findAssets(sample, { 'common/card-tab@1x.webp': '/c/tab-1x.webp' }, 'walnut')).toEqual({});
    expect(assetVars(findAssets(sample, { 'common/card-tab.webp': '/c/tab.webp' }, 'walnut'))).not.toHaveProperty('--asset-card-tab-1x');
  });

  it('3분할은 자르는 폭(파일 픽셀)과 그리는 폭(표시 픽셀)을 함께 내보낸다', () => {
    const vars = assetVars(findAssets(sample, { 'common/card-tab.webp': '/c/tab.webp' }, 'walnut'));
    expect(vars['--asset-card-tab-cut-left']).toBe('28');
    expect(vars['--asset-card-tab-edge-left']).toBe('14px');
    expect(vars['--asset-card-tab-cut-right']).toBe('28');
    // 적지 않은 변은 0이다 (가로 3분할은 위아래를 자르지 않는다).
    expect(vars['--asset-card-tab-cut-top']).toBe('0');
    expect(vars['--asset-card-tab-edge-bottom']).toBe('0px');
  });

  it('9분할은 네 변을 모두 내보낸다', () => {
    const vars = assetVars(findAssets(sample, { 'walnut/drawer-frame.webp': '/w/frame.webp' }, 'walnut'));
    for (const side of ['top', 'right', 'bottom', 'left']) {
      expect(vars[`--asset-drawer-frame-cut-${side}`]).toBe('96');
      expect(vars[`--asset-drawer-frame-edge-${side}`]).toBe('48px');
    }
  });

  it('소리와 프로그램 아이콘은 찾기만 하고 스타일에는 내보내지 않는다', () => {
    const found = findAssets(sample, { 'common/sound-open.ogg': '/c/open.ogg', 'common/app-icon.png': '/c/icon.png' }, 'walnut');
    expect(Object.keys(found).sort()).toEqual(['app-icon', 'sound-open']);
    expect(assetVars(found)).toEqual({});
    expect(assetClasses(found)).toEqual([]);
  });
});

describe('assets/manifest.json', () => {
  it('기본 나무 종류가 종류 목록에 있고 id가 겹치지 않는다', () => {
    expect(manifest.themes).toContain(manifest.defaultTheme);
    const ids = manifest.assets.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('분할 에셋은 표시 크기와 제작 크기, 분할 테두리를 다 갖고 있다', () => {
    for (const entry of manifest.assets.filter((a) => a.kind.startsWith('slice'))) {
      expect(entry.display, entry.id).toHaveLength(2);
      expect(entry.source, entry.id).toHaveLength(2);
      expect(Object.keys(entry.slice ?? {}).length, entry.id).toBeGreaterThan(0);
    }
  });
});
