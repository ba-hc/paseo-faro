/**
 * Breaking for clients (Faro 1.17 C). "Callers not updated" (1.15) finds the uses of a changed function inside the
 * repository. Clients outside it (a mobile app, partners, other services) can't be searched; what they depend on is
 * the published contract: an OpenAPI or Swagger spec, a GraphQL schema, protobuf files. Faro compares those files at the
 * branch's base and now and says which changes break a client built for the old one. No model, no network.
 *
 * This file is the way in: which files are contracts, the view of a whole branch, and the words the card, the agent
 * tool and "Tell the agent" use. The three readers are `breaking-openapi.ts`, `breaking-graphql.ts` and
 * `breaking-proto.ts`; the YAML subset they share is `breaking-yaml.ts`; the sentences are `breaking-words.ts`.
 */
import { noteWords, type FileResult, type Finding, type Format, type Note } from "./breaking-words";
import { redactSecrets } from "./redact";

export * from "./breaking-words";
export { parseJson, parseYaml, plainScalar, readDoc } from "./breaking-yaml";
export type { Doc, ReadResult } from "./breaking-yaml";
export { compareOpenApi } from "./breaking-openapi";
export { compareGraphql, parseGraphql } from "./breaking-graphql";
export { compareProto, parseProto, protoPackage } from "./breaking-proto";

/** Most contract files read for one branch, the largest one read, and the time all of it may take. */
export const MAX_FILES = 50;
export const MAX_BYTES = 2 * 1024 * 1024;
export const BUDGET_MS = 10_000;

// ── Which files are contracts ──────────────────────────────────────────────────────────────────

const SPEC_NAME = /^(?:openapi|swagger)[^/]*\.(?:json|ya?ml)$|\.openapi\.(?:json|ya?ml)$/i;
const SPEC_DIR = /(?:^|\/)(?:api|spec|docs\/api)\/(?:[^/]+\/)*[^/]+\.(?:json|ya?ml)$/i;

/** Whether a path is named like a spec (`openapi*`, `swagger*`, `*.openapi.*`), as against one that is only under `api/` or `spec/`. */
export const isSpecName = (path: string): boolean => SPEC_NAME.test(path.replace(/\\/g, "/").split("/").pop() ?? "");

/** How the first 2 KB of a file says it is a spec: `openapi:` or `swagger:` at the top. */
export function sniffOpenApi(head: string): boolean {
  const text = head.slice(0, 2048);
  return /^["']?(?:openapi|swagger)["']?\s*:/m.test(text) || /["'](?:openapi|swagger)["']\s*:/.test(text);
}

/**
 * What a path may be, from its name alone: a GraphQL or protobuf file, an OpenAPI file by its name (`openapi*`,
 * `swagger*`, `*.openapi.*`), or one that has to be looked at (any JSON or YAML file under `api/`, `spec/` or
 * `docs/api`). Both OpenAPI answers still need the file's first 2 KB (`sniffOpenApi`) before it counts.
 */
export function contractKind(path: string): { format: Format; sniff: boolean } | null {
  const p = path.replace(/\\/g, "/");
  if (/\.(?:graphql|gql)$/i.test(p)) return { format: "graphql", sniff: false };
  if (/\.proto$/i.test(p)) return { format: "proto", sniff: false };
  const name = p.slice(p.lastIndexOf("/") + 1);
  if (SPEC_NAME.test(name) || SPEC_DIR.test(p)) return { format: "openapi", sniff: true };
  return null;
}

// ── The view of a branch ───────────────────────────────────────────────────────────────────────

export type Skipped = { path: string; why: Note };

export type BreakingView = {
  /** The contract files this branch changed that were compared (or couldn't be): the ones with breaking changes first. */
  files: FileResult[];
  /** How many findings break a client, and how many don't. */
  breaking: number;
  safe: number;
  /** How many contract files the branch changed, the skipped ones included. */
  changed: number;
  skipped: Skipped[];
  base: string | null;
  at: string;
};

export const countBreaking = (f: Pick<FileResult, "findings">): number => f.findings.filter((x) => x.breaking).length;
export const countSafe = (f: Pick<FileResult, "findings"> & { more?: number }): number => f.findings.filter((x) => !x.breaking).length + (f.more ?? 0);

/** The view of a set of compared files: breaking ones first, then by name. */
export function assemble(results: readonly FileResult[], skipped: readonly Skipped[], base: string | null, at: string): BreakingView {
  const files = results.filter((r) => r.status !== "skipped");
  files.sort((a, b) => countBreaking(b) - countBreaking(a) || Number(b.status === "unreadable") - Number(a.status === "unreadable") || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return {
    files,
    breaking: files.reduce((n, f) => n + countBreaking(f), 0),
    safe: files.reduce((n, f) => n + countSafe(f), 0),
    changed: files.length + skipped.length,
    skipped: skipped.slice(0, 60),
    base,
    at,
  };
}

const masked = <T extends Record<string, string | number>>(d: T): T => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === "string" ? redactSecrets(v) : v])) as T;

/**
 * The same view with a key or token that a path, a type or a message carries masked: what the daemon says is never more
 * than what the files hold, and never a secret.
 */
export function redactView(view: BreakingView): BreakingView {
  const note = (n: Note): Note => ({ kind: n.kind, d: masked(n.d) });
  const found = (f: Finding): Finding => ({ ...f, file: redactSecrets(f.file), pointer: redactSecrets(f.pointer), d: masked(f.d), words: redactSecrets(f.words) });
  return {
    ...view,
    files: view.files.map((f) => ({ ...f, path: redactSecrets(f.path), was: f.was === null ? null : redactSecrets(f.was), why: f.why ? note(f.why) : null, notes: f.notes.map(note), findings: f.findings.map(found) })),
    skipped: view.skipped.map((s) => ({ path: redactSecrets(s.path), why: note(s.why) })),
  };
}

export const emptyView = (at: string): BreakingView => ({ files: [], breaking: 0, safe: 0, changed: 0, skipped: [], base: null, at });

// ── Words ──────────────────────────────────────────────────────────────────────────────────────

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** What happened, in a few words after the pointer: for a one-line summary. */
const TAIL: Readonly<Record<string, string>> = {
  "op-removed": "removed",
  "path-param-renamed": "path parameter renamed",
  "param-required-added": "required parameter added",
  "param-now-required": "now required",
  "param-type-changed": "type changed",
  "param-enum-removed": "value removed",
  "body-required-added": "required body added",
  "body-now-required": "body now required",
  "prop-required-added": "required property added",
  "prop-now-required": "now required",
  "prop-type-changed": "type changed",
  "prop-null-rejected": "null no longer accepted",
  "prop-null-returned": "can be null",
  "prop-enum-removed": "value removed",
  "prop-enum-added-response": "value added",
  "response-prop-removed": "removed",
  "response-body-removed": "body removed",
  "response-removed": "removed",
  "security-added": "now needs credentials",
  "security-added-all": "now needs credentials",
  "gql-type-removed": "removed",
  "gql-type-kind-changed": "kind changed",
  "gql-field-removed": "removed",
  "gql-input-field-removed": "removed",
  "gql-field-type-changed": "type changed",
  "gql-input-now-required": "now required",
  "gql-input-required-added": "required field added",
  "gql-arg-required-added": "required argument added",
  "gql-arg-now-required": "now required",
  "gql-arg-removed": "removed",
  "gql-arg-type-changed": "type changed",
  "gql-enum-value-removed": "removed",
  "gql-union-member-removed": "removed",
  "gql-interface-removed": "removed",
  "proto-field-removed": "removed, number not reserved",
  "proto-field-retyped": "type changed",
  "proto-field-retyped-compat": "type changed",
  "proto-number-reused": "number reused",
  "proto-field-renamed": "renamed",
  "proto-field-renumbered": "renumbered",
  "proto-field-cardinality": "repeated changed",
  "proto-field-oneof": "oneof changed",
  "proto-required-added": "required field added",
  "proto-enum-value-removed": "removed, number not reserved",
  "proto-enum-number-changed": "number changed",
  "proto-enum-value-renamed": "renamed",
  "proto-rpc-removed": "removed",
  "proto-rpc-request-changed": "request changed",
  "proto-rpc-response-changed": "response changed",
  "proto-rpc-stream-request": "streaming changed",
  "proto-rpc-stream-response": "streaming changed",
  "proto-message-removed-used": "removed, still referenced",
  "proto-package-changed": "package changed",
};

/** `GET /users/{id} removed`, `User.email removed`. */
export const briefOf = (f: Pick<Finding, "kind" | "pointer">): string => `${f.pointer} ${TAIL[f.kind] ?? "changed"}`;

/** Where a finding is written, for a reader that has the file's name already: `line 42`, `line 42 of the old file`. */
export const whereOf = (f: Pick<Finding, "line" | "lineIn">): string | null => (f.line ? `line ${f.line}${f.lineIn === "old" ? " of the old file" : ""}` : null);

const names = (files: readonly FileResult[]): string => files.map((f) => f.path).join(", ");

/**
 * The line for "Checked by Faro": "API contract: 2 breaking changes (GET /users/{id} removed; User.email removed)".
 * Null when this branch changed no contract file.
 */
export function summaryLine(view: BreakingView, max = 3): string | null {
  if (!view.changed || !view.files.length) return null;
  const hard = view.files.flatMap((f) => f.findings.filter((x) => x.breaking));
  if (hard.length) {
    const shown = hard.slice(0, max).map(briefOf);
    const rest = hard.length - shown.length;
    return `API contract: ${plural(hard.length, "breaking change")} (${shown.join("; ")}${rest > 0 ? `; and ${rest} more` : ""})`;
  }
  const bad = view.files.filter((f) => f.status === "unreadable");
  const good = view.files.filter((f) => f.status !== "unreadable");
  const parts: string[] = [];
  if (good.length) parts.push(`no breaking changes in ${names(good)}`);
  if (bad.length) parts.push(`couldn't compare ${names(bad)}`);
  return `API contract: ${parts.join("; ")}`;
}

/** The files `paths` name (relative to the project's root, either slash), or all of them when none is given. */
export function onlyPaths(view: BreakingView, paths: readonly string[] | undefined): BreakingView {
  const want = (paths ?? []).map((p) => p.trim().replace(/\\/g, "/").replace(/^\.\//, "")).filter(Boolean);
  if (!want.length) return view;
  const files = view.files.filter((f) => want.includes(f.path) || (f.was !== null && want.includes(f.was)));
  return { ...view, files, breaking: files.reduce((n, f) => n + countBreaking(f), 0), safe: files.reduce((n, f) => n + countSafe(f), 0), changed: files.length };
}

const KEEP_OLD =
  "Clients outside this repository (a mobile app, partners, other services) were built for the old contract and can't be found by searching the code. Keep the old shape working where you can: a new version of the endpoint or field, a deprecation period before a removal, a new field that is optional. If the break is intended, say who has to update, and by when.";

/** What the agent tool answers, as plain text. */
export function breakingText(view: BreakingView, max = 3600): string {
  if (!view.changed) return "No API contract file (OpenAPI or Swagger, GraphQL schema, protobuf) changed on this branch.";
  const lines: string[] = [];
  const hard = view.breaking;
  lines.push(hard ? `${plural(hard, "change")} in the API contract break clients built for the old one:` : "No change in the API contract breaks a client built for the old one.");
  for (const f of view.files) {
    const bad = f.findings.filter((x) => x.breaking);
    if (f.status === "unreadable" && f.why) {
      lines.push("", `${f.path}: ${noteWords(f.why)}`);
      continue;
    }
    if (!bad.length) continue;
    lines.push("", `${f.path}${f.was ? ` (was ${f.was})` : ""}:`);
    for (const x of bad.slice(0, 20)) {
      const at = whereOf(x);
      lines.push(`- ${x.words}${at ? ` (${at})` : ""}`);
    }
    if (bad.length > 20) lines.push(`- and ${bad.length - 20} more`);
  }
  const safe = view.files.flatMap((f) => f.findings.filter((x) => !x.breaking));
  const safeMore = view.files.reduce((n, f) => n + f.more, 0);
  if (safe.length + safeMore) {
    const shown = safe.slice(0, 6).map((x) => x.words.replace(/\.$/, "").replace(/:.*$/, ""));
    lines.push("", `Not breaking (${safe.length + safeMore}): ${shown.join("; ")}${safe.length + safeMore > shown.length ? "; and more" : ""}.`);
  }
  for (const f of view.files) {
    if (f.status === "compared" || f.status === "added" || f.status === "removed") for (const n of f.notes) lines.push(`${f.path}: ${noteWords(n)}`);
    if (f.status === "added" && f.why && !f.findings.length) lines.push(`${f.path}: ${noteWords(f.why)}`);
    if (f.status === "removed" && f.why) lines.push(`${f.path}: ${noteWords(f.why)}`);
  }
  for (const s of view.skipped) lines.push(`${s.path}: ${noteWords(s.why)}`);
  if (hard) lines.push("", KEEP_OLD);
  const text = lines.join("\n");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** What "Tell the agent" sends: the breaking changes, and what to do about them. Null when none breaks. */
export function tellText(view: BreakingView, max = 4000): string | null {
  if (!view.breaking) return null;
  const blocks = view.files
    .filter((f) => f.findings.some((x) => x.breaking))
    .map((f) => {
      const bad = f.findings.filter((x) => x.breaking);
      const shown = bad.slice(0, 15).map((x) => {
        const at = whereOf(x);
        return `  - ${x.words}${at ? ` (${at})` : ""}`;
      });
      return [`${f.path}:`, ...shown, ...(bad.length > 15 ? [`  - and ${bad.length - 15} more`] : [])].join("\n");
    });
  const text = ["This branch changes the API contract in ways that break clients built for the old one:", "", ...blocks, "", KEEP_OLD].join("\n");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A short identity of the breaking changes, so a list already sent isn't sent again. */
export const signatureOf = (view: BreakingView): string =>
  view.files
    .flatMap((f) => f.findings.filter((x) => x.breaking).map((x) => `${f.path}\u0000${x.kind}\u0000${x.pointer}`))
    .sort()
    .join("\n");
