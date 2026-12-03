import { defineConfig } from '@playwright/test';

// 브라우저 모드(npm run dev)의 렌더를 확인한다.
// 설치된 Edge를 쓴다. WebView2와 같은 엔진이고, 브라우저를 따로 내려받지 않아도 된다.
export default defineConfig({
  testDir: 'tests/e2e',
  // 테스트 전에 네 페이지를 한 번씩 띄워 개발 서버를 데워 둔다 (개발 서버가 뜬 뒤에 돈다).
  globalSetup: './tests/e2e/global-setup.ts',
  outputDir: 'test-results',
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:1420',
    channel: 'msedge',
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    locale: 'ko-KR',
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:1420',
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
