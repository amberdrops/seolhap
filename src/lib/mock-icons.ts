// 브라우저 모드에서 예시 앱에 붙이는 아이콘. reference/mockup.html의 그림을 그대로 옮겼다.
// 진짜 프로그램에서는 실행파일에서 뽑은 PNG를 쓴다 (src-tauri/src/apps/icon.rs).
// mock과 함께 따로 읽히므로 앱 번들에는 들어가지 않는다.

const BLUE = '#3d6b8c';
const TEAL = '#3e7a6f';
const BRICK = '#a3563a';
const PURPLE = '#6b5a8c';
const NAVY = '#44617a';
const WOOD = '#8a6440';

/** 예시 데이터(data-sample/library.sample.json)의 앱 id → [선 색, 그림] */
const DRAWINGS: Record<string, [string, string]> = {
  app_gxd6nc: [BLUE, '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><path d="M9 12h6M9 15h6M9 18h4"/>'],
  app_f10epf: [TEAL, '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 10h16M4 15h16M10 4v16"/>'],
  app_91dhod: [BRICK, '<path d="M4 5h7v9H4zM13 5h7v9h-7z"/><path d="M7.5 14v3h9v-3"/><path d="M12 17v3"/>'],
  app_s0j8ht: [BLUE, '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>'],
  app_9lgmxg: [TEAL, '<path d="M4 20h16"/><path d="M7 16v-5M12 16V7M17 16v-8"/>'],
  app_9edn58: [
    PURPLE,
    '<circle cx="9" cy="9" r="3"/><circle cx="17" cy="10" r="2.5"/><path d="M3.5 19c.8-3 3-4.5 5.5-4.5s4.7 1.5 5.5 4.5"/><path d="M15 15c2.5 0 4.5 1.2 5.2 4"/>',
  ],
  app_plpft7: [BRICK, '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18"/>'],
  app_5v2seh: [NAVY, '<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/>'],
  app_60kvj5: [TEAL, '<path d="M4 5h16v11H9l-5 4z"/><path d="M8 9h8M8 12h5"/>'],
  app_w53efr: [
    WOOD,
    '<rect x="6" y="3" width="12" height="18" rx="2"/><path d="M9 7h6M9 11h1M12 11h1M15 11h0M9 14h1M12 14h1M9 17h1M12 17h1M15 14v3"/>',
  ],
  app_4edt2s: [WOOD, '<path d="M4 8V5h3M17 5h3v3M20 16v3h-3M7 19H4v-3"/><circle cx="12" cy="12" r="3"/>'],
  app_ywb3wk: [WOOD, '<path d="M6 3h12v18H6z"/><path d="M9 8h6M9 12h6M9 16h3"/>'],
};

/** 예시 앱의 아이콘 파일 이름. mock이 예시 데이터를 읽을 때 붙인다 */
export function mockIconFile(appId: string): string | null {
  return appId in DRAWINGS ? `${appId}.png` : null;
}

/**
 * 파일 이름 → 그림 주소. 시안은 54 받침 위에 28 크기로 그리고, 화면은 아이콘을 32로 그리므로
 * 그림 둘레에 여백을 둬서 같은 크기로 보이게 한다 (24 × 32 ÷ 28 ≒ 27.43).
 */
export function mockIconUrl(file: string): string | null {
  const drawing = DRAWINGS[file.replace(/\.png$/, '')];
  if (!drawing) return null;
  const [stroke, body] = drawing;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-1.715 -1.715 27.43 27.43" fill="none" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
