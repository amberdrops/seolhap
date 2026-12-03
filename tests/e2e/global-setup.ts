import { chromium, type FullConfig } from '@playwright/test';

// 개발 서버를 새로 띄운 직후에는 첫 페이지가 몇 초씩 걸린다 (모듈을 처음 바꿔 읽는다).
// 일꾼 여섯이 한꺼번에 찬 서버에 몰리면 시간을 재는 테스트와 첫 화면을 찍는 테스트가 흔들린다.
// 테스트를 시작하기 전에 네 페이지를 한 번씩 띄워 서버를 데워 둔다.
export default async function warmUp(config: FullConfig): Promise<void> {
  const { baseURL, channel } = config.projects[0].use;
  const browser = await chromium.launch({ channel });
  try {
    const page = await browser.newPage();
    for (const path of ['/tab.html', '/drawer-apps.html', '/drawer-links.html', '/settings.html']) {
      await page.goto(`${baseURL}${path}`);
      await page.waitForFunction(() => '__seolhapMock' in window);
      await page.evaluate(() => document.fonts.ready);
    }
  } finally {
    await browser.close();
  }
}
