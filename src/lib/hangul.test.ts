import { describe, expect, it } from 'vitest';
import { choseongOf, choseongs, isChoseong, isSyllable, matchAt, splitClusters, strokes } from './hangul';

const chars = (text: string) => Array.from(text);
/** `text`의 맨 앞에서 `query`가 맞는가 */
const starts = (text: string, query: string) => matchAt(chars(text), 0, chars(query));

describe('초성', () => {
  it('한글 음절에서 초성을 뽑는다', () => {
    expect(choseongOf('회')).toBe('ㅎ');
    expect(choseongOf('의')).toBe('ㅇ');
    expect(choseongOf('록')).toBe('ㄹ');
    expect(choseongOf('가')).toBe('ㄱ');
    expect(choseongOf('힣')).toBe('ㅎ');
    expect(choseongOf('까')).toBe('ㄲ');
  });

  it('한글 음절이 아니면 글자 그대로 둔다', () => {
    expect(choseongOf('A')).toBe('A');
    expect(choseongOf('1')).toBe('1');
    expect(choseongOf('ㅎ')).toBe('ㅎ');
    expect(choseongs('회의록 2부 A')).toBe('ㅎㅇㄹ 2ㅂ A');
  });

  it('초성 자모와 음절을 가린다', () => {
    expect(isChoseong('ㅎ')).toBe(true);
    expect(isChoseong('ㄲ')).toBe(true);
    expect(isChoseong('ㄳ')).toBe(false);
    expect(isChoseong('ㅏ')).toBe(false);
    expect(isChoseong('회')).toBe(false);
    expect(isSyllable('회')).toBe(true);
    expect(isSyllable('ㅎ')).toBe(false);
    expect(isSyllable('a')).toBe(false);
  });

  it('따로 적힌 겹받침 자모를 편다', () => {
    expect(splitClusters('ㄳ')).toBe('ㄱㅅ');
    expect(splitClusters('ㅄㅎ')).toBe('ㅂㅅㅎ');
    expect(splitClusters('ㄺ ㅀ')).toBe('ㄹㄱ ㄹㅎ');
    // 음절 안의 받침과 쌍자음은 그대로다.
    expect(splitClusters('값 ㄲ')).toBe('값 ㄲ');
  });
});

describe('누르는 자모', () => {
  it('음절을 누르는 차례대로 편다', () => {
    expect(strokes('가')).toBe('ㄱㅏ');
    expect(strokes('회')).toBe('ㅎㅗㅣ');
    expect(strokes('횡')).toBe('ㅎㅗㅣㅇ');
    expect(strokes('값')).toBe('ㄱㅏㅂㅅ');
    expect(strokes('있')).toBe('ㅇㅣㅆ');
    expect(strokes('a')).toBe('a');
  });
});

describe('글자 맞추기', () => {
  it('"ㅎㅇㄹ"로 "회의록"이 맞는다', () => {
    expect(starts('회의록', 'ㅎㅇㄹ')).toBe(true);
    expect(starts('회의록', 'ㅎㅇ')).toBe(true);
    expect(starts('회의록', 'ㅎㅇㅁ')).toBe(false);
    expect(starts('회의', 'ㅎㅇㄹ')).toBe(false);
  });

  it('"회ㅇ록"처럼 섞어 쳐도 글자별로 맞춘다', () => {
    expect(starts('회의록', '회ㅇ록')).toBe(true);
    expect(starts('회의록', 'ㅎ의록')).toBe(true);
    expect(starts('회의록', '회의ㄹ')).toBe(true);
    expect(starts('회의록', '회ㅁ록')).toBe(false);
    expect(starts('회의록', '화ㅇ록')).toBe(false);
  });

  it('초성 자모는 그 초성으로 시작하는 글자하고만 맞는다', () => {
    expect(starts('까치', 'ㄲㅊ')).toBe(true);
    expect(starts('까치', 'ㄱㅊ')).toBe(false);
    expect(starts('ABC', 'ㅇ')).toBe(false);
    expect(starts('ㅎㅎ', 'ㅎㅎ')).toBe(true);
  });

  it('가운데에서도 맞춘다', () => {
    const text = chars('주간 회의록');
    expect(matchAt(text, 3, chars('ㅎㅇㄹ'))).toBe(true);
    expect(matchAt(text, 0, chars('ㅎㅇㄹ'))).toBe(false);
    expect(matchAt(text, 4, chars('ㅎㅇㄹ'))).toBe(false);
  });

  it('치는 중인 마지막 글자는 누른 자모가 이어지면 맞는다', () => {
    // "회의록"을 치는 동안 입력창이 거치는 모습들
    for (const typing of ['ㅎ', '호', '회', '횡', '회으', '회의', '회읠', '회의로', '회의록']) {
      expect(starts('회의록', typing), typing).toBe(true);
    }
    expect(starts('닭고기', '달')).toBe(true);
    expect(starts('각시', '갃')).toBe(true);
    expect(starts('가나다', '간')).toBe(true);
  });

  it('치는 중이어도 다른 글자와는 맞지 않는다', () => {
    expect(starts('회의록', '횟')).toBe(false);
    expect(starts('회의록', '회읨')).toBe(false);
    expect(starts('고아', '과')).toBe(false);
    expect(starts('회의록', '화')).toBe(false);
    // 마지막 글자가 아니면 끝까지 같아야 한다.
    expect(starts('회의록', '호의')).toBe(false);
    expect(starts('강의', '가의')).toBe(false);
  });

  it('범위를 벗어나거나 빈 검색어면 맞지 않는다', () => {
    expect(matchAt(chars('회의'), 1, chars('의록'))).toBe(false);
    expect(matchAt(chars('회의'), 0, [])).toBe(false);
    expect(matchAt(chars('회의'), -1, chars('회'))).toBe(false);
  });
});
