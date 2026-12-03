// 에셋 로더. `assets/manifest.json`의 목록에서 `assets/processed/`에 실제로 있는 파일만 골라
// CSS 변수와 `has-<id>` 클래스로 내보낸다 (docs/05-assets.md, docs/03-architecture.md 5절).
//
// 스타일의 바탕은 에셋이 없을 때의 CSS 표현이다. 에셋이 있으면 html에 `has-<id>`가 붙고,
// 그 클래스를 단 규칙만 그 에셋으로 바꿔 그린다. 그래서 파일을 하나 넣으면 그것만 바뀌고,
// 이 파일이 돌지 못해도 화면은 CSS 표현으로 남는다.
//
// 파일이 있는지는 빌드할 때 정해진다 (아래 `import.meta.glob`). 개발 모드에서는 파일을 넣거나 빼면
// 페이지가 다시 뜨고, 설치본에는 빌드할 때 있던 파일이 들어간다.

import manifestJson from '../../assets/manifest.json';
import { isTauri } from './ipc';

export type AssetKind = 'tile' | 'sprite' | 'slice9' | 'slice3h' | 'slice3v' | 'icon' | 'sound';
type Side = 'top' | 'right' | 'bottom' | 'left';
const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];

export interface AssetEntry {
  id: string;
  file: string;
  kind: AssetKind;
  /** true면 나무 종류별 폴더에서, false면 `common/`에서 찾는다 */
  themed: boolean;
  /** 표시 크기 (화면 배율 100%의 픽셀) */
  display?: [number, number];
  /** 제작 크기 (파일의 픽셀) */
  source?: [number, number];
  /** 분할 테두리 (제작 크기 기준) */
  slice?: Partial<Record<Side, number>>;
  tintable?: boolean;
  /** 표시 크기 그대로의 그림(`<이름>@1x`)도 만드는 에셋. 아주 작은 그림이 화면 배율 100%에서 뭉개지지 않게 한다 */
  oneX?: boolean;
  fallback: 'css' | 'none';
}

export interface Manifest {
  version: number;
  themes: string[];
  defaultTheme: string;
  assets: AssetEntry[];
}

/** 있는 파일들: `<묶음>/<파일 이름>` → 주소 */
export type AssetFiles = Record<string, string>;

export interface FoundAsset {
  entry: AssetEntry;
  url: string;
  /** 표시 크기 그대로의 그림 (`<이름>@1x`)이 있으면 그 주소 */
  url1x?: string;
}

export const manifest = manifestJson as unknown as Manifest;

/** 나무 종류의 이름. 여기에 없는 종류는 id를 그대로 보여 준다 */
const THEME_NAMES: Record<string, string> = { walnut: '호두', oak: '참나무', cherry: '벚나무' };

export function themeName(id: string): string {
  return THEME_NAMES[id] ?? id;
}

/** 쓸 나무 종류. manifest에 없는 것을 청하면 기본 종류다 */
export function pickTheme(m: Manifest, wanted: string | undefined): string {
  return wanted !== undefined && m.themes.includes(wanted) ? wanted : m.defaultTheme;
}

/** 그 에셋 파일이 놓이는 자리 (`assets/processed/` 아래) */
export function assetPath(entry: AssetEntry, theme: string): string {
  return `${entry.themed ? theme : 'common'}/${entry.file}`;
}

/** manifest의 에셋 가운데 파일이 있는 것만. 나무 에셋은 고른 종류의 폴더에서만 찾는다 */
export function findAssets(m: Manifest, files: AssetFiles, theme: string): Record<string, FoundAsset> {
  const found: Record<string, FoundAsset> = {};
  for (const entry of m.assets) {
    const path = assetPath(entry, theme);
    const url = files[path];
    if (!url) continue;
    const url1x = files[oneXPath(path)];
    found[entry.id] = url1x ? { entry, url, url1x } : { entry, url };
  }
  return found;
}

/** `common/flower-clip.webp` → `common/flower-clip@1x.webp` */
export function oneXPath(path: string): string {
  const dot = path.lastIndexOf('.');
  return `${path.slice(0, dot)}@1x${path.slice(dot)}`;
}

const isPicture = (entry: AssetEntry): boolean => entry.kind !== 'sound' && entry.kind !== 'icon';

/**
 * 스타일이 읽는 변수들.
 * - `--asset-<id>`: 그림 주소
 * - `--asset-<id>-1x`: 표시 크기 그대로의 그림 주소 (있을 때만. 스타일은 `image-set()`으로 화면 배율에 맞춰 고른다)
 * - `--asset-<id>-w`, `-h`: 표시 크기
 * - `--asset-<id>-cut-<변>`: 분할 테두리 (파일의 픽셀. `border-image-slice`에 쓴다)
 * - `--asset-<id>-edge-<변>`: 분할 테두리 (표시 크기. `border-image-width`에 쓴다)
 */
export function assetVars(found: Record<string, FoundAsset>): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const { entry, url, url1x } of Object.values(found)) {
    if (!isPicture(entry)) continue;
    const name = `--asset-${entry.id}`;
    vars[name] = `url("${url}")`;
    if (url1x) vars[`${name}-1x`] = `url("${url1x}")`;
    if (entry.display) {
      vars[`${name}-w`] = `${entry.display[0]}px`;
      vars[`${name}-h`] = `${entry.display[1]}px`;
    }
    if (entry.slice && entry.display && entry.source) {
      const scale = entry.source[0] / entry.display[0];
      for (const side of SIDES) {
        const cut = entry.slice[side] ?? 0;
        vars[`${name}-cut-${side}`] = String(cut);
        vars[`${name}-edge-${side}`] = `${cut / scale}px`;
      }
    }
  }
  return vars;
}

/** html에 붙일 클래스들. 그림 에셋마다 `has-<id>` */
export function assetClasses(found: Record<string, FoundAsset>): string[] {
  return Object.values(found)
    .filter(({ entry }) => isPicture(entry))
    .map(({ entry }) => `has-${entry.id}`);
}

// ── 있는 파일 ──────────────────────────────────────────────

const PROCESSED = '../../assets/processed/';

function bundledFiles(): AssetFiles {
  const urls = import.meta.glob<string>('../../assets/processed/**/*.{webp,png,ogg}', { eager: true, query: '?url', import: 'default' });
  return Object.fromEntries(Object.entries(urls).map(([path, url]) => [path.slice(PROCESSED.length), url]));
}

/**
 * 브라우저 모드(개발 서버)에서만: 주소에 `?assets=all`이나 `?assets=card-tab,wood-floor`를 붙이면
 * `assets/processed/` 대신 `tests/fixtures/assets/`의 임시 이미지를 있는 것으로 친다.
 * e2e 테스트가 에셋을 얹은 모습을 볼 때 쓴다 (진짜 폴더에 파일을 넣으면 열려 있는 모든 페이지가 다시 뜬다).
 */
function fixtureFiles(m: Manifest): AssetFiles | null {
  if (!import.meta.env.DEV || typeof location === 'undefined' || isTauri()) return null;
  const wanted = new URLSearchParams(location.search).get('assets');
  if (!wanted) return null;
  const ids = wanted.split(',');
  const files: AssetFiles = {};
  for (const entry of m.assets) {
    if (!isPicture(entry) || !(wanted === 'all' || ids.includes(entry.id))) continue;
    for (const group of entry.themed ? m.themes : ['common']) {
      files[`${group}/${entry.file}`] = `/tests/fixtures/assets/${group}/${entry.file}`;
    }
  }
  return files;
}

let files: AssetFiles | undefined;

function allFiles(): AssetFiles {
  files ??= fixtureFiles(manifest) ?? bundledFiles();
  return files;
}

// ── 창에 입히기 ────────────────────────────────────────────

let current: Record<string, FoundAsset> = {};
let applied: { vars: string[]; classes: string[] } = { vars: [], classes: [] };

/**
 * 설정의 나무 종류에 맞는 에셋을 창에 입힌다. 종류가 바뀌면 다시 부른다.
 * html에 `data-theme`도 붙인다 (나무 종류별 CSS 색은 tokens.css).
 */
export function applyAssets(wantedTheme: string | undefined, root: HTMLElement = document.documentElement): void {
  const theme = pickTheme(manifest, wantedTheme);
  current = findAssets(manifest, allFiles(), theme);
  const vars = assetVars(current);
  const classes = assetClasses(current);

  for (const name of applied.vars) if (!(name in vars)) root.style.removeProperty(name);
  for (const name of applied.classes) if (!classes.includes(name)) root.classList.remove(name);
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  root.classList.add(...classes);
  root.dataset.theme = theme;
  applied = { vars: Object.keys(vars), classes };
}

/** 지금 입힌 에셋의 주소. 파일이 없으면 null */
export function assetUrl(id: string): string | null {
  return current[id]?.url ?? null;
}

/** 어느 나무 종류에든 그 에셋 파일이 있는가 (설정 창이 소리를 켤 수 있는지 볼 때) */
export function hasAsset(id: string): boolean {
  const entry = manifest.assets.find((a) => a.id === id);
  if (!entry) return false;
  const all = allFiles();
  return (entry.themed ? manifest.themes : ['common']).some((group) => `${group}/${entry.file}` in all);
}

/**
 * 그림의 평균색 (`#rrggbb`). 투명한 곳은 세지 않는다. 읽지 못하면 null.
 * 색을 입히는 종이 에셋 위의 글자색을 고를 때 쓴다 (docs/05-assets.md 6절).
 */
export async function averageColor(url: string): Promise<string | null> {
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const size = 24;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(image, 0, 0, size, size);
    const { data } = context.getImageData(0, 0, size, size);
    let [r, g, b, weight] = [0, 0, 0, 0];
    for (let at = 0; at < data.length; at += 4) {
      const alpha = data[at + 3] / 255;
      r += data[at] * alpha;
      g += data[at + 1] * alpha;
      b += data[at + 2] * alpha;
      weight += alpha;
    }
    if (weight === 0) return null;
    return `#${[r, g, b].map((sum) => Math.round(sum / weight).toString(16).padStart(2, '0')).join('')}`;
  } catch {
    return null;
  }
}
