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

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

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

// zip은 직접 묶는다 (바깥 도구를 부르지 않는다).
// 전에는 Windows에 들어 있는 tar로 묶었는데, GitHub의 빌드 PC에서는 그 tar가 한글 파일 이름을 묶다가
// 죽었다 (종료 코드 0xC0000005. 한국어 Windows에서는 됐다). 파일 이름은 UTF-8로 적고 그 표시(비트 11)를 켠다.
function makeZip(target, base, top) {
  const entries = [];
  const walk = (dir, inZip) => {
    entries.push({ name: `${inZip}/`, data: null });
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (item.isDirectory()) walk(join(dir, item.name), `${inZip}/${item.name}`);
      else entries.push({ name: `${inZip}/${item.name}`, data: readFileSync(join(dir, item.name)) });
    }
  };
  walk(join(base, top), top);

  // 날짜와 시각은 MS-DOS 형식이다 (2초 단위).
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const file = Buffer.from(name, 'utf8');
    const packed = data ? deflateRawSync(data, { level: 9 }) : Buffer.alloc(0);
    const sum = data ? crc32(data) : 0;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4); // 푸는 데 필요한 판: 2.0
    head.writeUInt16LE(0x0800, 6); // 이름이 UTF-8이다
    head.writeUInt16LE(data ? 8 : 0, 8); // deflate, 폴더는 그대로
    head.writeUInt16LE(time, 10);
    head.writeUInt16LE(date, 12);
    head.writeUInt32LE(sum, 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data ? data.length : 0, 22);
    head.writeUInt16LE(file.length, 26);
    parts.push(head, file, packed);

    const item = Buffer.alloc(46);
    item.writeUInt32LE(0x02014b50, 0);
    item.writeUInt16LE(20, 4);
    item.writeUInt16LE(20, 6);
    head.copy(item, 8, 6, 30); // 표시, 방식, 시각, 날짜, CRC, 크기 둘, 이름 길이, 덧붙임 길이
    item.writeUInt32LE(data ? 0x20 : 0x10, 38); // 파일 / 폴더
    item.writeUInt32LE(offset, 42);
    central.push(item, file);
    offset += head.length + file.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  writeFileSync(target, Buffer.concat([...parts, directory, end]));
}
makeZip(zip, outDir, name);

const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)}MB`;
console.log(`폴더: ${folder}`);
console.log(`zip:  ${zip} (${mb(statSync(zip).size)}, 실행파일 ${mb(statSync(exe).size)})`);
