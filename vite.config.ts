import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const root = import.meta.dirname;

// 창마다 페이지가 하나씩 있다 (docs/03-architecture.md 5절).
// index.html은 브라우저 모드에서 네 페이지로 가는 목차일 뿐이고 앱에서는 쓰지 않는다.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: {
    rollupOptions: {
      input: {
        index: resolve(root, 'index.html'),
        tab: resolve(root, 'tab.html'),
        'drawer-apps': resolve(root, 'drawer-apps.html'),
        'drawer-links': resolve(root, 'drawer-links.html'),
        settings: resolve(root, 'settings.html'),
      },
    },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
