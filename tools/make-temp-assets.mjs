// 임시 에셋 만들기.
//
// 진짜 에셋(구글 플로우로 만든 것)이 오기 전에, 타일·9분할·3분할과 색 입히기가 깨지지 않는지 보려고
// assets/manifest.json의 제작 크기와 분할 테두리에 맞춘 그림을 그려 낸다 (docs/05-assets.md 4·7절).
// Python 없이 돈다. Playwright가 쓰는 Edge의 캔버스로 그려 WebP로 내보낸다.
// 그림마다 끝 조각(분할 테두리 안쪽)에 못이나 둥근 모서리를 넣어 두었다. 화면에서 그것이 찌그러져 보이면 분할이 틀린 것이다.
//
//   node tools/make-temp-assets.mjs                       tests/fixtures/assets/ 에 만든다 (e2e가 `?assets=`로 읽는다)
//   node tools/make-temp-assets.mjs --only card-tab,rod   일부만
//   node tools/make-temp-assets.mjs --out assets/processed
//       진짜 폴더에 넣어 프로그램에서 본다. 이미 있는 파일은 건드리지 않는다 (덮어쓰려면 --force).
//       만든 파일 목록을 그 폴더의 `.temp-assets.json`에 적어 두고, `--clean --out assets/processed`가 그 파일들만 지운다.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const valueOf = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const out = resolve(root, valueOf('--out') ?? 'tests/fixtures/assets');
const only = valueOf('--only')?.split(',');
const force = args.includes('--force');
const listFile = join(out, '.temp-assets.json');

if (args.includes('--clean')) {
  const made = existsSync(listFile) ? JSON.parse(readFileSync(listFile, 'utf8')) : [];
  for (const file of made) rmSync(join(out, file), { force: true });
  rmSync(listFile, { force: true });
  console.log(`임시 에셋 ${made.length}개를 지웠어요 (${out})`);
  process.exit(0);
}

const manifest = JSON.parse(readFileSync(join(root, 'assets/manifest.json'), 'utf8'));
const wanted = manifest.assets.filter((a) => a.kind !== 'sound' && a.kind !== 'icon' && (!only || only.includes(a.id)));

/** 페이지 안에서 돈다: 에셋 하나를 그려 data URL로 돌려준다 */
function paint(entry) {
  const [w, h] = entry.source;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d');

  // 같은 그림이 늘 같게 나오도록 씨앗이 있는 난수를 쓴다.
  let seed = [...entry.id].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const rand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const BRASS = ['#7d5f34', '#cfb07a', '#8f6f3e'];
  const brass = (x0, y0, x1, y1) => {
    const fill = g.createLinearGradient(x0, y0, x1, y1);
    fill.addColorStop(0, BRASS[0]);
    fill.addColorStop(0.45, BRASS[1]);
    fill.addColorStop(1, BRASS[2]);
    return fill;
  };
  const dot = (x, y, r, color) => {
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fillStyle = color;
    g.fill();
  };
  /** 가로 나뭇결. 물결의 주기를 폭에 맞춰 좌우가 이어진다 */
  const grain = (base, dark, light) => {
    g.fillStyle = base;
    g.fillRect(0, 0, w, h);
    for (let y = 3; y < h - 3; y += 4 + rand() * 9) {
      const waves = 1 + Math.floor(rand() * 3);
      const height = 1 + rand() * 3;
      const phase = rand() * Math.PI * 2;
      g.beginPath();
      for (let x = 0; x <= w; x += 8) g.lineTo(x, y + Math.sin((x / w) * Math.PI * 2 * waves + phase) * height);
      g.lineWidth = 1 + rand() * 2;
      g.strokeStyle = rand() < 0.3 ? light : dark;
      g.globalAlpha = 0.25 + rand() * 0.55;
      g.stroke();
    }
    g.globalAlpha = 1;
  };
  /** 종이의 잔 섬유 */
  const fibers = (count, color) => {
    g.strokeStyle = color;
    g.lineWidth = 1;
    for (let i = 0; i < count; i++) {
      const x = rand() * w;
      const y = rand() * h;
      const a = rand() * Math.PI;
      const len = 4 + rand() * 12;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
      g.stroke();
    }
  };
  /** 위 모서리만 둥근 탭 모양으로 자른다. `slant`면 오른쪽 변이 비스듬하다 */
  const tabShape = (r, slant = 0) => {
    g.beginPath();
    g.moveTo(0, h);
    g.lineTo(0, r);
    g.quadraticCurveTo(0, 0, r, 0);
    g.lineTo(w - r - slant, 0);
    g.quadraticCurveTo(w - slant, 0, w - slant * 0.6, r);
    g.lineTo(w, h);
    g.closePath();
  };

  /** 카드의 면을 가로로 길게 본 띠. 위 절반은 고르고 아래로 그늘진다 (끝 조각에 둥근 모서리) */
  const strip = (base, shade) => {
    g.beginPath();
    g.roundRect(0, 0, w, h, Math.min(8, h / 3));
    g.save();
    g.clip();
    g.fillStyle = base;
    g.fillRect(0, 0, w, h);
    fibers(Math.round((w * h) / 400), 'rgba(120, 105, 85, 0.12)');
    const fall = g.createLinearGradient(0, 0, 0, h);
    fall.addColorStop(0.45, 'rgba(40, 25, 10, 0)');
    fall.addColorStop(1, `rgba(40, 25, 10, ${shade})`);
    g.fillStyle = fall;
    g.fillRect(0, 0, w, h);
    g.restore();
  };

  const painters = {
    'wood-floor': () => grain('#c89a6c', 'rgba(96, 54, 22, 0.5)', 'rgba(255, 236, 205, 0.5)'),
    'wood-wall': () => grain('#553622', 'rgba(22, 9, 2, 0.7)', 'rgba(160, 110, 70, 0.4)'),
    'paper-tile': () => {
      g.fillStyle = '#f3eee4';
      g.fillRect(0, 0, w, h);
      fibers(2600, 'rgba(140, 120, 95, 0.1)');
    },
    'card-stack': () => {
      for (let y = 0; y < h; y += 8) {
        const tone = 222 + Math.floor(rand() * 22);
        g.fillStyle = `rgb(${tone}, ${tone - 8}, ${tone - 26})`;
        g.fillRect(0, y, w, 5);
        g.fillStyle = 'rgba(30, 15, 5, 0.55)';
        g.fillRect(0, y + 5, w, 3);
      }
    },
    'drawer-frame': () => {
      const t = entry.slice.top;
      g.save();
      g.beginPath();
      g.roundRect(0, 0, w, h, 26);
      g.clip();
      grain('#5b3a24', 'rgba(22, 9, 2, 0.7)', 'rgba(170, 118, 76, 0.45)');
      // 벽 윗면의 밝은 모서리와 안쪽으로 떨어지는 어두운 면
      g.strokeStyle = 'rgba(255, 225, 190, 0.35)';
      g.lineWidth = 4;
      g.strokeRect(4, 4, w - 8, h - 8);
      for (let i = 0; i < 26; i++) {
        g.strokeStyle = `rgba(15, 6, 0, ${0.5 * (1 - i / 26)})`;
        g.lineWidth = 1;
        g.strokeRect(t - i - 0.5, t - i - 0.5, w - 2 * (t - i) + 1, h - 2 * (t - i) + 1);
      }
      // 모서리의 이음매 (끝 조각 안에만 있다. 늘어나면 안 되는 부분)
      g.strokeStyle = 'rgba(15, 6, 0, 0.7)';
      g.lineWidth = 3;
      for (const [x, y] of [[0, 0], [w, 0], [0, h], [w, h]]) {
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x === 0 ? t : w - t, y === 0 ? t : h - t);
        g.stroke();
        dot(x === 0 ? t / 2 : w - t / 2, y === 0 ? t / 2 : h - t / 2, 7, BRASS[1]);
      }
      g.restore();
      g.clearRect(t, t, w - 2 * t, h - 2 * t);
    },
    'card-face': () => {
      g.beginPath();
      g.roundRect(0, 0, w, h, [14, 26, 10, 20]);
      g.clip();
      g.fillStyle = '#f8f3e7';
      g.fillRect(0, 0, w, h);
      fibers(900, 'rgba(140, 120, 95, 0.1)');
      g.strokeStyle = 'rgba(61, 107, 140, 0.24)';
      g.lineWidth = 2;
      for (let y = 148; y < h - 60; y += 60) {
        g.beginPath();
        g.moveTo(0, y);
        g.lineTo(w, y);
        g.stroke();
      }
      g.strokeStyle = 'rgba(120, 100, 70, 0.35)';
      g.lineWidth = 3;
      g.strokeRect(0, 0, w, h);
      // 아래 가운데의 구멍은 정말로 뚫는다
      g.globalCompositeOperation = 'destination-out';
      dot(w / 2, h - 34, 14, '#000');
      g.globalCompositeOperation = 'source-over';
      g.beginPath();
      g.arc(w / 2, h - 34, 15, 0, Math.PI * 2);
      g.strokeStyle = 'rgba(90, 75, 55, 0.5)';
      g.lineWidth = 2;
      g.stroke();
    },
    'card-tab': () => {
      tabShape(22);
      g.save();
      g.clip();
      g.fillStyle = '#f6f1e7';
      g.fillRect(0, 0, w, h);
      fibers(120, 'rgba(140, 120, 95, 0.14)');
      g.restore();
      tabShape(22);
      g.strokeStyle = 'rgba(120, 100, 70, 0.4)';
      g.lineWidth = 2;
      g.stroke();
    },
    'guide-tab': () => {
      tabShape(26, 18);
      g.save();
      g.clip();
      g.fillStyle = '#ece9e2';
      g.fillRect(0, 0, w, h);
      fibers(260, 'rgba(110, 105, 95, 0.16)');
      g.restore();
      tabShape(26, 18);
      g.strokeStyle = 'rgba(90, 85, 75, 0.5)';
      g.lineWidth = 3;
      g.stroke();
    },
    // 카드와 가이드 카드의 몸통 띠, 줄 사이로 보이는 면. 판지색(#c5c2bc)은 1.2배로 밝히면 가이드 탭 종이색(#ece9e2)이 된다
    'card-edge': () => strip('#f6f1e7', 0.12),
    'guide-edge': () => strip('#c5c2bc', 0.18),
    'card-back': () => strip('#f6f1e7', 0.4),
    'guide-back': () => strip('#c5c2bc', 0.4),
    'edge-tab': () => {
      g.save();
      g.beginPath();
      g.roundRect(0, 0, w, h, [22, 0, 0, 22]);
      g.clip();
      grain('#5b3a24', 'rgba(22, 9, 2, 0.7)', 'rgba(170, 118, 76, 0.45)');
      g.fillStyle = 'rgba(255, 225, 190, 0.22)';
      g.fillRect(0, 0, 5, h);
      g.restore();
      // 위아래 끝 조각 안의 못
      dot(w / 2, entry.slice.top / 2, 5, BRASS[1]);
      dot(w / 2, h - entry.slice.bottom / 2, 5, BRASS[1]);
    },
    'brass-handle': () => {
      g.beginPath();
      g.roundRect(4, 0, w - 8, h, 12);
      g.fillStyle = brass(4, 0, w - 4, 0);
      g.fill();
      dot(w / 2, 18, 6, BRASS[0]);
      dot(w / 2, h - 18, 6, BRASS[0]);
    },
    'label-holder': () => {
      const t = entry.slice.top;
      g.beginPath();
      g.roundRect(0, 0, w, h, 10);
      g.fillStyle = brass(0, 0, 0, h);
      g.fill();
      g.strokeStyle = 'rgba(60, 40, 15, 0.6)';
      g.lineWidth = 2;
      g.strokeRect(t - 1, t - 1, w - 2 * t + 2, h - 2 * t + 2);
      g.clearRect(t, t, w - 2 * t, h - 2 * t);
      for (const [x, y] of [[t / 2, t / 2], [w - t / 2, t / 2], [t / 2, h - t / 2], [w - t / 2, h - t / 2]]) dot(x, y, 4, BRASS[0]);
    },
    divider: () => {
      g.save();
      g.beginPath();
      g.roundRect(0, 0, w, h, 8);
      g.clip();
      grain('#7a5236', 'rgba(30, 14, 4, 0.6)', 'rgba(200, 150, 105, 0.4)');
      g.restore();
      dot(entry.slice.left / 2, h / 2, 4, BRASS[1]);
      dot(w - entry.slice.right / 2, h / 2, 4, BRASS[1]);
    },
    rod: () => {
      g.beginPath();
      g.roundRect(10, 6, w - 20, h - 12, 6);
      g.fillStyle = brass(0, 6, 0, h - 6);
      g.fill();
      for (const x of [h / 2, w - h / 2]) {
        dot(x, h / 2, h / 2 - 1, BRASS[2]);
        dot(x - 2, h / 2 - 2, h / 4, BRASS[1]);
      }
    },
    'empty-note': () => {
      const fold = 44;
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(w, 0);
      g.lineTo(w, h - fold);
      g.lineTo(w - fold, h);
      g.lineTo(0, h);
      g.closePath();
      g.save();
      g.clip();
      g.fillStyle = '#fbf8f2';
      g.fillRect(0, 0, w, h);
      fibers(500, 'rgba(140, 120, 95, 0.1)');
      g.restore();
      g.beginPath();
      g.moveTo(w, h - fold);
      g.lineTo(w - fold, h);
      g.lineTo(w - fold, h - fold);
      g.closePath();
      g.fillStyle = '#e4d9c4';
      g.fill();
    },
    'paper-clip': () => {
      g.strokeStyle = '#8d949b';
      g.lineWidth = 5;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(34, 30);
      g.lineTo(34, 88);
      g.arc(24, 88, 10, 0, Math.PI);
      g.lineTo(14, 22);
      g.arc(27, 22, 13, Math.PI, 0);
      g.lineTo(40, 96);
      g.stroke();
    },
    'flower-clip': () => {
      // 코드로 그린 꽃 클립(CardFace.tsx)을 두 배로. 카드 윗변(44)의 위가 꽃, 아래가 클립이다
      g.scale(2, 2);
      g.strokeStyle = '#8d949b';
      g.lineWidth = 2.2;
      g.lineCap = 'round';
      g.stroke(new Path2D('M22 30V61a4 4 0 0 1-8 0V25a6 6 0 0 1 12 0V65'));
      g.fillStyle = '#7f9c6b';
      g.fill(new Path2D('M20 22c-6 1-9 5-9 9 5-1 8-4 9-9zM20 22c6 1 9 5 9 9-5-1-8-4-9-9z'));
      for (let turn = 0; turn < 5; turn++) {
        g.save();
        g.translate(20, 14);
        g.rotate((turn * 72 * Math.PI) / 180);
        g.beginPath();
        g.ellipse(0, -6.5, 5, 6.5, 0, 0, Math.PI * 2);
        g.fillStyle = '#c9b6e4';
        g.fill();
        g.restore();
      }
      dot(20, 14, 3.2, '#7d5f9c');
    },
    'icon-plate': () => {
      g.beginPath();
      g.roundRect(0, 0, w, h, 24);
      const fill = g.createLinearGradient(0, 0, 0, h);
      fill.addColorStop(0, '#ffffff');
      fill.addColorStop(1, '#f0eadf');
      g.fillStyle = fill;
      g.fill();
      g.beginPath();
      g.roundRect(3, 3, w - 6, h - 6, 21);
      g.strokeStyle = 'rgba(150, 130, 100, 0.35)';
      g.lineWidth = 2;
      g.stroke();
    },
  };

  const painter = painters[entry.id];
  if (!painter) return null;
  painter();
  return canvas.toDataURL(entry.file.endsWith('.png') ? 'image/png' : 'image/webp', entry.alpha ? 0.9 : 0.82);
}

const browser = await chromium.launch({ channel: 'msedge' });
const page = await browser.newPage();
const made = [];
let total = 0;
try {
  for (const entry of wanted) {
    const groups = entry.themed ? manifest.themes : ['common'];
    const url = await page.evaluate(paint, entry);
    if (!url) {
      console.log(`  (건너뜀) ${entry.id}: 그리는 법을 모르는 에셋이에요`);
      continue;
    }
    const bytes = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
    for (const group of groups) {
      const file = `${group}/${entry.file}`;
      const path = join(out, file);
      if (existsSync(path) && !force && !isOurs(file)) {
        console.log(`  (그대로 둠) ${file}: 이미 있어요. 덮어쓰려면 --force`);
        continue;
      }
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
      made.push(file);
      total += bytes.length;
      console.log(`  ${file.padEnd(28)} ${entry.source.join('×').padEnd(10)} ${(bytes.length / 1024).toFixed(1)}KB`);
    }
  }
} finally {
  await browser.close();
}

/** 지난번에 이 도구가 만든 파일인가 (다시 만들 때는 덮어써도 된다) */
function isOurs(file) {
  return existsSync(listFile) && JSON.parse(readFileSync(listFile, 'utf8')).includes(file);
}

const before = existsSync(listFile) ? JSON.parse(readFileSync(listFile, 'utf8')) : [];
writeFileSync(listFile, JSON.stringify([...new Set([...before, ...made])].sort(), null, 2));
console.log(`임시 에셋 ${made.length}개, 합계 ${(total / 1024).toFixed(0)}KB → ${out}`);
