// 한글 검색의 바탕: 초성 뽑기와 글자 맞추기 (docs/02-ux-spec.md 5절, docs/03-architecture.md 5절).
// 외부 라이브러리 없이 계산한다. 한글 음절 = 0xAC00 + 초성×588 + 중성×28 + 종성.

const FIRST = 0xac00;
const LAST = 0xd7a3;

const CHOSEONG = [...'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'];
const JUNGSEONG = [...'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ'];
const JONGSEONG = ['', ...'ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ'];

/** 두 번 눌러 만드는 자모를 누른 차례대로 편 것 (두벌식). 쌍자음은 한 번에 누르므로 펴지 않는다 */
const TWO_STROKES: Record<string, string> = {
  ㄳ: 'ㄱㅅ',
  ㄵ: 'ㄴㅈ',
  ㄶ: 'ㄴㅎ',
  ㄺ: 'ㄹㄱ',
  ㄻ: 'ㄹㅁ',
  ㄼ: 'ㄹㅂ',
  ㄽ: 'ㄹㅅ',
  ㄾ: 'ㄹㅌ',
  ㄿ: 'ㄹㅍ',
  ㅀ: 'ㄹㅎ',
  ㅄ: 'ㅂㅅ',
  ㅘ: 'ㅗㅏ',
  ㅙ: 'ㅗㅐ',
  ㅚ: 'ㅗㅣ',
  ㅝ: 'ㅜㅓ',
  ㅞ: 'ㅜㅔ',
  ㅟ: 'ㅜㅣ',
  ㅢ: 'ㅡㅣ',
};

const CHOSEONG_SET = new Set(CHOSEONG);

/** 한글 음절 한 글자인가 (가~힣) */
export function isSyllable(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return ch.length === 1 && code >= FIRST && code <= LAST;
}

/** 초성으로 쓰이는 자모인가 (ㄱ, ㄲ, ㄴ … ㅎ). ㄳ 같은 겹받침은 아니다 */
export function isChoseong(ch: string): boolean {
  return CHOSEONG_SET.has(ch);
}

/** 그 글자의 초성. 한글 음절이 아니면 글자 그대로 */
export function choseongOf(ch: string): string {
  if (!isSyllable(ch)) return ch;
  return CHOSEONG[Math.floor((ch.charCodeAt(0) - FIRST) / 588)];
}

/** 글의 초성만 이은 것. 한글이 아닌 글자는 그대로 둔다 (예: "회의록 2부" → "ㅎㅇㄹ 2ㅂ") */
export function choseongs(text: string): string {
  return Array.from(text, choseongOf).join('');
}

/** 그 글자를 치려고 누르는 자모를 차례대로 (예: "횡" → "ㅎㅗㅣㅇ"). 한글 음절이 아니면 글자 그대로 */
export function strokes(ch: string): string {
  if (!isSyllable(ch)) return ch;
  const offset = ch.charCodeAt(0) - FIRST;
  const jung = JUNGSEONG[Math.floor((offset % 588) / 28)];
  const jong = JONGSEONG[offset % 28];
  return CHOSEONG[Math.floor(offset / 588)] + (TWO_STROKES[jung] ?? jung) + (TWO_STROKES[jong] ?? jong);
}

/**
 * 따로 적힌 겹받침 자모를 편다 (ㄳ → ㄱㅅ). 초성만 이어 칠 때 입력기에 따라 두 자음이 하나로
 * 묶여 나오기도 한다. 음절 안의 받침은 건드리지 않는다.
 */
export function splitClusters(text: string): string {
  return text.replace(/[ㄳㄵㄶㄺ-ㅀㅄ]/g, (ch) => TWO_STROKES[ch] ?? ch);
}

/**
 * `text`의 `at`번째 글자부터 `query`가 맞는가. 둘 다 글자(코드 포인트) 배열이고, 대소문자는 부른 쪽이 맞춰 둔다.
 *
 * - 검색어의 초성 자모는 그 초성으로 시작하는 글자와 맞는다 ("ㅎ"과 "회"). 그래서 "ㅎㅇㄹ"도 "회ㅇ록"도 "회의록"과 맞는다.
 * - 그 밖의 글자는 같아야 한다.
 * - 검색어의 **마지막 글자**는 치는 중일 수 있다. 누른 자모가 이어지는 글의 앞부분이면 맞는 것으로 본다.
 *   "회의록"을 치는 동안 입력창은 "호", "회", "횡", "회의", "회읠"…을 거친다. 이때마다 결과가 사라졌다 나타나지 않게 한다.
 */
export function matchAt(text: readonly string[], at: number, query: readonly string[]): boolean {
  if (query.length === 0 || at < 0 || at + query.length > text.length) return false;
  const last = query.length - 1;
  for (let k = 0; k <= last; k++) {
    const typed = query[k];
    const there = text[at + k];
    if (typed === there) continue;
    if (isChoseong(typed)) {
      if (choseongOf(there) === typed) continue;
      return false;
    }
    if (k === last && isSyllable(typed) && isSyllable(there)) {
      // 받침으로 붙어 있는 자음은 다음 글자의 초성이 될 수 있다 ("횡" → "회" + "ㅇ…").
      const ahead = strokes(there) + strokes(text[at + k + 1] ?? '');
      if (ahead.startsWith(strokes(typed))) continue;
    }
    return false;
  }
  return true;
}
