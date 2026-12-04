//! End-to-end parity: the sidecar's answers must equal what the `git` CLI says for the same
//! repository. These tests build throwaway repositories with the real CLI and speak NDJSON to the
//! freshly built binary, so a change in either side is caught before the daemon ever sees it.

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Value};

static NEXT: AtomicU64 = AtomicU64::new(0);

struct TempDir(PathBuf);

impl TempDir {
  fn new(name: &str) -> Self {
    let path = std::env::temp_dir().join(format!(
      "faro-native-{name}-{}-{}",
      std::process::id(),
      NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir_all(&path).expect("create temp folder");
    Self(path)
  }

  fn path(&self) -> &Path {
    &self.0
  }
}

impl Drop for TempDir {
  fn drop(&mut self) {
    let _ = fs::remove_dir_all(&self.0);
  }
}

struct Sidecar {
  child: Child,
  stdin: ChildStdin,
  stdout: BufReader<ChildStdout>,
  next: u64,
}

impl Sidecar {
  fn new() -> Self {
    let mut child = Command::new(env!("CARGO_BIN_EXE_faro-native"))
      .stdin(Stdio::piped())
      .stdout(Stdio::piped())
      .stderr(Stdio::inherit())
      .spawn()
      .expect("spawn faro-native");
    let stdin = child.stdin.take().expect("stdin");
    let stdout = BufReader::new(child.stdout.take().expect("stdout"));
    Self { child, stdin, stdout, next: 1 }
  }

  fn call(&mut self, op: &str, cwd: &Path, args: &[&str]) -> Value {
    let id = self.next;
    self.next += 1;
    let request = json!({ "id": id, "op": op, "cwd": cwd, "args": args });
    writeln!(self.stdin, "{request}").expect("write request");
    self.stdin.flush().expect("flush request");
    let mut line = String::new();
    self.stdout.read_line(&mut line).expect("read response");
    assert!(!line.is_empty(), "{op}: the sidecar closed the stream");
    let response: Value = serde_json::from_str(&line).expect("response is JSON");
    assert_eq!(response["id"], json!(id), "{op}: id echoed");
    assert_eq!(response["ok"], json!(true), "{op}: {response}");
    response["data"].clone()
  }
}

impl Drop for Sidecar {
  fn drop(&mut self) {
    let _ = self.child.kill();
    let _ = self.child.wait();
  }
}

fn git(cwd: &Path, args: &[&str]) -> String {
  let output = Command::new("git")
    .args([
      "-c",
      "core.autocrlf=false",
      "-c",
      "user.email=t@t",
      "-c",
      "user.name=t",
    ])
    .args(args)
    .current_dir(cwd)
    .env("GIT_OPTIONAL_LOCKS", "0")
    .output()
    .expect("run git");
  assert!(
    output.status.success(),
    "git {args:?} failed: {}",
    String::from_utf8_lossy(&output.stderr)
  );
  String::from_utf8(output.stdout).expect("git output is UTF-8 in these tests")
}

/// Git without the `core.autocrlf=false` override, so a repository's own config applies: the
/// conversion test needs the CLI and the sidecar to read the same setting.
fn plain_git(cwd: &Path, args: &[&str]) -> String {
  let output = Command::new("git")
    .args(args)
    .current_dir(cwd)
    .env("GIT_OPTIONAL_LOCKS", "0")
    .output()
    .expect("run git");
  assert!(
    output.status.success(),
    "git {args:?} failed: {}",
    String::from_utf8_lossy(&output.stderr)
  );
  String::from_utf8(output.stdout).expect("git output is UTF-8 in these tests")
}

/// `git status --porcelain=v1 -z -unormal` with no overrides, parsed like `cli_status`.
fn plain_cli_status(cwd: &Path) -> Vec<(String, String)> {
  let raw = plain_git(cwd, &["status", "--porcelain=v1", "-z", "-unormal"]);
  let fields: Vec<&str> = raw.split('\0').collect();
  let mut out = Vec::new();
  let mut i = 0;
  while i < fields.len() {
    let field = fields[i];
    i += 1;
    if field.is_empty() {
      continue;
    }
    let code = &field[..2];
    out.push((code.to_string(), field[3..].to_string()));
    if code.starts_with('R') || code.starts_with('C') {
      i += 1;
    }
  }
  out.sort();
  out
}

fn write(cwd: &Path, path: &str, text: &str) {
  let full = cwd.join(path);
  fs::create_dir_all(full.parent().expect("parent")).expect("create parent");
  fs::write(full, text).expect("write file");
}

fn repo() -> TempDir {
  let dir = TempDir::new("repo");
  git(dir.path(), &["init", "-q", "-b", "main"]);
  write(dir.path(), "README.md", "# hello\n");
  write(dir.path(), "src/a.txt", "one\n");
  write(dir.path(), "src/gone.txt", "bye\n");
  git(dir.path(), &["add", "-A"]);
  git(dir.path(), &["commit", "-qm", "init"]);
  dir
}

/// `git status --porcelain=v1 -z` as (XY, path) pairs, with a rename's old path skipped the way
/// the porcelain parser in `server/git.ts` skips it.
fn cli_status(cwd: &Path) -> Vec<(String, String)> {
  let raw = git(cwd, &["status", "--porcelain=v1", "-z", "-unormal"]);
  let fields: Vec<&str> = raw.split('\0').collect();
  let mut out = Vec::new();
  let mut i = 0;
  while i < fields.len() {
    let field = fields[i];
    i += 1;
    if field.is_empty() {
      continue;
    }
    assert!(field.len() >= 4, "short porcelain field: {field:?}");
    let code = &field[..2];
    let path = &field[3..];
    out.push((code.to_string(), path.to_string()));
    if code.starts_with('R') || code.starts_with('C') {
      i += 1;
    }
  }
  out.sort();
  out
}

fn native_status(data: &Value) -> Vec<(String, String)> {
  let mut out: Vec<(String, String)> = data["entries"]
    .as_array()
    .expect("entries")
    .iter()
    .map(|entry| {
      let x = entry["index"].as_str().unwrap_or(" ");
      let y = entry["worktree"].as_str().unwrap_or(" ");
      (format!("{x}{y}"), entry["path"].as_str().expect("path").to_string())
    })
    .collect();
  out.sort();
  out
}

fn slash(path: &str) -> String {
  path.replace('\\', "/").trim_end_matches('/').to_string()
}

#[test]
fn head_and_top_match_git() {
  let dir = repo();
  let mut faro = Sidecar::new();
  let head = faro.call("head", dir.path(), &[]);
  assert_eq!(head["head"], json!(git(dir.path(), &["rev-parse", "HEAD"]).trim()));
  let top = faro.call("top", dir.path(), &[]);
  let expected = git(dir.path(), &["rev-parse", "--show-toplevel"]);
  assert_eq!(slash(top["top"].as_str().expect("top")), slash(expected.trim()));

  // From a subfolder, both still answer about the repository root.
  let top = faro.call("top", &dir.path().join("src"), &[]);
  assert_eq!(slash(top["top"].as_str().expect("top")), slash(expected.trim()));
}

#[test]
fn status_matches_porcelain_for_every_change_kind() {
  let dir = repo();
  write(dir.path(), "src/a.txt", "one changed\n");
  write(dir.path(), "src/staged.txt", "new and staged\n");
  git(dir.path(), &["add", "src/staged.txt"]);
  git(dir.path(), &["rm", "-q", "src/gone.txt"]);
  write(dir.path(), "untracked.txt", "new\n");
  write(dir.path(), "newdir/one.txt", "1\n");
  write(dir.path(), "newdir/two.txt", "2\n");
  write(dir.path(), ".gitignore", "ignored.txt\n");
  write(dir.path(), "ignored.txt", "not listed\n");
  // Ignored files are not part of the answer.
  assert!(!git(dir.path(), &["status", "--porcelain=v1"]).contains("ignored.txt"));

  let mut faro = Sidecar::new();
  let data = faro.call("status", dir.path(), &[]);
  assert_eq!(native_status(&data), cli_status(dir.path()));

  assert_eq!(data["head"]["branch"], json!("main"));
  assert_eq!(data["hasHead"], json!(true));

  // `-unormal` collapses an untracked folder into one line with a slash.
  let paths: Vec<&str> = data["entries"]
    .as_array()
    .unwrap()
    .iter()
    .filter(|entry| entry["untracked"] == json!(true))
    .map(|entry| entry["path"].as_str().unwrap())
    .collect();
  assert!(paths.contains(&"untracked.txt"), "{paths:?}");
  assert!(paths.contains(&"newdir/"), "{paths:?}");
  assert!(!paths.iter().any(|path| path.starts_with("newdir/one")), "{paths:?}");
}

#[test]
fn status_matches_for_spaces_unicode_and_a_subfolder_cwd() {
  let dir = repo();
  write(dir.path(), "src/space name.txt", "space\n");
  write(dir.path(), "src/diseño.txt", "accent\n");
  write(dir.path(), "dir with space/inner.txt", "inner\n");
  git(dir.path(), &["add", "src/diseño.txt"]);

  let mut faro = Sidecar::new();
  let data = faro.call("status", dir.path(), &[]);
  assert_eq!(native_status(&data), cli_status(dir.path()));

  // Porcelain paths stay relative to the repository root wherever the question was asked.
  let from_sub = faro.call("status", &dir.path().join("src"), &[]);
  assert_eq!(native_status(&from_sub), cli_status(dir.path()));
}

#[test]
fn status_matches_with_core_autocrlf_true() {
  let dir = TempDir::new("autocrlf");
  plain_git(dir.path(), &["init", "-q", "-b", "main"]);
  plain_git(dir.path(), &["config", "user.email", "t@t"]);
  plain_git(dir.path(), &["config", "user.name", "t"]);
  plain_git(dir.path(), &["config", "core.autocrlf", "true"]);
  let file = dir.path().join("text.txt");
  // The index stores LF; a checkout writes CRLF, and status must still call that clean.
  fs::write(&file, "line one\nline two\n").unwrap();
  plain_git(dir.path(), &["add", "text.txt"]);
  plain_git(dir.path(), &["commit", "-qm", "init"]);
  fs::remove_file(&file).unwrap();
  plain_git(dir.path(), &["checkout", "--", "text.txt"]);
  assert!(fs::read(&file).unwrap().contains(&b'\r'), "the checkout wrote CRLF");
  assert_eq!(plain_cli_status(dir.path()), Vec::new(), "the CLI sees a clean tree");

  let mut faro = Sidecar::new();
  assert_eq!(native_status(&faro.call("status", dir.path(), &[])), plain_cli_status(dir.path()));

  fs::write(&file, "line one changed\r\nline two\r\n").unwrap();
  assert_eq!(native_status(&faro.call("status", dir.path(), &[])), plain_cli_status(dir.path()));
  assert_eq!(plain_cli_status(dir.path()), vec![(" M".to_string(), "text.txt".to_string())]);
}

#[test]
fn status_matches_for_a_staged_rename() {
  let dir = repo();
  git(dir.path(), &["mv", "src/a.txt", "src/renamed.txt"]);
  git(dir.path(), &["add", "-A"]);

  let mut faro = Sidecar::new();
  let data = faro.call("status", dir.path(), &[]);
  assert_eq!(native_status(&data), cli_status(dir.path()));

  let renamed = data["entries"]
    .as_array()
    .unwrap()
    .iter()
    .find(|entry| entry["path"] == json!("src/renamed.txt"))
    .expect("the new path is listed");
  assert_eq!(renamed["code"], json!("R"), "{renamed}");
  assert_eq!(renamed["origPath"], json!("src/a.txt"), "{renamed}");
}

#[test]
fn an_unborn_repository_still_answers() {
  let dir = TempDir::new("unborn");
  git(dir.path(), &["init", "-q", "-b", "main"]);
  write(dir.path(), "new.txt", "new\n");

  let mut faro = Sidecar::new();
  let status = faro.call("status", dir.path(), &[]);
  assert_eq!(native_status(&status), cli_status(dir.path()));
  assert_eq!(status["head"]["branch"], json!("main"));
  assert_eq!(status["hasHead"], json!(false));
  assert_eq!(faro.call("head", dir.path(), &[])["head"], Value::Null);
  assert_eq!(faro.call("ls_files", dir.path(), &[])["files"], json!([]));

  let summary = faro.call("summary", dir.path(), &[]);
  assert_eq!(summary["branch"], json!("main"));
  assert_eq!(summary["dirty"], json!(1));
  assert_eq!(summary["hasHead"], json!(false));
}

#[test]
fn ls_files_matches_git_exactly() {
  let dir = repo();
  write(dir.path(), "src/new.txt", "new\n");
  git(dir.path(), &["add", "src/new.txt"]);

  let mut faro = Sidecar::new();
  let data = faro.call("ls_files", dir.path(), &[]);
  let mut expected: Vec<String> = git(dir.path(), &["ls-files", "-z"])
    .split('\0')
    .filter(|path| !path.is_empty())
    .map(str::to_string)
    .collect();
  let mut actual: Vec<String> = data["files"]
    .as_array()
    .unwrap()
    .iter()
    .map(|path| path.as_str().unwrap().to_string())
    .collect();
  expected.sort();
  actual.sort();
  assert_eq!(actual, expected);

  // From a subfolder git lists that subtree, relative to the folder; .git lists everything.
  let from_sub = faro.call("ls_files", &dir.path().join("src"), &[]);
  let mut relative: Vec<String> = git(&dir.path().join("src"), &["ls-files", "-z"])
    .split('\0')
    .filter(|path| !path.is_empty())
    .map(str::to_string)
    .collect();
  let mut answered: Vec<String> = from_sub["files"]
    .as_array()
    .unwrap()
    .iter()
    .map(|path| path.as_str().unwrap().to_string())
    .collect();
  relative.sort();
  answered.sort();
  assert_eq!(answered, relative);
  assert_eq!(
    answered,
    vec!["a.txt".to_string(), "gone.txt".to_string(), "new.txt".to_string()]
  );

  let from_git_dir = faro.call("ls_files", &dir.path().join(".git"), &[]);
  let mut all: Vec<String> = from_git_dir["files"]
    .as_array()
    .unwrap()
    .iter()
    .map(|path| path.as_str().unwrap().to_string())
    .collect();
  all.sort();
  assert_eq!(all, expected);
}

#[test]
fn status_inside_the_git_directory_is_an_error_like_git() {
  let dir = repo();
  let mut faro = Sidecar::new();
  let request = json!({ "id": 1, "op": "status", "cwd": dir.path().join(".git"), "args": [] });
  writeln!(faro.stdin, "{request}").unwrap();
  faro.stdin.flush().unwrap();
  let mut line = String::new();
  faro.stdout.read_line(&mut line).unwrap();
  let response: Value = serde_json::from_str(&line).unwrap();
  assert_eq!(response["ok"], json!(false), "{response}");
  assert!(
    response["error"].as_str().unwrap().contains("work tree"),
    "{response}"
  );
}

#[test]
fn summary_reports_branch_divergence_and_the_dirty_count() {
  let dir = repo();
  git(dir.path(), &["remote", "add", "origin", "https://example.invalid/repo.git"]);
  git(dir.path(), &["update-ref", "refs/remotes/origin/main", "HEAD~0"]);
  git(dir.path(), &["config", "branch.main.remote", "origin"]);
  git(dir.path(), &["config", "branch.main.merge", "refs/heads/main"]);
  write(dir.path(), "src/a.txt", "moved on\n");
  git(dir.path(), &["commit", "-qam", "one local commit"]);
  // The tracking ref now points one commit behind HEAD.
  git(dir.path(), &["update-ref", "refs/remotes/origin/main", "HEAD~1"]);
  write(dir.path(), "dirty.txt", "uncommitted\n");

  let mut faro = Sidecar::new();
  let plain = faro.call("status", dir.path(), &[]);
  assert_eq!(plain["head"]["ahead"], json!(0), "a dirty-path read does not walk history");
  let branched = faro.call("status", dir.path(), &["--branch"]);
  assert_eq!(branched["head"]["ahead"], json!(1));
  assert_eq!(branched["head"]["behind"], json!(0));
  let data = faro.call("summary", dir.path(), &[]);
  assert_eq!(data["branch"], json!("main"));
  assert_eq!(data["upstream"], json!("origin/main"));
  assert_eq!(data["ahead"], json!(1));
  assert_eq!(data["behind"], json!(0));
  assert_eq!(data["dirty"], json!(cli_status(dir.path()).len()));
  assert_eq!(
    data["head"],
    json!(git(dir.path(), &["rev-parse", "HEAD"]).trim())
  );
}

#[test]
fn hash_files_is_sha256_in_parallel() {
  let dir = repo();
  write(dir.path(), "hash/hello.txt", "hello\n");
  write(dir.path(), "hash/empty.txt", "");
  let mut faro = Sidecar::new();
  let data = faro.call(
    "hash_files",
    dir.path(),
    &["hash/hello.txt", "hash/empty.txt", "hash/missing.txt"],
  );
  assert_eq!(
    data["hashes"]["hash/hello.txt"],
    json!("5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03")
  );
  assert_eq!(
    data["hashes"]["hash/empty.txt"],
    json!("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
  );
  assert_eq!(data["hashes"]["hash/missing.txt"], Value::Null);
}

#[test]
fn a_folder_outside_a_repository_is_an_error_not_an_empty_answer() {
  let dir = TempDir::new("plain");
  let mut faro = Sidecar::new();
  let id = 1;
  let request = json!({ "id": id, "op": "head", "cwd": dir.path(), "args": [] });
  writeln!(faro.stdin, "{request}").unwrap();
  faro.stdin.flush().unwrap();
  let mut line = String::new();
  faro.stdout.read_line(&mut line).unwrap();
  let response: Value = serde_json::from_str(&line).unwrap();
  assert_eq!(response["ok"], json!(false));
  assert!(
    response["error"].as_str().unwrap().contains("not a git repository"),
    "{response}"
  );
}

#[test]
fn a_malformed_line_is_answered_and_the_stream_stays_alive() {
  let dir = repo();
  let mut faro = Sidecar::new();
  writeln!(faro.stdin, "not json").unwrap();
  faro.stdin.flush().unwrap();
  let mut line = String::new();
  faro.stdout.read_line(&mut line).unwrap();
  let response: Value = serde_json::from_str(&line).unwrap();
  assert_eq!(response["ok"], json!(false));
  assert!(response["error"].as_str().unwrap().contains("bad request"));

  // The next request still works.
  assert_eq!(
    faro.call("head", dir.path(), &[])["head"],
    json!(git(dir.path(), &["rev-parse", "HEAD"]).trim())
  );
}
