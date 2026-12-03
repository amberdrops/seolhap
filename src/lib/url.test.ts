import { describe, expect, it } from 'vitest';
import cases from '../../tests/fixtures/url-cases.json';
import { hostOf, normalizeUrl, storedUrl } from './url';

// Rust의 links/url.rs와 같은 표를 쓴다. 두 구현이 어긋나면 한쪽 테스트가 떨어진다.
type Case = [input: string, expected: string | null];

describe('주소 정규화 (기준 표)', () => {
  it.each(cases.normalize as Case[])('normalize %j → %j', (input, expected) => {
    expect(normalizeUrl(input)).toBe(expected);
  });

  it.each(cases.host as Case[])('host %j → %j', (input, expected) => {
    expect(hostOf(input)).toBe(expected);
  });

  it.each(cases.stored as Case[])('stored %j → %j', (input, expected) => {
    expect(storedUrl(input)).toBe(expected);
  });

  it('표가 비어 있지 않다', () => {
    expect(cases.normalize.length).toBeGreaterThan(20);
  });
});
