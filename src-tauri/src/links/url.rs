//! 주소 검증과 정규화 (docs/04-data-model.md 2절 "규칙", docs/03-architecture.md 8절).
//!
//! - `http`, `https`만 받는다.
//! - 정규화는 **중복 판정에만** 쓴다: 스킴과 호스트를 소문자로, 경로 끝의 `/` 하나 제거,
//!   `#` 뒤 제거. 쿼리는 그대로 둔다.
//! - 저장은 입력한 그대로 한다 (앞뒤 공백을 떼고, 스킴만 소문자로 바꾼다. 스키마가 `^https?://`다).
//!
//! 브라우저 모드의 `src/lib/url.ts`가 같은 규칙을 따른다. 두 쪽 모두
//! `tests/fixtures/url-cases.json`의 표로 테스트한다.

struct Parts<'a> {
  /// 소문자로 바꾼 스킴 (`http` 또는 `https`)
  scheme: &'static str,
  userinfo: Option<&'a str>,
  host: &'a str,
  port: Option<&'a str>,
  path: &'a str,
  query: Option<&'a str>,
  /// 스킴 뒤(`://` 포함)부터 끝까지, 입력한 그대로
  after_scheme: &'a str,
}

fn parse(input: &str) -> Option<Parts<'_>> {
  let trimmed = input.trim();
  if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
    return None;
  }
  let (scheme, rest) = trimmed.split_once("://")?;
  let scheme = match scheme.to_ascii_lowercase().as_str() {
    "http" => "http",
    "https" => "https",
    _ => return None,
  };
  let after_scheme = &trimmed[trimmed.len() - rest.len() - 3..];

  let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
  let (authority, tail) = rest.split_at(authority_end);

  let (userinfo, host_port) = match authority.rsplit_once('@') {
    Some((userinfo, host_port)) => (Some(userinfo), host_port),
    None => (None, authority),
  };
  let (host, port) = if host_port.starts_with('[') {
    // IPv6 주소는 대괄호 안에 `:`이 있다.
    let end = host_port.find(']')? + 1;
    match &host_port[end..] {
      "" => (&host_port[..end], None),
      after => (&host_port[..end], Some(after.strip_prefix(':')?)),
    }
  } else {
    match host_port.rsplit_once(':') {
      Some((host, port)) => (host, Some(port)),
      None => (host_port, None),
    }
  };
  if host.is_empty() || port.is_some_and(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit())) {
    return None;
  }

  let without_fragment = tail.split_once('#').map_or(tail, |(before, _)| before);
  let (path, query) = match without_fragment.split_once('?') {
    Some((path, query)) => (path, Some(query)),
    None => (without_fragment, None),
  };

  Some(Parts { scheme, userinfo, host, port, path, query, after_scheme })
}

/// 중복 판정에 쓰는 모양. 받을 수 없는 주소면 `None`.
pub fn normalize(input: &str) -> Option<String> {
  let p = parse(input)?;
  let mut out = format!("{}://", p.scheme);
  if let Some(userinfo) = p.userinfo {
    out.push_str(userinfo);
    out.push('@');
  }
  out.push_str(&p.host.to_lowercase());
  if let Some(port) = p.port {
    out.push(':');
    out.push_str(port);
  }
  out.push_str(p.path.strip_suffix('/').unwrap_or(p.path));
  if let Some(query) = p.query {
    out.push('?');
    out.push_str(query);
  }
  Some(out)
}

/// 저장할 모양: 앞뒤 공백을 떼고 스킴만 소문자로 바꾼다. 받을 수 없는 주소면 `None`.
pub fn stored(input: &str) -> Option<String> {
  let p = parse(input)?;
  Some(format!("{}{}", p.scheme, p.after_scheme))
}

/// 호스트 이름 (소문자). 이름을 모르는 카드의 기본 이름으로 쓴다.
pub fn host(input: &str) -> Option<String> {
  parse(input).map(|p| p.host.to_lowercase())
}

#[cfg(test)]
mod tests {
  use serde_json::Value;

  use super::*;

  fn cases(group: &str) -> Vec<(String, Option<String>)> {
    let all: Value = serde_json::from_str(include_str!("../../../tests/fixtures/url-cases.json")).unwrap();
    all[group]
      .as_array()
      .unwrap()
      .iter()
      .map(|pair| (pair[0].as_str().unwrap().to_string(), pair[1].as_str().map(str::to_string)))
      .collect()
  }

  #[test]
  fn 정규화가_기준_표와_같다() {
    let cases = cases("normalize");
    assert!(cases.len() > 20);
    for (input, expected) in cases {
      assert_eq!(normalize(&input), expected, "입력: {input:?}");
    }
  }

  #[test]
  fn 호스트_이름이_기준_표와_같다() {
    for (input, expected) in cases("host") {
      assert_eq!(host(&input), expected, "입력: {input:?}");
    }
  }

  #[test]
  fn 저장할_모양이_기준_표와_같다() {
    for (input, expected) in cases("stored") {
      assert_eq!(stored(&input), expected, "입력: {input:?}");
    }
  }

  #[test]
  fn 끝의_빗금과_해시와_대소문자만_다른_주소는_같은_주소다() {
    let same = [
      "https://Example.com/docs/",
      "https://example.com/docs",
      "HTTPS://EXAMPLE.COM/docs#intro",
      "  https://example.com/docs/#a  ",
    ];
    let first = normalize(same[0]).unwrap();
    for url in same {
      assert_eq!(normalize(url).as_deref(), Some(first.as_str()), "{url}");
    }
    // 경로의 대소문자와 쿼리는 구분한다.
    assert_ne!(normalize("https://example.com/Docs"), Some(first.clone()));
    assert_ne!(normalize("https://example.com/docs?v=2"), Some(first));
  }
}
