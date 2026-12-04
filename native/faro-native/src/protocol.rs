//! The line protocol: one JSON request per line in, one JSON response per line out.
//!
//! Requests are `{"id": 1, "op": "head", "cwd": "/path", "args": []}`. Responses keep the same
//! id, say `ok`, and carry either `data` or a short `error` string. A long-lived process means an
//! id can be any JSON value; the caller decides what it means.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Deserialize)]
pub struct Request {
  /// Echoed back untouched. Any JSON value: tests and callers use numbers, a future may use strings.
  #[serde(default)]
  pub id: Value,
  pub op: String,
  /// The folder the question is about. Repository discovery walks up from here.
  #[serde(default)]
  pub cwd: String,
  /// Operation-specific strings: paths for `hash_files`, `--branch` for `status`, a commit limit
  /// (`--max-count=N`, `-n N` or a bare `N`) for `rev_count` and `log_touches`, `--cached` for
  /// `diff_numstat`.
  #[serde(default)]
  pub args: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Response {
  pub id: Value,
  pub ok: bool,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub data: Option<Value>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub error: Option<String>,
}

impl Response {
  pub fn ok(id: Value, data: Value) -> Self {
    Self { id, ok: true, data: Some(data), error: None }
  }

  pub fn err(id: Value, error: impl Into<String>) -> Self {
    Self { id, ok: false, data: None, error: Some(error.into()) }
  }
}
