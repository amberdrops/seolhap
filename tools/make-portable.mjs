// 설치 없이 쓰는 묶음을 만든다 (docs/06-implementation-plan.md 8단계 할 일 3, 03 문서 12절).
//
// 릴리스 실행파일 하나와 빈 `data/` 폴더, 안내 글을 한 폴더에 모으고 zip으로도 묶는다.
// 실행파일 옆에 `data/` 폴더가 있으면 설합은 데이터를 그 폴더에 둔다 (휴대 모드. 04 문서 1절).
//
// 쓰는 법 (먼저 릴리스 실행파일을 만든다):
//   npx tauri build
//   node tools/make-portable.mjs
// 다른 곳에 만든 실행파일은 경로를 넘긴다:
//   node tools/make-portable.mjs "$env:TEMP\seolhap-release\release\seolhap.exe"
//
// 결과: src-tauri/target/release/bundle/portable/seolhap-portable-<버전>/ 과 같은 이름의 .zip

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const exe = resolve(process.argv[2] ?? join(root, 'src-tauri', 'target', 'release', 'seolhap.exe'));
if (!existsSync(exe)) {
  console.error(`릴리스 실행파일이 없어요: ${exe}\n먼저 npx tauri build 를 돌려 주세요.`);
  process.exit(2);
}

const { version } = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
const name = `seolhap-portable-${version}`;
const outDir = join(root, 'src-tauri', 'target', 'release', 'bundle', 'portable');
const folder = join(outDir, name);
const zip = join(outDir, `${name}.zip`);

rmSync(folder, { recursive: true, force: true });
rmSync(zip, { force: true });
mkdirSync(join(folder, 'data'), { recursive: true });
copyFileSync(exe, join(folder, 'seolhap.exe'));

// 메모장으로 열어도 한글이 깨지지 않게 BOM을 붙이고 줄 끝은 CRLF로 쓴다.
const text = (lines) => `﻿${lines.join('\r\n')}\r\n`;

// 빈 폴더는 zip이나 복사 도구가 빼먹기도 해서 파일을 하나 넣어 둔다.
writeFileSync(
  join(folder, 'data', '이 폴더에 저장돼요.txt'),
  text([
    '설합은 이 data 폴더가 실행파일(seolhap.exe) 옆에 있으면 앱과 링크, 설정을 여기에 저장해요.',
    '',
    '- 폴더째 다른 PC나 USB로 옮기면 그대로 이어서 쓸 수 있어요.',
    '- 이 글 파일은 지워도 돼요. data 폴더는 지우지 마세요.',
    '  (폴더가 없으면 설합은 이 PC의 사용자 폴더에 저장해요.)',
  ]),
);

writeFileSync(
  join(folder, '읽어 주세요.txt'),
  text([
    `설합 ${version} (설치 없이 쓰는 묶음)`,
    '',
    '쓰는 법',
    '1. 이 폴더를 통째로 원하는 곳에 둬요. (예: 문서 폴더, USB)',
    '2. seolhap.exe를 실행해요. 화면 오른쪽 끝에 탭 두 개가 생겨요.',
    '3. 탭에 마우스를 0.5초 올려 두면 서랍이 열려요.',
    '4. 끝내려면 작업 표시줄 오른쪽의 설합 아이콘을 오른쪽 클릭하고 "종료"를 눌러요.',
    '',
    '알아 둘 것',
    '- 데이터는 옆의 data 폴더에 저장돼요. seolhap.exe와 data 폴더는 늘 함께 옮겨요.',
    '- 처음 실행할 때 "Windows의 PC 보호" 창이 뜨면 "추가 정보"를 누른 뒤 "실행"을 눌러요.',
    '- 화면을 그리는 데 Microsoft Edge WebView2 런타임을 써요. Windows 10·11에는 대개 들어 있어요.',
    '  실행해도 아무것도 나오지 않으면 설정 → 앱에서 "Microsoft Edge WebView2 Runtime"이 있는지 확인해요.',
    '- 화면을 그리며 생기는 임시 파일은 이 폴더가 아니라',
    '  %LOCALAPPDATA%\\com.seolhap.launcher 에 생겨요. 지워도 데이터는 그대로예요.',
    '- 설정에서 "Windows 시작 시 실행"을 켜면 지금 이 자리의 seolhap.exe가 등록돼요.',
    '  폴더를 옮긴 뒤에는 설정에서 껐다가 다시 켜요.',
    '- 지울 때는 먼저 설정에서 "Windows 시작 시 실행"을 끄고, 설합을 종료한 뒤 이 폴더를 지워요.',
    '',
    '만든 사람: Ally Hyerim Lee(알리)',
  ]),
);

// Windows에 들어 있는 tar(bsdtar)는 확장자를 보고 zip으로 묶는다.
// Git의 tar가 PATH의 앞에 있으면 zip을 만들지 못하므로 Windows 것을 경로로 부른다.
const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
execFileSync(tar, ['-a', '-c', '-f', zip, '-C', outDir, name], { stdio: 'inherit' });

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)}MB`;
console.log(`폴더: ${folder}`);
console.log(`zip:  ${zip} (${mb(statSync(zip).size)}, 실행파일 ${mb(statSync(exe).size)})`);
