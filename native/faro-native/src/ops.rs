//! The read-only git questions Faro asks, answered in-process with `gix`.
//!
//! Every operation is a pure function of the repository on disk: no locks are taken (the index is
//! opened read-only), no hooks run, and a bad folder is an error instead of a process exit code.

use std::collections::BTreeMap;
use std::fs::File;
use std::path::{Path, PathBuf};

use gix::bstr::BString;
use gix::progress::Discard;
use gix::status::index_worktree::iter::Summary as WorktreeSummary;
use gix::status::Item as StatusItem;
use gix::status::UntrackedFiles;
use rayon::prelude::*;
use serde::Serialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::protocol::Request;

pub fn handle(req: &Request) -> Result<Value, String> {
  let cwd = Path::new(req.cwd.as_str());
  match req.op.as_str() {
    "ping" => Ok(json!({
      "version": env!("CARGO_PKG_VERSION"),
      "protocol": 1,
    })),
    "head" => op_head(cwd),
    "top" => op_top(cwd),
    "status" => op_status(cwd, &req.args),
    "ls_files" => op_ls_files(cwd),
    "hash_files" => op_hash_files(cwd, &req.args),
    "summary" => op_summary(cwd),
    other => Err(format!("unknown op: {other}")),
  }
}

fn open(cwd: &Path) -> Result<gix::Repository, String> {
  if cwd.as_os_str().is_empty() {
    return Err("cwd is required".into());
  }
  gix::discover(cwd).map_err(|error| format!("not a git repository: {error}"))
}

fn op_head(cwd: &Path) -> Result<Value, String> {
  let repo = open(cwd)?;
  Ok(json!({ "head": head_id(&repo) }))
}

fn op_top(cwd: &Path) -> Result<Value, String> {
  let repo = open(cwd)?;
  Ok(json!({ "top": workdir(&repo) }))
}

fn op_status(cwd: &Path, args: &[String]) -> Result<Value, String> {
  let repo = open(cwd)?;
  // `git status` refuses to run inside .git even though the repository is discoverable there.
  ensure_worktree_cwd(&repo, cwd)?;
  // Ahead/behind can walk history; only the Changes summary asks for it.
  let divergence = args.iter().any(|arg| arg == "--branch" || arg == "--divergence");
  let status = status_of(&repo, divergence)?;
  serde_json::to_value(status).map_err(|error| error.to_string())
}

fn op_summary(cwd: &Path) -> Result<Value, String> {
  let repo = open(cwd)?;
  ensure_worktree_cwd(&repo, cwd)?;
  let status = status_of(&repo, true)?;
  Ok(json!({
    "branch": status.head.branch,
    "upstream": status.head.upstream,
    "ahead": status.head.ahead,
    "behind": status.head.behind,
    "dirty": status.entries.len(),
    "head": head_id(&repo),
    "hasHead": status.has_head,
  }))
}

fn op_ls_files(cwd: &Path) -> Result<Value, String> {
  let repo = open(cwd)?;
  let index = repo.index_or_empty().map_err(|error| format!("cannot read the index: {error}"))?;
  // `git ls-files` answers relative to the folder it runs in: from a subfolder it lists only that
  // subtree, without the prefix. From the repository (or its .git) it lists every indexed path.
  let prefix = ls_prefix(&repo, cwd);
  let files: Vec<String> = index
    .entries()
    .iter()
    .filter_map(|entry| {
      let path = entry.path(&index);
      let shown = match &prefix {
        Some(prefix) if !prefix.is_empty() => {
          if !path.starts_with(prefix) {
            return None;
          }
          &path[prefix.len()..]
        }
        _ => path,
      };
      Some(String::from_utf8_lossy(shown).into_owned())
    })
    .collect();
  Ok(json!({ "files": files }))
}

/// The index-path prefix that `cwd` implies, `None` when the folder is outside the worktree (then
/// every indexed path is listed, as git does from .git or a bare repository).
fn ls_prefix(repo: &gix::Repository, cwd: &Path) -> Option<Vec<u8>> {
  let cwd = cwd.canonicalize().ok()?;
  if let Ok(git_dir) = repo.git_dir().canonicalize() {
    if cwd.starts_with(git_dir) {
      return Some(Vec::new());
    }
  }
  let workdir = repo.workdir()?.canonicalize().ok()?;
  if cwd == workdir {
    return Some(Vec::new());
  }
  let relative = cwd.strip_prefix(&workdir).ok()?;
  let mut prefix = relative.to_string_lossy().replace('\\', "/").into_bytes();
  if !prefix.is_empty() {
    prefix.push(b'/');
  }
  Some(prefix)
}

/// Git's own refusal: a `status` asked inside the git directory is an error, not a clean tree.
/// Without this a caller that reads "no changes" could act on an answer git never gives.
fn ensure_worktree_cwd(repo: &gix::Repository, cwd: &Path) -> Result<(), String> {
  let (Ok(cwd), Ok(git_dir)) = (cwd.canonicalize(), repo.git_dir().canonicalize()) else {
    return Ok(());
  };
  if cwd.starts_with(git_dir) {
    return Err("this operation must be run in a work tree".into());
  }
  Ok(())
}

fn op_hash_files(cwd: &Path, paths: &[String]) -> Result<Value, String> {
  let repo = open(cwd)?;
  let root = workdir(&repo).ok_or_else(|| "a bare repository has no files to hash".to_string())?;
  let root = Path::new(&root).canonicalize().map_err(|error| format!("cannot resolve {root}: {error}"))?;
  // Like git, a path is relative to the folder asked about, not to the repository root.
  let base = cwd.canonicalize().unwrap_or_else(|_| root.clone());
  let mut hashes = Map::new();
  for (path, hash) in paths
    .par_iter()
    .map(|path| (path, hash_one(&root, &base, path)))
    .collect::<Vec<_>>()
  {
    hashes.insert(path.clone(), hash.map(Value::String).unwrap_or(Value::Null));
  }
  Ok(json!({ "hashes": hashes }))
}

/// SHA-256 of one file. `None` when it is missing, unreadable, or escapes the worktree through
/// `..` or a link: the caller asked about a path, not about the machine.
fn hash_one(root: &Path, base: &Path, relative: &str) -> Option<String> {
  let asked = Path::new(relative);
  let full = if asked.is_absolute() {
    PathBuf::from(asked)
  } else {
    base.join(asked)
  };
  let real = full.canonicalize().ok()?;
  if !real.starts_with(root) {
    return None;
  }
  let file = File::open(&real).ok()?;
  let mut hasher = Sha256::new();
  let len = file.metadata().ok()?.len();
  if len > 0 {
    // `memmap2` maps read-only; the file is open for the duration of the map.
    let mapped = unsafe { memmap2::Mmap::map(&file).ok()? };
    hasher.update(&mapped[..]);
  }
  Some(format!("{:x}", hasher.finalize()))
}

fn head_id(repo: &gix::Repository) -> Option<String> {
  repo.head_id().ok().map(|id| id.to_string())
}

fn workdir(repo: &gix::Repository) -> Option<String> {
  repo.workdir().map(|path| path.to_string_lossy().into_owned())
}

// ── Status ─────────────────────────────────────────────────────────────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Status {
  head: Head,
  entries: Vec<Entry>,
  has_head: bool,
}

#[derive(Debug, Default, Serialize)]
struct Head {
  branch: Option<String>,
  upstream: Option<String>,
  ahead: usize,
  behind: usize,
}

#[derive(Debug, Clone)]
struct Dirty {
  path: Vec<u8>,
  x: char,
  y: char,
  orig: Option<Vec<u8>>,
}

impl Default for Dirty {
  fn default() -> Self {
    Self { path: Vec::new(), x: ' ', y: ' ', orig: None }
  }
}

#[derive(Debug, Serialize)]
struct Entry {
  path: String,
  code: String,
  index: String,
  worktree: String,
  untracked: bool,
  #[serde(rename = "origPath", skip_serializing_if = "Option::is_none")]
  orig_path: Option<String>,
}

fn status_of(repo: &gix::Repository, divergence: bool) -> Result<Status, String> {
  let platform = repo
    .status(Discard)
    .map_err(|error| format!("cannot read status: {error}"))?;
  // `-unormal`: an untracked folder is one line, never every file below it.
  let platform = platform.untracked_files(UntrackedFiles::Collapsed);
  let iter = platform
    .into_iter(std::iter::empty::<BString>())
    .map_err(|error| format!("cannot walk status: {error}"))?;

  let mut dirty: BTreeMap<Vec<u8>, Dirty> = BTreeMap::new();
  for item in iter {
    let item = item.map_err(|error| format!("cannot read status entry: {error}"))?;
    match item {
      StatusItem::IndexWorktree(item) => {
        let Some(summary) = item.summary() else { continue };
        let mut path = item.rela_path().to_vec();
        let (x, y) = match summary {
          WorktreeSummary::Added => {
            // A collapsed untracked folder keeps git's trailing slash.
            if is_dir(repo, &path) {
              path.push(b'/');
            }
            ('?', '?')
          }
          WorktreeSummary::Modified => (' ', 'M'),
          WorktreeSummary::Removed => (' ', 'D'),
          WorktreeSummary::TypeChange => (' ', 'T'),
          WorktreeSummary::Renamed => (' ', 'R'),
          WorktreeSummary::Copied => (' ', 'C'),
          WorktreeSummary::IntentToAdd => (' ', 'A'),
          WorktreeSummary::Conflict => ('U', 'U'),
        };
        let entry = dirty.entry(path.clone()).or_insert_with(|| Dirty { path, ..Dirty::default() });
        if x != ' ' {
          entry.x = x;
        }
        if y != ' ' {
          entry.y = y;
        }
      }
      StatusItem::TreeIndex(change) => {
        use gix::diff::index::ChangeRef;
        let (path, x, orig) = match change {
          ChangeRef::Addition { location, .. } => (location.to_vec(), 'A', None),
          ChangeRef::Deletion { location, .. } => (location.to_vec(), 'D', None),
          ChangeRef::Modification { location, .. } => (location.to_vec(), 'M', None),
          ChangeRef::Rewrite {
            source_location,
            location,
            copy,
            ..
          } => (location.to_vec(), if copy { 'C' } else { 'R' }, Some(source_location.to_vec())),
        };
        let entry = dirty.entry(path.clone()).or_insert_with(|| Dirty { path, ..Dirty::default() });
        if x != ' ' {
          entry.x = x;
        }
        entry.orig = orig;
      }
    }
  }

  let entries = dirty
    .into_values()
    .map(|entry| {
      let index = if entry.x == ' ' { " ".to_string() } else { entry.x.to_string() };
      let worktree = if entry.y == ' ' { " ".to_string() } else { entry.y.to_string() };
      let raw = format!("{}{}", entry.x, entry.y);
      let code = raw.trim();
      Entry {
        path: String::from_utf8_lossy(&entry.path).into_owned(),
        code: if code.is_empty() { "M".to_string() } else { code.to_string() },
        index,
        worktree,
        untracked: entry.x == '?',
        orig_path: entry.orig.map(|path| String::from_utf8_lossy(&path).into_owned()),
      }
    })
    .collect();

  Ok(Status {
    head: head_of(repo, divergence),
    entries,
    has_head: repo.head_id().is_ok(),
  })
}

/// Whether a status path is a real folder (a symlink to one is a file to git, and to us).
fn is_dir(repo: &gix::Repository, path: &[u8]) -> bool {
  let Some(workdir) = repo.workdir() else { return false };
  let relative = Path::new(std::str::from_utf8(path).unwrap_or(""));
  std::fs::symlink_metadata(workdir.join(relative))
    .map(|meta| meta.is_dir())
    .unwrap_or(false)
}

fn head_of(repo: &gix::Repository, divergence: bool) -> Head {
  let mut head = Head::default();
  let name = repo.head_name().ok().flatten();
  if let Some(name) = &name {
    let full = name.as_bstr().to_string();
    head.branch = full
      .strip_prefix("refs/heads/")
      .map(|branch| branch.to_string());
  }
  let id = repo.head_id().ok();
  if let (Some(name), Some(id)) = (name.as_ref(), id.as_ref()) {
    if let Some(Ok(tracking)) = repo.branch_remote_tracking_ref_name(name.as_ref(), gix::remote::Direction::Fetch) {
      let full = tracking.as_bstr().to_string();
      head.upstream = Some(
        full
          .strip_prefix("refs/remotes/")
          .or_else(|| full.strip_prefix("refs/heads/"))
          .unwrap_or(&full)
          .to_string(),
      );
      if let Ok(upstream) = repo.rev_parse_single(tracking.as_bstr()) {
        if divergence {
          if let Ok(counts) = repo.ahead_behind_counts(id.detach(), upstream.detach()) {
            head.ahead = counts.ahead;
            head.behind = counts.behind;
          }
        }
      }
    }
  }
  head
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn short_status_codes_trim_to_the_same_shape_faro_parses() {
    for (x, y, expected) in [
      (' ', 'M', "M"),
      ('M', ' ', "M"),
      ('A', ' ', "A"),
      ('?', '?', "??"),
      ('R', ' ', "R"),
    ] {
      let raw = format!("{x}{y}");
      assert_eq!(raw.trim(), expected);
    }
  }

  #[test]
  fn an_unknown_op_is_an_error() {
    let request = Request {
      id: json!(1),
      op: "nope".into(),
      cwd: ".".into(),
      args: vec![],
    };
    assert!(handle(&request).is_err());
  }
}
