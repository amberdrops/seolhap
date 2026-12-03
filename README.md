# 설합

자주 쓰는 앱과 링크를 서랍에 보관해 두고 꺼내 쓰는 Windows용 런처입니다. '설합'은 서랍의 옛말입니다.

화면 가장자리에 얇은 탭 두 개(앱, 링크)가 붙어 있고, 탭에 마우스를 잠깐 올려 두면 원목 서랍이 미끄러져 나옵니다. 쓰고 나면 서랍은 다시 들어가고, 하던 일의 커서는 그대로 남습니다.

## 할 수 있는 일

- **앱 서랍**: 실행파일이나 바로가기를 끌어다 놓으면 칸에 담깁니다. 칸은 이름을 붙여 나눌 수 있고, 누르면 실행됩니다.
- **링크 서랍**: 웹 주소를 붙여넣거나 끌어다 놓으면 카드로 담깁니다. 도서관 카드 목록함처럼 분류별로 색을 달리해 꽂아 둡니다. 크롬, 엣지, 웨일의 즐겨찾기를 가져올 수 있습니다.
- **검색**: 이름으로 찾습니다. 초성만 쳐도 됩니다 (`ㅎㅇㄹ` → 회의록).
- **단축키**: 앱 서랍 `Ctrl+Alt+Space`, 링크 서랍 `Ctrl+Alt+L`. 설정에서 바꿀 수 있습니다.
- **방해하지 않기**: 스쳐 지나가는 마우스에는 반응하지 않고, 전체화면 프로그램이나 발표 중에는 탭이 숨습니다.
- **내 PC에만 저장**: 계정, 동기화, 사용 통계 수집이 없습니다. 인터넷을 쓰는 것은 설정에서 켰을 때의 사이트 아이콘 받기 하나뿐입니다.

모니터가 여러 대면 탭을 붙일 모니터와 가장자리(왼쪽, 오른쪽)를 고를 수 있고, 탭을 위아래로 끌어 자리를 옮길 수 있습니다. 탭은 둘 중 하나만 켜 둘 수도 있습니다.

## 설치

Windows 10, 11에서 씁니다. 관리자 권한은 필요하지 않습니다 (현재 사용자에게만 설치합니다).

[Releases](https://github.com/amberdrops/seolhap/releases)에서 받습니다.

- **설치 파일**: `seolhap_1.0.0_x64-setup.exe`를 실행합니다.
- **설치 없이 쓰기**: `seolhap-portable-1.0.0.zip`을 풀어 `seolhap.exe`를 실행합니다. 데이터는 실행파일 옆의 `data` 폴더에 저장됩니다.

서명하지 않은 프로그램이라 처음 실행할 때 Windows가 "PC 보호" 창을 띄울 수 있습니다. "추가 정보"를 누르면 "실행" 단추가 나옵니다.

화면을 그리는 데 WebView2 런타임을 씁니다. Windows 11에는 들어 있고, 없는 PC에서는 설치 파일이 내려받습니다.

## 쓰는 법

1. 화면 오른쪽 끝의 탭에 마우스를 0.5초 올려 두거나 탭을 누릅니다.
2. 앱 서랍에는 바탕화면의 바로가기나 실행파일을 끌어다 놓습니다. 링크 서랍에서는 주소를 복사해 서랍 위에서 `Ctrl+V`를 누릅니다.
3. 서랍 밖으로 마우스를 옮기거나 `Esc`를 누르면 닫힙니다. 열어 두고 싶으면 제목 줄의 고정 단추를 누릅니다.

설정은 서랍 제목 줄의 톱니바퀴나 트레이 아이콘에서 엽니다.

## 직접 빌드하기

준비물: Node.js LTS, Rust(rustup), Microsoft C++ Build Tools("C++를 사용한 데스크톱 개발").

```powershell
npm install
npm run tauri dev        # 개발 모드로 띄우기
npx tauri build          # 설치 파일 만들기 (src-tauri/target/release/bundle/nsis)
node tools/make-portable.mjs   # 설치 없이 쓰는 묶음 만들기
```

Rust 없이 화면만 보려면 `npm run dev`로 브라우저에서 엽니다. 이때는 예시 데이터(`data-sample/`)로 동작합니다.

테스트:

```powershell
npm test                 # 단위 테스트 (Vitest)
npm run test:e2e         # 브라우저 모드 화면 테스트 (Playwright)
cargo test               # src-tauri 폴더에서
```

## 폴더

| 폴더 | 내용 |
| --- | --- |
| `src/` | 화면 (React + TypeScript). 탭 창만 프레임워크 없이 만들었습니다 |
| `src-tauri/` | 창 관리, 저장, 실행, Windows 연동 (Rust, Tauri 2) |
| `assets/` | 글꼴과 나무·종이·황동 그림. `manifest.json`이 목록입니다 |
| `schema/`, `data-sample/` | 저장 파일의 JSON 스키마와 예시 데이터 |
| `tests/` | 화면 테스트와, Rust와 화면이 함께 쓰는 기준 예시 |
| `tools/` | 휴대 묶음 만들기, 그림 후처리 |

## 만든 사람

Ally Hyerim Lee (알리)

글꼴은 [Pretendard](https://github.com/orioncactus/pretendard)(SIL Open Font License 1.1)를 씁니다.
