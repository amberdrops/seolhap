// 주소 검증과 정규화. 규칙은 docs/04-data-model.md 2절, 기준 구현은 src-tauri/src/links/url.rs다.
// 브라우저 모드의 mock이 쓰고, 두 쪽 모두 tests/fixtures/url-cases.json의 표로 테스트한다.
//
// - http, https만 받는다.
// - 정규화는 중복 판정에만 쓴다: 스킴과 호스트를 소문자로, 경로 끝의 `/` 하나 제거, `#` 뒤 제거.
//   쿼리는 그대로 둔다.
// - 저장은 입력한 그대로 한다 (앞뒤 공백을 떼고, 스킴만 소문자로 바꾼다).

interface Parts {
  scheme: 'http' | 'https';
  userinfo: string | null;
  host: string;
  port: string | null;
  path: string;
  query: string | null;
  /** 스킴 뒤(`://` 포함)부터 끝까지, 입력한 그대로 */
  afterScheme: string;
}

function parse(input: string): Parts | null {
  const trimmed = input.trim();
  // 공백과 제어 문자가 섞인 것은 주소가 아니다.
  if (/[\s\u0000-\u001f\u007f-\u009f]/u.test(trimmed)) return null;
  const at = trimmed.indexOf('://');
  if (at < 0) return null;
  const scheme = trimmed.slice(0, at).toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') return null;
  const afterScheme = trimmed.slice(at);
  const rest = trimmed.slice(at + 3);

  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd < 0 ? rest : rest.slice(0, authorityEnd);
  const tail = authorityEnd < 0 ? '' : rest.slice(authorityEnd);

  const split = authority.lastIndexOf('@');
  const userinfo = split < 0 ? null : authority.slice(0, split);
  const hostPort = split < 0 ? authority : authority.slice(split + 1);

  let host: string;
  let port: string | null;
  if (hostPort.startsWith('[')) {
    // IPv6 주소는 대괄호 안에 `:`이 있다.
    const end = hostPort.indexOf(']');
    if (end < 0) return null;
    host = hostPort.slice(0, end + 1);
    const after = hostPort.slice(end + 1);
    if (after === '') port = null;
    else if (after.startsWith(':')) port = after.slice(1);
    else return null;
  } else {
    const colon = hostPort.lastIndexOf(':');
    host = colon < 0 ? hostPort : hostPort.slice(0, colon);
    port = colon < 0 ? null : hostPort.slice(colon + 1);
  }
  if (host === '' || (port !== null && !/^[0-9]+$/.test(port))) return null;

  const hash = tail.indexOf('#');
  const withoutFragment = hash < 0 ? tail : tail.slice(0, hash);
  const question = withoutFragment.indexOf('?');
  const path = question < 0 ? withoutFragment : withoutFragment.slice(0, question);
  const query = question < 0 ? null : withoutFragment.slice(question + 1);

  return { scheme, userinfo, host, port, path, query, afterScheme };
}

/** 중복 판정에 쓰는 모양. 받을 수 없는 주소면 null. */
export function normalizeUrl(input: string): string | null {
  const p = parse(input);
  if (!p) return null;
  let out = `${p.scheme}://`;
  if (p.userinfo !== null) out += `${p.userinfo}@`;
  out += p.host.toLowerCase();
  if (p.port !== null) out += `:${p.port}`;
  out += p.path.endsWith('/') ? p.path.slice(0, -1) : p.path;
  if (p.query !== null) out += `?${p.query}`;
  return out;
}

/** 저장할 모양: 앞뒤 공백을 떼고 스킴만 소문자로 바꾼다. 받을 수 없는 주소면 null. */
export function storedUrl(input: string): string | null {
  const p = parse(input);
  return p ? `${p.scheme}${p.afterScheme}` : null;
}

/** 호스트 이름 (소문자). 이름을 모르는 카드의 기본 이름으로 쓴다. */
export function hostOf(input: string): string | null {
  return parse(input)?.host.toLowerCase() ?? null;
}
