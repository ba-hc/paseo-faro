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
      // Additive: older callers read only `version`; newer ones can skip an op the binary lacks.
      "ops": OPS,
    })),
    "head" => op_head(cwd),
    "top" => op_top(cwd),
    "status" => op_status(cwd, &req.args),
    "ls_files" => op_ls_files(cwd),
    "hash_files" => op_hash_files(cwd, &req.args),
    "summary" => op_summary(cwd),
    "rev_count" => op_rev_count(cwd, &req.args),
    "diff_numstat" => op_diff_numstat(cwd, &req.args),
    "log_touches" => op_log_touches(cwd, &req.args),
    "merkle_root" => op_merkle_root(cwd),
    "common_dir" => op_common_dir(cwd),
    other => Err(format!("unknown op: {other}")),
  }
}

/// Every op this binary answers, in the order they were added.
pub const OPS: &[&str] = &[
  "ping",
  "head",
  "top",
  "status",
  "ls_files",
  "hash_files",
  "summary",
  "rev_count",
  "diff_numstat",
  "log_touches",
  "merkle_root",
  "common_dir",
];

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

/// The repository's shared git folder (`git rev-parse --git-common-dir`, made absolute): the same
/// for the main checkout and every linked worktree, so N worktrees of one repository share one key.
fn op_common_dir(cwd: &Path) -> Result<Value, String> {
  let repo = open(cwd)?;
  let common = repo.common_dir();
  let full = common
    .canonicalize()
    .map_err(|error| format!("cannot resolve {}: {error}", common.display()))?;
  Ok(json!({ "common_dir": plain_slash(&full) }))
}

/// A canonical path as text without the Windows verbatim prefix, in forward slashes.
fn plain_slash(path: &Path) -> String {
  let text = path.to_string_lossy();
  let plain = if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
    format!(r"\\{rest}")
  } else if let Some(rest) = text.strip_prefix(r"\\?\") {
    rest.to_string()
  } else {
    text.into_owned()
  };
  let out = plain.replace('\\', "/");
  if out.len() > 1 {
    out.trim_end_matches('/').to_string()
  } else {
    out
  }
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

// ── History, diffs and fingerprints ────────────────────────────────────────────────────────────

/// `log_touches` walks this many commits when the caller does not say.
const LOG_DEFAULT: usize = 500;
/// …and never more than this, whatever the caller asks: the sidecar answers one line at a time.
const LOG_CAP: usize = 10_000;

/// The commit count limit in `args`: `--max-count=N`, `--max-count N`, `-n N`, `-nN` or a bare `N`.
/// `Ok(None)` when no limit was given; a limit that is not a number is an error, not "unlimited".
fn limit_arg(args: &[String]) -> Result<Option<usize>, String> {
  let parse = |raw: &str| -> Result<usize, String> {
    raw
      .trim()
      .parse::<usize>()
      .map_err(|_| format!("bad commit limit: {raw:?}"))
  };
  let mut iter = args.iter();
  while let Some(arg) = iter.next() {
    let arg = arg.as_str();
    if let Some(value) = arg.strip_prefix("--max-count=") {
      return parse(value).map(Some);
    }
    if arg == "--max-count" || arg == "-n" {
      let value = iter.next().ok_or_else(|| format!("{arg} needs a number"))?;
      return parse(value).map(Some);
    }
    if let Some(value) = arg.strip_prefix("-n") {
      if !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()) {
        return parse(value).map(Some);
      }
    }
    if !arg.is_empty() && arg.bytes().all(|byte| byte.is_ascii_digit()) {
      return parse(arg).map(Some);
    }
  }
  Ok(None)
}

/// The commit `HEAD` points at, `None` for an unborn branch. Any other failure is an error: a
/// broken repository must not read as an empty history.
fn head_commit_id(repo: &gix::Repository) -> Result<Option<gix::ObjectId>, String> {
  match repo.head_id() {
    Ok(id) => Ok(Some(id.detach())),
    Err(error) => {
      let unborn = repo.head().map(|head| head.is_unborn()).unwrap_or(false);
      if unborn {
        Ok(None)
      } else {
        Err(format!("cannot resolve HEAD: {error}"))
      }
    }
  }
}

/// `git rev-list --count [--max-count=N] HEAD`: every commit reachable from HEAD (merges included),
/// stopping at `N`. An unborn branch has none.
fn op_rev_count(cwd: &Path, args: &[String]) -> Result<Value, String> {
  let repo = open(cwd)?;
  let max = limit_arg(args)?;
  let Some(head) = head_commit_id(&repo)? else {
    return Ok(json!({ "count": 0 }));
  };
  if max == Some(0) {
    return Ok(json!({ "count": 0 }));
  }
  let walk = repo
    .rev_walk([head])
    .all()
    .map_err(|error| format!("cannot walk history: {error}"))?;
  let mut count = 0usize;
  for info in walk {
    info.map_err(|error| format!("cannot walk history: {error}"))?;
    count += 1;
    if max.is_some_and(|max| count >= max) {
      break;
    }
  }
  Ok(json!({ "count": count }))
}

/// `git log --no-merges -n N --name-only --no-renames`, folded into how often each path changed.
/// Commits are visited newest first like `git log`; merges are skipped and do not count towards
/// `N`; the root commit lists every file it added.
fn op_log_touches(cwd: &Path, args: &[String]) -> Result<Value, String> {
  let repo = open(cwd)?;
  let max = limit_arg(args)?.unwrap_or(LOG_DEFAULT).min(LOG_CAP);
  let mut touches: BTreeMap<String, usize> = BTreeMap::new();
  let Some(head) = head_commit_id(&repo)? else {
    return Ok(json!({ "commits": 0, "touches": touches }));
  };
  if max == 0 {
    return Ok(json!({ "commits": 0, "touches": touches }));
  }
  let walk = repo
    .rev_walk([head])
    .sorting(gix::revision::walk::Sorting::ByCommitTime(
      gix::revision::walk::CommitTimeOrder::NewestFirst,
    ))
    .all()
    .map_err(|error| format!("cannot walk history: {error}"))?;
  // No rename tracking is configured, so this cache never diffs a blob; the tree diff wants one.
  let mut cache = repo
    .diff_resource_cache_for_tree_diff()
    .map_err(|error| format!("cannot prepare diffs: {error}"))?;
  let mut commits = 0usize;
  for info in walk {
    let info = info.map_err(|error| format!("cannot walk history: {error}"))?;
    if info.parent_ids.len() > 1 {
      continue;
    }
    let commit = info
      .object()
      .map_err(|error| format!("cannot read commit {}: {error}", info.id))?;
    let tree = commit
      .tree()
      .map_err(|error| format!("cannot read the tree of {}: {error}", info.id))?;
    let parent_tree = match info.parent_ids.first() {
      Some(parent) => repo
        .find_commit(*parent)
        .and_then(|parent| parent.tree())
        .map_err(|error| format!("cannot read the tree of {parent}: {error}"))?,
      None => repo.empty_tree(),
    };
    let mut changes = parent_tree
      .changes()
      .map_err(|error| format!("cannot diff {}: {error}", info.id))?;
    changes.options(|options| {
      options.track_path().track_rewrites(None);
    });
    changes
      .for_each_to_obtain_tree_with_cache(&tree, &mut cache, |change| {
        // Folders arrive alongside their files; `--name-only` lists files (and submodules).
        if !change.entry_mode().is_tree() {
          let path = String::from_utf8_lossy(change.location()).into_owned();
          *touches.entry(path).or_insert(0) += 1;
        }
        Ok::<_, gix::Error>(std::ops::ControlFlow::Continue(()))
      })
      .map_err(|error| format!("cannot diff {}: {error}", info.id))?;
    cache.clear_resource_cache_keep_allocation();
    commits += 1;
    if commits >= max {
      break;
    }
  }
  Ok(json!({ "commits": commits, "touches": touches }))
}

#[derive(Debug, Serialize)]
struct Numstat {
  path: String,
  added: usize,
  deleted: usize,
  /// git prints `-\t-` for these; the counts are then 0.
  #[serde(skip_serializing_if = "std::ops::Not::not")]
  binary: bool,
}

/// `git diff --numstat --no-renames HEAD` (worktree against HEAD), or with `--cached` / `--staged`
/// the index against HEAD. Untracked files are not part of either, as in git. An unborn branch
/// diffs against the empty tree. Content is compared in its git form, so `core.autocrlf` and
/// filters apply as they do for the CLI.
fn op_diff_numstat(cwd: &Path, args: &[String]) -> Result<Value, String> {
  use gix::bstr::BStr;
  use gix::diff::blob::pipeline::{Mode, WorktreeRoots};
  use gix::diff::blob::platform::prepare_diff::Operation;
  use gix::diff::blob::ResourceKind;
  use gix::object::tree::EntryKind;

  let repo = open(cwd)?;
  let staged = args.iter().any(|arg| arg == "--cached" || arg == "--staged");
  if !staged {
    ensure_worktree_cwd(&repo, cwd)?;
  }
  let workdir = repo.workdir().map(Path::to_path_buf);
  if !staged && workdir.is_none() {
    return Err("this operation must be run in a work tree".into());
  }

  // Which paths can differ at all: whatever status sees between HEAD, the index and the
  // worktree. Everything else is equal to HEAD and costs nothing.
  let candidates = changed_paths(&repo, !staged)?;

  let head_tree = repo
    .head_tree_id_or_empty()
    .map_err(|error| format!("cannot resolve HEAD: {error}"))?
    .detach();
  let head_index = repo
    .index_from_tree(&head_tree)
    .map_err(|error| format!("cannot read the HEAD tree: {error}"))?;
  let index = repo.index_or_empty().map_err(|error| format!("cannot read the index: {error}"))?;

  // The object database side (HEAD, the index, a path dropped from the index) and the worktree
  // side read through separate caches: a worktree root makes every lookup read the disk.
  let mut objects_cache = repo
    .diff_resource_cache(Mode::ToGit, WorktreeRoots::default())
    .map_err(|error| format!("cannot prepare diffs: {error}"))?;
  let mut worktree_cache = match (&workdir, staged) {
    (Some(root), false) => Some(
      repo
        .diff_resource_cache(
          Mode::ToGit,
          WorktreeRoots {
            old_root: None,
            new_root: Some(root.clone()),
          },
        )
        .map_err(|error| format!("cannot prepare diffs: {error}"))?,
    ),
    _ => None,
  };

  let kind_of = |mode: gix::index::entry::Mode| -> Option<EntryKind> {
    let kind = mode.to_tree_entry_mode()?.kind();
    // Folders (sparse entries) and submodules have no lines to count.
    matches!(kind, EntryKind::Blob | EntryKind::BlobExecutable | EntryKind::Link).then_some(kind)
  };

  let mut files = Vec::new();
  let (mut added, mut deleted) = (0usize, 0usize);
  for path in candidates {
    let rela: &BStr = BStr::new(path.as_slice());
    let old = head_index.entry_by_path(rela).map(|entry| (entry.id, entry.mode));
    let new_index = index.entry_by_path(rela).map(|entry| (entry.id, entry.mode));
    let old_kind = match old {
      Some((_, mode)) => match kind_of(mode) {
        Some(kind) => Some(kind),
        None => continue,
      },
      None => None,
    };
    let new_kind = match new_index {
      Some((_, mode)) => match kind_of(mode) {
        Some(kind) => Some(kind),
        None => continue,
      },
      None => None,
    };
    let full = workdir.as_ref().map(|root| root.join(&*String::from_utf8_lossy(&path)));
    // In the worktree diff a path still in the index is read from disk (a missing file is a
    // deletion); a path gone from the index is deleted whatever lies on disk, as git says.
    let new_on_disk = !staged
      && new_kind.is_some()
      && full
        .as_ref()
        .is_some_and(|full| std::fs::symlink_metadata(full).is_ok());
    let old_present = old.is_some();
    let new_present = if staged { new_index.is_some() } else { new_on_disk };
    if !old_present && !new_present {
      continue;
    }
    if staged {
      if let (Some((old_id, _)), Some((new_id, _))) = (old, new_index) {
        if old_id == new_id && old_kind == new_kind {
          continue;
        }
      }
    }

    let (cache, new_id) = if new_on_disk {
      (worktree_cache.as_mut().expect("worktree diffs have a worktree cache"), None)
    } else if new_present {
      (&mut objects_cache, new_index.map(|(id, _)| id))
    } else {
      (&mut objects_cache, None)
    };
    let counts = (|| -> Result<Option<(usize, usize)>, String> {
      cache
        .set_resource(
          old.map(|(id, _)| id),
          old_kind.or(new_kind).unwrap_or(EntryKind::Blob),
          rela,
          ResourceKind::OldOrSource,
          &repo.objects,
        )
        .map_err(|error| format!("cannot read {rela} at HEAD: {error}"))?;
      cache
        .set_resource(
          new_id,
          new_kind.or(old_kind).unwrap_or(EntryKind::Blob),
          rela,
          ResourceKind::NewOrDestination,
          &repo.objects,
        )
        .map_err(|error| format!("cannot read {rela}: {error}"))?;
      // An external diff driver must not change what numstat counts.
      cache.options.skip_internal_diff_if_external_is_configured = false;
      let prepared = cache
        .prepare_diff()
        .map_err(|error| format!("cannot diff {rela}: {error}"))?;
      match prepared.operation {
        Operation::InternalDiff { algorithm, change } => {
          // Lines keep their terminators, as in git: a newline added or dropped at the end of
          // a file is a changed line. (gix's own `line_counts` strips them and would say 0.)
          let (before, after) = change.patch_data();
          let input = gix::diff::blob::InternedInput::new(
            gix::diff::blob::sources::byte_lines(before),
            gix::diff::blob::sources::byte_lines(after),
          );
          let diff = gix::diff::blob::Diff::compute(algorithm, &input);
          Ok(Some((diff.count_additions() as usize, diff.count_removals() as usize)))
        }
        _ => Ok(None),
      }
    })();
    cache.clear_resource_cache_keep_allocation();
    let entry = match counts? {
      Some((plus, minus)) => {
        // Status can flag a path whose content round-trips to HEAD (an index change undone in
        // the worktree, a touched file): git lists nothing there unless the mode changed.
        if plus == 0 && minus == 0 && old_present && new_present && old_kind == new_kind {
          continue;
        }
        Numstat {
          path: String::from_utf8_lossy(&path).into_owned(),
          added: plus,
          deleted: minus,
          binary: false,
        }
      }
      None => Numstat {
        path: String::from_utf8_lossy(&path).into_owned(),
        added: 0,
        deleted: 0,
        binary: true,
      },
    };
    added += entry.added;
    deleted += entry.deleted;
    files.push(entry);
  }
  Ok(json!({ "files": files, "added": added, "deleted": deleted }))
}

/// Paths that differ between HEAD and the index, plus (with `worktree`) tracked paths that differ
/// between the index and the worktree. Untracked files are never included. A rename contributes
/// both of its paths: the numstat is reported without rename detection.
fn changed_paths(repo: &gix::Repository, worktree: bool) -> Result<std::collections::BTreeSet<Vec<u8>>, String> {
  let mut out = std::collections::BTreeSet::new();
  let platform = repo
    .status(Discard)
    .map_err(|error| format!("cannot read status: {error}"))?
    .untracked_files(UntrackedFiles::None);
  let iter = platform
    .into_iter(std::iter::empty::<BString>())
    .map_err(|error| format!("cannot walk status: {error}"))?;
  for item in iter {
    let item = item.map_err(|error| format!("cannot read status entry: {error}"))?;
    match item {
      StatusItem::IndexWorktree(item) => {
        if !worktree {
          continue;
        }
        match item.summary() {
          None | Some(WorktreeSummary::Added) => {}
          Some(_) => {
            out.insert(item.rela_path().to_vec());
          }
        }
      }
      StatusItem::TreeIndex(change) => {
        use gix::diff::index::ChangeRef;
        match change {
          // Separate arms: the variants borrow from different sides, so their types differ.
          ChangeRef::Addition { location, .. } => {
            out.insert(location.to_vec());
          }
          ChangeRef::Deletion { location, .. } => {
            out.insert(location.to_vec());
          }
          ChangeRef::Modification { location, .. } => {
            out.insert(location.to_vec());
          }
          ChangeRef::Rewrite {
            source_location,
            location,
            ..
          } => {
            out.insert(source_location.to_vec());
            out.insert(location.to_vec());
          }
        }
      }
    }
  }
  Ok(out)
}

/// A SHA-256 Merkle root over every file a commit could pick up: tracked paths still on disk plus
/// untracked files that are not ignored. Equal roots mean equal paths and bytes, so a caller can
/// keep the last root and skip any work while it holds. Raw bytes are hashed (no CRLF
/// conversion): the root answers "did anything on disk change", not "is it staged".
fn op_merkle_root(cwd: &Path) -> Result<Value, String> {
  let repo = open(cwd)?;
  ensure_worktree_cwd(&repo, cwd)?;
  let root = repo
    .workdir()
    .ok_or_else(|| "a bare repository has no files to hash".to_string())?
    .canonicalize()
    .map_err(|error| format!("cannot resolve the worktree: {error}"))?;

  let mut paths: std::collections::BTreeSet<Vec<u8>> = std::collections::BTreeSet::new();
  {
    let index = repo.index_or_empty().map_err(|error| format!("cannot read the index: {error}"))?;
    for entry in index.entries() {
      if entry.mode.is_sparse() || entry.mode.is_submodule() {
        continue;
      }
      paths.insert(entry.path(&index).to_vec());
    }
  }
  let platform = repo
    .status(Discard)
    .map_err(|error| format!("cannot read status: {error}"))?
    // `-uall`: every untracked file by name, so a change inside a new folder moves the root.
    .untracked_files(UntrackedFiles::Files);
  let iter = platform
    .into_iter(std::iter::empty::<BString>())
    .map_err(|error| format!("cannot walk status: {error}"))?;
  for item in iter {
    let item = item.map_err(|error| format!("cannot read status entry: {error}"))?;
    if let StatusItem::IndexWorktree(item) = item {
      if matches!(item.summary(), Some(WorktreeSummary::Added)) {
        paths.insert(item.rela_path().to_vec());
      }
    }
  }

  let paths: Vec<Vec<u8>> = paths.into_iter().collect();
  let leaves: Vec<Vec<u8>> = paths
    .par_iter()
    .filter_map(|path| merkle_leaf(&root, path))
    .collect();
  let count = leaves.len();
  Ok(json!({ "root": hex(&merkle_fold(leaves)), "count": count }))
}

/// One leaf: `sha256("leaf\0" path "\0" sha256(bytes))`. `None` for a path that is gone, is not
/// a regular file, or resolves outside the worktree through `..` or a link.
fn merkle_leaf(root: &Path, path: &[u8]) -> Option<Vec<u8>> {
  let relative = std::str::from_utf8(path).ok()?;
  let real = root.join(relative).canonicalize().ok()?;
  if !real.starts_with(root) {
    return None;
  }
  let file = File::open(&real).ok()?;
  let meta = file.metadata().ok()?;
  if !meta.is_file() {
    return None;
  }
  let mut content = Sha256::new();
  if meta.len() > 0 {
    // Read-only map; the file stays open for the duration of the map.
    let mapped = unsafe { memmap2::Mmap::map(&file).ok()? };
    content.update(&mapped[..]);
  }
  let mut leaf = Sha256::new();
  leaf.update(b"leaf\0");
  leaf.update(path);
  leaf.update(b"\0");
  leaf.update(content.finalize());
  Some(leaf.finalize().to_vec())
}

/// Pairs neighbours with `sha256("node\0" left right)` until one hash is left; an odd one out
/// moves up unchanged. No leaves fold to `sha256("")`.
fn merkle_fold(mut level: Vec<Vec<u8>>) -> Vec<u8> {
  if level.is_empty() {
    return Sha256::digest(b"").to_vec();
  }
  while level.len() > 1 {
    level = level
      .par_chunks(2)
      .map(|pair| match pair {
        [left, right] => {
          let mut node = Sha256::new();
          node.update(b"node\0");
          node.update(left);
          node.update(right);
          node.finalize().to_vec()
        }
        [single] => single.clone(),
        _ => unreachable!("chunks of two"),
      })
      .collect();
  }
  level.pop().unwrap_or_default()
}

fn hex(bytes: &[u8]) -> String {
  use std::fmt::Write as _;
  let mut out = String::with_capacity(bytes.len() * 2);
  for byte in bytes {
    let _ = write!(out, "{byte:02x}");
  }
  out
}

#[cfg(test)]
mod tests {
  use super::*;

  fn strings(args: &[&str]) -> Vec<String> {
    args.iter().map(|arg| arg.to_string()).collect()
  }

  #[test]
  fn commit_limits_parse_like_git() {
    assert_eq!(limit_arg(&strings(&[])), Ok(None));
    assert_eq!(limit_arg(&strings(&["--max-count=2"])), Ok(Some(2)));
    assert_eq!(limit_arg(&strings(&["--max-count", "7"])), Ok(Some(7)));
    assert_eq!(limit_arg(&strings(&["-n", "3"])), Ok(Some(3)));
    assert_eq!(limit_arg(&strings(&["-n12"])), Ok(Some(12)));
    assert_eq!(limit_arg(&strings(&["40"])), Ok(Some(40)));
    assert_eq!(limit_arg(&strings(&["--no-merges", "--max-count=5"])), Ok(Some(5)));
    assert!(limit_arg(&strings(&["--max-count=two"])).is_err());
    assert!(limit_arg(&strings(&["-n"])).is_err());
  }

  #[test]
  fn merkle_folding_is_ordered_and_stable() {
    assert_eq!(
      hex(&merkle_fold(Vec::new())),
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    let a = Sha256::digest(b"a").to_vec();
    let b = Sha256::digest(b"b").to_vec();
    let c = Sha256::digest(b"c").to_vec();
    assert_eq!(merkle_fold(vec![a.clone()]), a);
    let ab = merkle_fold(vec![a.clone(), b.clone()]);
    assert_ne!(ab, merkle_fold(vec![b.clone(), a.clone()]));
    // Three leaves: (a·b) pairs, c moves up, then they pair.
    let mut node = Sha256::new();
    node.update(b"node\0");
    node.update(&ab);
    node.update(&c);
    assert_eq!(merkle_fold(vec![a, b, c]), node.finalize().to_vec());
  }

  #[test]
  fn ping_lists_every_op_it_handles() {
    for op in OPS {
      let request = Request {
        id: json!(1),
        op: op.to_string(),
        cwd: String::new(),
        args: vec![],
      };
      // An empty cwd is an error for every repository op, but never an unknown op.
      if let Err(error) = handle(&request) {
        assert!(!error.starts_with("unknown op"), "{op}: {error}");
      }
    }
  }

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
