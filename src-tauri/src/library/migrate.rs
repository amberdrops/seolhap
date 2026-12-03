//! 버전 올리기 틀 (docs/04-data-model.md 6절).
//!
//! - `schemaVersion`이 앱이 아는 값보다 작으면 변환 함수를 순서대로 거친다.
//!   변환하기 전의 파일은 부른 쪽이 백업한다.
//! - 앱이 아는 값보다 크면 읽기만 하고 저장하지 않는다.
//!
//! 지금은 버전이 1뿐이라 변환 함수가 없다. 2가 생기면 `LIBRARY_STEPS`에
//! `migrate_1_to_2`를 넣고 `model::SCHEMA_VERSION`을 올린다.

use serde_json::Value;

/// 한 버전을 다음 버전으로 바꾸는 함수. `schemaVersion`은 틀이 올려 준다.
pub type Step = fn(Value) -> Result<Value, String>;

/// `LIBRARY_STEPS[i]`는 버전 `i + 1`의 데이터를 `i + 2`로 바꾼다.
pub const LIBRARY_STEPS: &[Step] = &[];
pub const SETTINGS_STEPS: &[Step] = &[];

#[derive(Debug, PartialEq)]
pub enum Outcome {
  /// 앱이 아는 버전 그대로다
  Current(Value),
  /// 옛 버전을 변환했다. `from`은 변환하기 전의 버전이다.
  Migrated { value: Value, from: u64 },
  /// 앱이 아는 값보다 크다. 읽기만 하고 저장하지 않는다.
  Newer { value: Value, version: u64 },
}

/// 앱이 아는 버전: 변환 함수의 수 + 1.
pub fn current(steps: &[Step]) -> u64 {
  steps.len() as u64 + 1
}

pub fn run(mut value: Value, steps: &[Step]) -> Result<Outcome, String> {
  let version = value.get("schemaVersion").and_then(Value::as_u64).filter(|v| *v >= 1).ok_or("schemaVersion이 없거나 숫자가 아니에요")?;
  let known = current(steps);
  if version > known {
    return Ok(Outcome::Newer { value, version });
  }
  if version == known {
    return Ok(Outcome::Current(value));
  }
  for (index, step) in steps.iter().enumerate().skip(version as usize - 1) {
    let to = index as u64 + 2;
    value = step(value).map_err(|why| format!("버전 {}에서 {to}로 바꾸지 못했어요: {why}", to - 1))?;
    match value.as_object_mut() {
      Some(object) => object.insert("schemaVersion".into(), to.into()),
      None => return Err(format!("버전 {to}로 바꾼 결과가 객체가 아니에요")),
    };
  }
  Ok(Outcome::Migrated { value, from: version })
}

#[cfg(test)]
mod tests {
  use serde_json::json;

  use super::*;

  // 가짜 변환: 1→2는 `name`을 `title`로 옮기고, 2→3은 `tags`를 더한다.
  fn one_to_two(mut value: Value) -> Result<Value, String> {
    let object = value.as_object_mut().ok_or("객체가 아니에요")?;
    let name = object.remove("name").ok_or("name이 없어요")?;
    object.insert("title".into(), name);
    Ok(value)
  }

  fn two_to_three(mut value: Value) -> Result<Value, String> {
    value.as_object_mut().ok_or("객체가 아니에요")?.insert("tags".into(), json!([]));
    Ok(value)
  }

  const STEPS: &[Step] = &[one_to_two, two_to_three];

  #[test]
  fn 지금은_버전이_1뿐이고_모델이_아는_버전과_같다() {
    assert_eq!(current(LIBRARY_STEPS), crate::library::model::SCHEMA_VERSION);
    assert_eq!(current(SETTINGS_STEPS), crate::settings::SCHEMA_VERSION);
  }

  #[test]
  fn 아는_버전은_그대로_둔다() {
    let value = json!({ "schemaVersion": 3, "title": "가", "tags": ["x"] });
    assert_eq!(run(value.clone(), STEPS), Ok(Outcome::Current(value)));
    let v1 = json!({ "schemaVersion": 1 });
    assert_eq!(run(v1.clone(), LIBRARY_STEPS), Ok(Outcome::Current(v1)));
  }

  #[test]
  fn 옛_버전은_변환_함수를_순서대로_거친다() {
    let out = run(json!({ "schemaVersion": 1, "name": "가" }), STEPS).unwrap();
    assert_eq!(out, Outcome::Migrated { value: json!({ "schemaVersion": 3, "title": "가", "tags": [] }), from: 1 });

    // 2에서 시작하면 2→3만 거친다.
    let out = run(json!({ "schemaVersion": 2, "title": "나" }), STEPS).unwrap();
    assert_eq!(out, Outcome::Migrated { value: json!({ "schemaVersion": 3, "title": "나", "tags": [] }), from: 2 });
  }

  #[test]
  fn 더_새_버전은_건드리지_않고_알려_준다() {
    let value = json!({ "schemaVersion": 4, "future": true });
    assert_eq!(run(value.clone(), STEPS), Ok(Outcome::Newer { value: value.clone(), version: 4 }));
    assert_eq!(run(json!({ "schemaVersion": 2 }), LIBRARY_STEPS), Ok(Outcome::Newer { value: json!({ "schemaVersion": 2 }), version: 2 }));
  }

  #[test]
  fn 버전을_알_수_없거나_변환이_실패하면_오류다() {
    assert!(run(json!({ "name": "가" }), STEPS).is_err());
    assert!(run(json!({ "schemaVersion": "1" }), STEPS).is_err());
    assert!(run(json!({ "schemaVersion": 0 }), STEPS).is_err());
    assert!(run(json!([1, 2]), STEPS).is_err());
    // 1→2가 `name`을 찾지 못한다.
    let error = run(json!({ "schemaVersion": 1 }), STEPS).unwrap_err();
    assert!(error.contains("버전 1에서 2로"), "{error}");
  }
}
