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

/// One spelling for a folder, whoever reports it. On Windows the temp folder can come back as a
/// DOS 8.3 short name (`C:/Users/RUNNER~1/...`) from one side and the long name (`runneradmin`)
/// from the other, and `canonicalize` adds a `\\?\` verbatim prefix; macOS has `/var` vs
/// `/private/var`. Resolve through the filesystem, drop the verbatim prefix, then normalise the
/// slashes (and the case on Windows, whose filesystem is case-insensitive).
fn canon(path: &str) -> String {
  let resolved = fs::canonicalize(path)
    .map(|full| full.to_string_lossy().into_owned())
    .unwrap_or_else(|_| path.to_string());
  let plain = if let Some(rest) = resolved.strip_prefix(r"\\?\UNC\") {
    format!(r"\\{rest}")
  } else if let Some(rest) = resolved.strip_prefix(r"\\?\") {
    rest.to_string()
  } else {
    resolved
  };
  let out = slash(&plain);
  if cfg!(windows) {
    out.to_lowercase()
  } else {
    out
  }
}

#[test]
fn head_and_top_match_git() {
  let dir = repo();
  let mut faro = Sidecar::new();
  let head = faro.call("head", dir.path(), &[]);
  assert_eq!(head["head"], json!(git(dir.path(), &["rev-parse", "HEAD"]).trim()));
  let top = faro.call("top", dir.path(), &[]);
  let expected = canon(git(dir.path(), &["rev-parse", "--show-toplevel"]).trim());
  assert_eq!(canon(top["top"].as_str().expect("top")), expected);
  // Both name the folder this test created, however the OS spells it.
  assert_eq!(canon(&dir.path().to_string_lossy()), expected);

  // From a subfolder, both still answer about the repository root.
  let top = faro.call("top", &dir.path().join("src"), &[]);
  assert_eq!(canon(top["top"].as_str().expect("top")), expected);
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

// ── rev_count, diff_numstat, log_touches, merkle_root ─────────────────────────────────────────

/// Git with fixed author and committer dates, so history order never rests on a same-second tie.
fn git_at(cwd: &Path, args: &[&str], epoch: u64) -> String {
  let date = format!("{epoch} +0000");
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
    .env("GIT_AUTHOR_DATE", &date)
    .env("GIT_COMMITTER_DATE", &date)
    .output()
    .expect("run git");
  assert!(
    output.status.success(),
    "git {args:?} failed: {}",
    String::from_utf8_lossy(&output.stderr)
  );
  String::from_utf8(output.stdout).expect("git output is UTF-8 in these tests")
}

/// Writes `text` to `path`, stages everything and commits at `epoch`.
fn commit_at(cwd: &Path, path: &str, text: &str, message: &str, epoch: u64) {
  write(cwd, path, text);
  git(cwd, &["add", "-A"]);
  git_at(cwd, &["commit", "-qm", message], epoch);
}

/// A history with a merge in the middle and linear commits on top of it:
/// init → side branch commit + main commit → merge → two more main commits.
fn history() -> TempDir {
  let dir = TempDir::new("history");
  git(dir.path(), &["init", "-q", "-b", "main"]);
  write(dir.path(), "README.md", "# hello\n");
  write(dir.path(), "src/a.txt", "one\n");
  commit_at(dir.path(), "src/gone.txt", "bye\n", "init", 1_700_000_000);
  git(dir.path(), &["checkout", "-q", "-b", "side"]);
  commit_at(dir.path(), "side.txt", "side\n", "side", 1_700_000_100);
  git(dir.path(), &["checkout", "-q", "main"]);
  commit_at(dir.path(), "src/a.txt", "one\ntwo\n", "main two", 1_700_000_200);
  git_at(dir.path(), &["merge", "-q", "--no-ff", "-m", "merge side", "side"], 1_700_000_300);
  commit_at(dir.path(), "src/a.txt", "one\ntwo\nthree\n", "main three", 1_700_000_400);
  write(dir.path(), "src/b.txt", "b\n");
  git(dir.path(), &["rm", "-q", "src/gone.txt"]);
  commit_at(dir.path(), "src/a.txt", "one\ntwo\nthree\nfour\n", "main four", 1_700_000_500);
  dir
}

fn count_of(data: &Value) -> u64 {
  data["count"].as_u64().expect("count is a number")
}

#[test]
fn rev_count_matches_rev_list_with_and_without_a_limit() {
  let dir = history();
  let mut faro = Sidecar::new();
  let all: u64 = git(dir.path(), &["rev-list", "--count", "HEAD"]).trim().parse().unwrap();
  assert_eq!(all, 6, "init, side, main two, merge, main three, main four");
  assert_eq!(count_of(&faro.call("rev_count", dir.path(), &[])), all);

  // The exact read hooks/open.ts makes, and the other spellings of a limit.
  let two: u64 = git(dir.path(), &["rev-list", "--max-count=2", "--count", "HEAD"])
    .trim()
    .parse()
    .unwrap();
  assert_eq!(count_of(&faro.call("rev_count", dir.path(), &["--max-count=2"])), two);
  assert_eq!(count_of(&faro.call("rev_count", dir.path(), &["-n", "3"])), 3);
  assert_eq!(count_of(&faro.call("rev_count", dir.path(), &["1"])), 1);
  assert_eq!(count_of(&faro.call("rev_count", dir.path(), &["--max-count=0"])), 0);
  // A limit above the history is the whole history, merges included.
  assert_eq!(count_of(&faro.call("rev_count", dir.path(), &["--max-count=100"])), all);
  // From a subfolder it still counts the repository's HEAD.
  assert_eq!(count_of(&faro.call("rev_count", &dir.path().join("src"), &[])), all);
}

#[test]
fn rev_count_of_an_unborn_branch_is_zero() {
  let dir = TempDir::new("unborn-count");
  git(dir.path(), &["init", "-q", "-b", "main"]);
  write(dir.path(), "new.txt", "new\n");
  let mut faro = Sidecar::new();
  assert_eq!(faro.call("rev_count", dir.path(), &[]), json!({ "count": 0 }));
  assert_eq!(faro.call("rev_count", dir.path(), &["--max-count=2"]), json!({ "count": 0 }));
}

#[test]
fn rev_count_rejects_a_limit_that_is_not_a_number() {
  let dir = repo();
  let mut faro = Sidecar::new();
  let request = json!({ "id": 1, "op": "rev_count", "cwd": dir.path(), "args": ["--max-count=lots"] });
  writeln!(faro.stdin, "{request}").unwrap();
  faro.stdin.flush().unwrap();
  let mut line = String::new();
  faro.stdout.read_line(&mut line).unwrap();
  let response: Value = serde_json::from_str(&line).unwrap();
  assert_eq!(response["ok"], json!(false), "{response}");
}

type NumstatRows = (Vec<(String, u64, u64, bool)>, u64, u64);

/// `git diff --numstat --no-renames <args>` as sorted (path, added, deleted, binary) rows plus totals.
fn cli_numstat(cwd: &Path, args: &[&str]) -> NumstatRows {
  let mut full = vec!["diff", "--numstat", "--no-renames", "--no-ext-diff", "--no-textconv"];
  full.extend_from_slice(args);
  let raw = git(cwd, &full);
  let mut rows = Vec::new();
  let (mut added, mut deleted) = (0, 0);
  for line in raw.lines().filter(|line| !line.is_empty()) {
    let mut parts = line.splitn(3, '\t');
    let plus = parts.next().unwrap();
    let minus = parts.next().unwrap();
    let path = parts.next().unwrap().to_string();
    if plus == "-" {
      rows.push((path, 0, 0, true));
      continue;
    }
    let (plus, minus): (u64, u64) = (plus.parse().unwrap(), minus.parse().unwrap());
    added += plus;
    deleted += minus;
    rows.push((path, plus, minus, false));
  }
  rows.sort();
  (rows, added, deleted)
}

fn native_numstat(data: &Value) -> NumstatRows {
  let mut rows: Vec<(String, u64, u64, bool)> = data["files"]
    .as_array()
    .expect("files")
    .iter()
    .map(|file| {
      (
        file["path"].as_str().expect("path").to_string(),
        file["added"].as_u64().expect("added"),
        file["deleted"].as_u64().expect("deleted"),
        file["binary"].as_bool().unwrap_or(false),
      )
    })
    .collect();
  rows.sort();
  (
    rows,
    data["added"].as_u64().expect("added total"),
    data["deleted"].as_u64().expect("deleted total"),
  )
}

#[test]
fn diff_numstat_matches_git_for_the_worktree_and_the_index() {
  let dir = repo();
  write(dir.path(), "keep.txt", "same\n");
  write(dir.path(), "tail.txt", "x\ny");
  write(dir.path(), "bin.dat", "a\0b");
  git(dir.path(), &["add", "-A"]);
  git(dir.path(), &["commit", "-qm", "more"]);

  // Worktree-only edit: one line changed, one added.
  write(dir.path(), "src/a.txt", "one changed\nmore\n");
  // A file deleted from disk but still in the index.
  fs::remove_file(dir.path().join("README.md")).unwrap();
  // A staged new file, then edited again in the worktree.
  write(dir.path(), "src/staged.txt", "s1\ns2\n");
  git(dir.path(), &["add", "src/staged.txt"]);
  write(dir.path(), "src/staged.txt", "s1\ns2\ns3\n");
  // A staged deletion.
  git(dir.path(), &["rm", "-q", "src/gone.txt"]);
  // Rewritten with the same bytes: not a change.
  write(dir.path(), "keep.txt", "same\n");
  // Only the newline at the end changes: git counts that line.
  write(dir.path(), "tail.txt", "x\ny\n");
  // Binary content is listed without counts.
  write(dir.path(), "bin.dat", "a\0c");
  // Untracked and ignored files are never part of a diff against HEAD.
  write(dir.path(), "untracked.txt", "nope\n");
  write(dir.path(), ".gitignore", "ignored.txt\n");
  write(dir.path(), "ignored.txt", "nope\n");

  let mut faro = Sidecar::new();
  let worktree = native_numstat(&faro.call("diff_numstat", dir.path(), &[]));
  let expected = cli_numstat(dir.path(), &["HEAD"]);
  assert_eq!(worktree, expected);
  assert!(
    expected.0.iter().any(|row| row.0 == "tail.txt" && row.1 == 1 && row.2 == 1),
    "{expected:?}"
  );
  assert!(expected.0.iter().any(|row| row.0 == "bin.dat" && row.3), "{expected:?}");
  assert!(!expected.0.iter().any(|row| row.0 == "keep.txt"), "{expected:?}");

  let staged = native_numstat(&faro.call("diff_numstat", dir.path(), &["--cached"]));
  assert_eq!(staged, cli_numstat(dir.path(), &["--cached", "HEAD"]));
  assert_eq!(
    native_numstat(&faro.call("diff_numstat", dir.path(), &["--staged"])),
    staged
  );

  // Paths stay relative to the repository root from a subfolder, like `git diff --numstat`.
  let from_sub = native_numstat(&faro.call("diff_numstat", &dir.path().join("src"), &[]));
  assert_eq!(from_sub, expected);
}

#[test]
fn diff_numstat_of_a_clean_tree_is_empty() {
  let dir = repo();
  let mut faro = Sidecar::new();
  assert_eq!(
    faro.call("diff_numstat", dir.path(), &[]),
    json!({ "files": [], "added": 0, "deleted": 0 })
  );
  assert_eq!(
    faro.call("diff_numstat", dir.path(), &["--cached"]),
    json!({ "files": [], "added": 0, "deleted": 0 })
  );
}

#[test]
fn diff_numstat_of_an_unborn_branch_diffs_against_the_empty_tree() {
  // The SHA-1 empty tree: what an unborn HEAD stands for.
  const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
  let dir = TempDir::new("unborn-numstat");
  git(dir.path(), &["init", "-q", "-b", "main"]);
  write(dir.path(), "staged.txt", "a\nb\n");
  git(dir.path(), &["add", "staged.txt"]);
  write(dir.path(), "staged.txt", "a\nb\nc\n");
  write(dir.path(), "untracked.txt", "nope\n");

  let mut faro = Sidecar::new();
  let staged = native_numstat(&faro.call("diff_numstat", dir.path(), &["--cached"]));
  assert_eq!(staged, cli_numstat(dir.path(), &["--cached"]));
  assert_eq!(staged.1, 2);

  let worktree = native_numstat(&faro.call("diff_numstat", dir.path(), &[]));
  assert_eq!(worktree, cli_numstat(dir.path(), &[EMPTY_TREE]));
  assert_eq!(worktree.1, 3);
}

type Touches = (u64, std::collections::BTreeMap<String, u64>);

/// `git log --no-merges -n N --name-only --no-renames` folded into (commits, path → touches).
fn cli_touches(cwd: &Path, n: usize) -> Touches {
  let limit = format!("--max-count={n}");
  let commits = git(cwd, &["log", "--no-merges", limit.as_str(), "--format=%H"])
    .lines()
    .filter(|line| !line.is_empty())
    .count() as u64;
  let mut touches = std::collections::BTreeMap::new();
  for path in git(cwd, &["log", "--no-merges", limit.as_str(), "--name-only", "--no-renames", "--format="])
    .lines()
    .map(str::trim)
    .filter(|line| !line.is_empty())
  {
    *touches.entry(path.to_string()).or_insert(0u64) += 1;
  }
  (commits, touches)
}

fn native_touches(data: &Value) -> Touches {
  let touches = data["touches"]
    .as_object()
    .expect("touches")
    .iter()
    .map(|(path, count)| (path.clone(), count.as_u64().expect("count")))
    .collect();
  (data["commits"].as_u64().expect("commits"), touches)
}

#[test]
fn log_touches_matches_git_log_name_only() {
  let dir = history();
  let mut faro = Sidecar::new();

  // The default window covers this whole history: five non-merge commits.
  let all = native_touches(&faro.call("log_touches", dir.path(), &[]));
  assert_eq!(all, cli_touches(dir.path(), 500));
  assert_eq!(all.0, 5);
  assert_eq!(all.1.get("src/a.txt"), Some(&4), "{all:?}");
  assert_eq!(all.1.get("side.txt"), Some(&1), "{all:?}");
  assert_eq!(all.1.get("src/gone.txt"), Some(&2), "added at the root, deleted at the top: {all:?}");

  // A limit counts non-merge commits only, newest first.
  for n in [1usize, 2, 3, 4] {
    let limit = format!("--max-count={n}");
    let native = native_touches(&faro.call("log_touches", dir.path(), &[limit.as_str()]));
    assert_eq!(native, cli_touches(dir.path(), n), "n = {n}");
    assert_eq!(native.0, n as u64);
  }
  assert_eq!(
    native_touches(&faro.call("log_touches", dir.path(), &["-n", "2"])),
    cli_touches(dir.path(), 2)
  );
  assert_eq!(
    native_touches(&faro.call("log_touches", dir.path(), &["2"])),
    cli_touches(dir.path(), 2)
  );
}

#[test]
fn log_touches_of_an_unborn_branch_is_empty() {
  let dir = TempDir::new("unborn-log");
  git(dir.path(), &["init", "-q", "-b", "main"]);
  write(dir.path(), "new.txt", "new\n");
  let mut faro = Sidecar::new();
  assert_eq!(
    faro.call("log_touches", dir.path(), &[]),
    json!({ "commits": 0, "touches": {} })
  );
}

/// Files `git add -A` would pick up: tracked and still on disk, or untracked and not ignored.
fn cli_worktree_files(cwd: &Path) -> usize {
  git(cwd, &["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split('\0')
    .filter(|path| !path.is_empty())
    .collect::<std::collections::BTreeSet<_>>()
    .into_iter()
    .filter(|path| cwd.join(path).is_file())
    .count()
}

fn root_of(data: &Value) -> String {
  let root = data["root"].as_str().expect("root").to_string();
  assert_eq!(root.len(), 64, "a SHA-256 in hex: {root}");
  assert!(root.bytes().all(|byte| byte.is_ascii_hexdigit()), "{root}");
  root
}

#[test]
fn merkle_root_covers_tracked_and_untracked_files_and_moves_with_content() {
  let dir = repo();
  write(dir.path(), ".gitignore", "ignored.txt\nbuild/\n");
  write(dir.path(), "untracked.txt", "new\n");
  write(dir.path(), "newdir/one.txt", "1\n");
  write(dir.path(), "newdir/deep/two.txt", "2\n");
  write(dir.path(), "ignored.txt", "never hashed\n");
  write(dir.path(), "build/out.txt", "never hashed\n");

  let mut faro = Sidecar::new();
  let first = faro.call("merkle_root", dir.path(), &[]);
  let root = root_of(&first);
  assert_eq!(first["count"].as_u64().unwrap() as usize, cli_worktree_files(dir.path()));
  // README.md, src/a.txt, src/gone.txt, .gitignore, untracked.txt, newdir/one.txt, newdir/deep/two.txt.
  assert_eq!(first["count"], json!(7));

  // Stable across calls and across the folder the question is asked from.
  assert_eq!(root_of(&faro.call("merkle_root", dir.path(), &[])), root);
  assert_eq!(root_of(&faro.call("merkle_root", &dir.path().join("src"), &[])), root);

  // Ignored files do not move it.
  write(dir.path(), "ignored.txt", "changed, still ignored\n");
  write(dir.path(), "build/more.txt", "ignored too\n");
  assert_eq!(root_of(&faro.call("merkle_root", dir.path(), &[])), root);

  // A tracked edit moves it; restoring the bytes brings it back.
  write(dir.path(), "src/a.txt", "one changed\n");
  let edited = root_of(&faro.call("merkle_root", dir.path(), &[]));
  assert_ne!(edited, root);
  write(dir.path(), "src/a.txt", "one\n");
  assert_eq!(root_of(&faro.call("merkle_root", dir.path(), &[])), root);

  // An edit deep inside an untracked folder moves it too.
  write(dir.path(), "newdir/deep/two.txt", "2 changed\n");
  assert_ne!(root_of(&faro.call("merkle_root", dir.path(), &[])), root);
  write(dir.path(), "newdir/deep/two.txt", "2\n");

  // A new file adds a leaf; a deleted tracked file removes one.
  write(dir.path(), "added.txt", "+\n");
  let grown = faro.call("merkle_root", dir.path(), &[]);
  assert_eq!(grown["count"], json!(8));
  assert_ne!(root_of(&grown), root);
  fs::remove_file(dir.path().join("added.txt")).unwrap();
  fs::remove_file(dir.path().join("src/gone.txt")).unwrap();
  let shrunk = faro.call("merkle_root", dir.path(), &[]);
  assert_eq!(shrunk["count"], json!(6));
  assert_eq!(shrunk["count"].as_u64().unwrap() as usize, cli_worktree_files(dir.path()));
  assert_ne!(root_of(&shrunk), root);

  // Restored, it is the same tree again; the same bytes under another name are not.
  git(dir.path(), &["checkout", "--", "src/gone.txt"]);
  assert_eq!(root_of(&faro.call("merkle_root", dir.path(), &[])), root);
  fs::rename(dir.path().join("untracked.txt"), dir.path().join("renamed.txt")).unwrap();
  assert_ne!(root_of(&faro.call("merkle_root", dir.path(), &[])), root);
}

#[test]
fn merkle_root_of_an_unborn_repository_hashes_its_untracked_files() {
  let dir = TempDir::new("unborn-merkle");
  git(dir.path(), &["init", "-q", "-b", "main"]);
  let mut faro = Sidecar::new();
  let empty = faro.call("merkle_root", dir.path(), &[]);
  assert_eq!(empty["count"], json!(0));
  assert_eq!(
    empty["root"],
    json!("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
  );
  write(dir.path(), "new.txt", "new\n");
  let one = faro.call("merkle_root", dir.path(), &[]);
  assert_eq!(one["count"], json!(1));
  assert_ne!(one["root"], empty["root"]);
}

#[test]
fn merkle_root_and_numstat_refuse_the_git_directory_like_status() {
  let dir = repo();
  let mut faro = Sidecar::new();
  for op in ["merkle_root", "diff_numstat"] {
    let request = json!({ "id": 1, "op": op, "cwd": dir.path().join(".git"), "args": [] });
    writeln!(faro.stdin, "{request}").unwrap();
    faro.stdin.flush().unwrap();
    let mut line = String::new();
    faro.stdout.read_line(&mut line).unwrap();
    let response: Value = serde_json::from_str(&line).unwrap();
    assert_eq!(response["ok"], json!(false), "{op}: {response}");
    assert!(response["error"].as_str().unwrap().contains("work tree"), "{op}: {response}");
  }
}

#[test]
fn ping_lists_the_new_ops() {
  let dir = repo();
  let mut faro = Sidecar::new();
  let pong = faro.call("ping", dir.path(), &[]);
  assert!(pong["version"].is_string());
  let ops: Vec<&str> = pong["ops"]
    .as_array()
    .unwrap()
    .iter()
    .map(|op| op.as_str().unwrap())
    .collect();
  for op in ["head", "status", "rev_count", "diff_numstat", "log_touches", "merkle_root", "common_dir"] {
    assert!(ops.contains(&op), "{op} in {ops:?}");
  }
}

/// `git rev-parse --git-common-dir` made absolute against the folder it ran in (git prints `.git`
/// relative from the main checkout's root and an absolute path from a linked worktree).
fn cli_common_dir(cwd: &Path) -> String {
  let out = git(cwd, &["rev-parse", "--git-common-dir"]);
  let raw = Path::new(out.trim());
  let full = if raw.is_absolute() { raw.to_path_buf() } else { cwd.join(raw) };
  canon(&full.to_string_lossy())
}

#[test]
fn common_dir_is_shared_by_the_main_checkout_and_its_linked_worktrees() {
  let dir = repo();
  let wt = TempDir::new("linked");
  let linked = wt.path().join("wt");
  git(dir.path(), &["worktree", "add", "-q", "-b", "side", &linked.to_string_lossy()]);
  let mut faro = Sidecar::new();

  let main = faro.call("common_dir", dir.path(), &[]);
  let main_dir = main["common_dir"].as_str().expect("common_dir").to_string();
  assert!(!main_dir.contains('\\'), "forward slashes: {main_dir}");
  assert!(!main_dir.starts_with("//?/"), "no verbatim prefix: {main_dir}");
  assert_eq!(canon(&main_dir), cli_common_dir(dir.path()));

  let sub = faro.call("common_dir", &dir.path().join("src"), &[]);
  assert_eq!(sub["common_dir"].as_str().expect("common_dir"), main_dir, "a subfolder answers the same");

  let other = faro.call("common_dir", &linked, &[]);
  let other_dir = other["common_dir"].as_str().expect("common_dir").to_string();
  assert_eq!(canon(&other_dir), cli_common_dir(&linked));
  assert_eq!(other_dir, main_dir, "the linked worktree shares the main checkout's git folder");
  assert_eq!(cli_common_dir(&linked), cli_common_dir(dir.path()));
}
