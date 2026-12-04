//! `faro-native` keeps one process alive and answers NDJSON questions about git repositories.
//!
//! Faro spawns a `git` process (260–296 ms cold on Windows) for every read: `twice`, `fragile` and
//! the Changes tab each ask several. This sidecar opens the repository with `gix` instead, so the
//! first read pays for process start and every following one is a line of JSON. The TypeScript
//! side (`server/native.ts`) verifies the binary against a manifest, restarts it once, and falls
//! back to the `git` CLI whenever anything looks wrong.
//!
//! Beyond the status reads it answers history and fingerprint questions in-process too:
//! `rev_count` (rev-list --count), `diff_numstat` (diff --numstat HEAD), `log_touches` (how often
//! each path changed in the last N commits) and `merkle_root` (one hash for the whole worktree).
//! `ping` lists every op the binary knows, so a caller can tell an older sidecar apart.

pub mod ops;
pub mod protocol;
