//! `faro-native` keeps one process alive and answers NDJSON questions about git repositories.
//!
//! Faro spawns a `git` process (260–296 ms cold on Windows) for every read: `twice`, `fragile` and
//! the Changes tab each ask several. This sidecar opens the repository with `gix` instead, so the
//! first read pays for process start and every following one is a line of JSON. The TypeScript
//! side (`server/native.ts`) verifies the binary against a manifest, restarts it once, and falls
//! back to the `git` CLI whenever anything looks wrong.

pub mod ops;
pub mod protocol;
