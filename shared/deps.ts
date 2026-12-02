/**
 * New dependencies, read from the manifests a branch changed with no network: which packages the
 * branch adds (package.json, requirements*.txt, pyproject.toml, Cargo.toml, go.mod), and what is
 * odd about each one. Pure parsing here; the daemon reads both versions with git and the lockfile
 * and node_modules from disk (server/safety.ts).
 */
import { lookalikeOf, type Eco } from "./popular";

export type { Eco };

export type DepSource = "git" | "tarball" | "path";

export type ManifestDep = {
  eco: Eco;
  name: string;
  /** The version range or source as written. */
  spec: string;
  /** Which table it came from: dependencies, devDependencies, dev-dependencies, group names... */
  section: string;
  /** An npm alias (`npm:other@1`): the package that is really installed. */
  real?: string;
};

// ── Which files are manifests ──────────────────────────────────────────────────────────────────

export function manifestEco(path: string): Eco | null {
  const p = path.replace(/\\/g, "/");
  const base = p.slice(p.lastIndexOf("/") + 1);
  if (/(?:^|\/)node_modules\//.test(p)) return null;
  if (base === "package.json") return "npm";
  if (/^requirements[\w.-]*\.txt$/i.test(base) || /(?:^|\/)requirements\/[^/]+\.txt$/i.test(p)) return "pypi";
  if (base === "pyproject.toml") return "pypi";
  if (base === "Cargo.toml") return "crates";
  if (base === "go.mod") return "go";
  return null;
}

// ── Where a dependency comes from ──────────────────────────────────────────────────────────────

/** A source that isn't the registry's own copy of a version: a git URL, a tarball URL, a local path. */
export function sourceOf(eco: Eco, spec: string): DepSource | null {
  const s = spec.trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  if (eco === "crates") {
    if (/\bgit\s*=/.test(s)) return "git";
    if (/\bpath\s*=/.test(s)) return "path";
    return null;
  }
  if (eco === "go") return null;
  if (eco === "npm") {
    if (lower.startsWith("workspace:") || lower.startsWith("npm:")) return null;
    if (/^(?:git\+|git:\/\/|git@|github:|gitlab:|bitbucket:|gist:|ssh:\/\/)/.test(lower)) return "git";
    if (/^[\w.-]+\/[\w.-]+(?:#.*)?$/.test(s) && !s.startsWith("@") && !/^\d/.test(s)) return "git";
    if (/^https?:\/\//.test(lower)) return /\.git(?:#.*)?$/.test(lower) ? "git" : "tarball";
    if (/^(?:file:|link:|portal:)/.test(lower) || /^(?:\.{1,2}\/|\/|~\/)/.test(s)) return "path";
    return null;
  }
  // PyPI: `name @ url`, a git+ line, an editable local path.
  const url = lower.startsWith("@") ? lower.slice(1).trim() : lower;
  if (/^(?:git\+|git:\/\/|ssh:\/\/)/.test(url)) return "git";
  if (/^https?:\/\//.test(url)) return /\.git(?:#.*)?$/.test(url) ? "git" : "tarball";
  if (/^(?:file:|\.{1,2}[\\/]|\/)/.test(url)) return "path";
  return null;
}

// ── package.json ───────────────────────────────────────────────────────────────────────────────

const NPM_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;

export function parsePackageJson(text: string): ManifestDep[] {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return [];
  }
  if (!data || typeof data !== "object") return [];
  const out: ManifestDep[] = [];
  for (const section of NPM_SECTIONS) {
    const table = (data as Record<string, unknown>)[section];
    if (!table || typeof table !== "object" || Array.isArray(table)) continue;
    for (const [name, spec] of Object.entries(table as Record<string, unknown>)) {
      if (typeof spec !== "string") continue;
      const alias = /^npm:((?:@[^/@]+\/)?[^@]+)(?:@.*)?$/.exec(spec.trim());
      out.push({ eco: "npm", name, spec, section, ...(alias ? { real: alias[1] } : {}) });
    }
  }
  return out;
}

// ── requirements*.txt and PEP 508 strings ──────────────────────────────────────────────────────

const PEP_NAME = /^([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)\s*(?:\[[^\]]*\])?\s*(.*)$/;

/** One requirement as pip reads it: a name and a specifier, `name @ url`, a git URL or an editable path. Null for options and blanks. */
export function parseRequirement(raw: string, section: string): ManifestDep | null {
  let line = raw.trim();
  if (!line || line.startsWith("#")) return null;
  line = line.replace(/\s+#.*$/, "").trim();
  let editable = false;
  const edit = /^(?:-e|--editable)\s+(.*)$/.exec(line);
  if (edit) {
    editable = true;
    line = edit[1]!.trim();
  } else if (line.startsWith("-")) return null;
  // A direct URL or path with no name in front: the name is in `#egg=` or the last path segment.
  if (/^(?:git\+|git:\/\/|ssh:\/\/|https?:\/\/|file:|\.{1,2}[\\/]|\/)/i.test(line)) {
    const egg = /[#&]egg=([A-Za-z0-9._-]+)/.exec(line)?.[1];
    const last = line.replace(/[#?].*$/, "").replace(/\.git$/, "").split(/[\\/]/).filter(Boolean).pop() ?? "";
    const name = egg ?? last.replace(/\.(?:whl|zip|tar\.gz|tgz)$/i, "").replace(/-\d.*$/, "");
    return name ? { eco: "pypi", name, spec: line, section } : null;
  }
  const m = PEP_NAME.exec(line.replace(/\s*;.*$/, ""));
  if (!m) return null;
  const spec = m[2]!.trim();
  return { eco: "pypi", name: m[1]!, spec: editable && !spec ? line : spec, section };
}

export function parseRequirements(text: string): ManifestDep[] {
  const out: ManifestDep[] = [];
  const joined = text.replace(/\\\r?\n/g, " ").split(/\r?\n/);
  for (const line of joined) {
    const dep = parseRequirement(line, "requirements");
    if (dep) out.push(dep);
  }
  return out;
}

// ── A small TOML reader: just the tables and keys the manifests use ────────────────────────────

type TomlEntry = { table: string; key: string; value: string };

function stripComment(line: string): string {
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "#") return line.slice(0, i);
  }
  return line;
}

/** How far `[`/`{` are still open at the end of this text, ignoring what is inside quotes. */
function depthOf(text: string): number {
  let depth = 0;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") depth--;
  }
  return depth;
}

const unquote = (s: string): string => s.trim().replace(/^["']|["']$/g, "");

export function tomlEntries(text: string): TomlEntry[] {
  const out: TomlEntry[] = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  let table = "";
  for (let i = 0; i < lines.length; i++) {
    const line = stripComment(lines[i]!).trim();
    if (!line) continue;
    if (line.startsWith("[")) {
      const head = /^\[\[?\s*(.+?)\s*\]\]?$/.exec(line);
      table = head ? head[1]!.split(/\s*\.\s*(?=(?:[^"']|"[^"]*"|'[^']*')*$)/).map(unquote).join(".") : "";
      continue;
    }
    const kv = /^((?:"[^"]*"|'[^']*'|[A-Za-z0-9_-]+)(?:\s*\.\s*(?:"[^"]*"|'[^']*'|[A-Za-z0-9_-]+))*)\s*=\s*(.*)$/.exec(line);
    if (!kv) continue;
    let value = kv[2]!;
    // Arrays and inline tables can run over several lines.
    while (depthOf(value) > 0 && i + 1 < lines.length) value += ` ${stripComment(lines[++i]!).trim()}`;
    out.push({ table, key: kv[1]!.split(/\s*\.\s*/).map(unquote).join("."), value: value.trim() });
  }
  return out;
}

const tomlStrings = (value: string): string[] => [...value.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2] ?? "");

// ── pyproject.toml ─────────────────────────────────────────────────────────────────────────────

const specOf = (value: string): string => (value.startsWith("{") || value.startsWith("[") ? value : unquote(value)).slice(0, 300);

/** Where a pyproject.toml table keeps dependencies, and whether they are a list of requirement strings or a table of name = spec. */
function pyTable(table: string, key: string): { section: string; list: boolean } | null {
  if (table === "project" && key === "dependencies") return { section: "dependencies", list: true };
  if (table === "project.optional-dependencies" || table === "dependency-groups") return { section: key, list: true };
  if (table === "build-system" && key === "requires") return { section: "build-system", list: true };
  if (table === "tool.uv" && key === "dev-dependencies") return { section: "dev-dependencies", list: true };
  if (/^tool\.poetry\.(?:dependencies|dev-dependencies)$/.test(table)) return { section: table.slice("tool.poetry.".length), list: false };
  const group = /^tool\.poetry\.group\.([^.]+)\.dependencies$/.exec(table);
  return group ? { section: group[1]!, list: false } : null;
}

export function parsePyproject(text: string): ManifestDep[] {
  const out: ManifestDep[] = [];
  const subs = new Map<string, ManifestDep>();
  for (const { table, key, value } of tomlEntries(text)) {
    const where = pyTable(table, key);
    if (where?.list) {
      // Inline tables in a list (`{include-group = "dev"}`) name groups, not packages.
      for (const s of tomlStrings(value.replace(/\{[^}]*\}/g, ""))) {
        const dep = parseRequirement(s, where.section);
        if (dep) out.push(dep);
      }
    } else if (where) {
      out.push({ eco: "pypi", name: key.split(".")[0]!, spec: specOf(value), section: where.section });
    } else {
      // `[tool.poetry.dependencies.name]` with its keys beneath.
      const sub = /^tool\.poetry\.(?:group\.([^.]+)\.)?(?:dev-)?dependencies\.([^.]+)$/.exec(table);
      if (!sub) continue;
      const dep = subs.get(table) ?? { eco: "pypi" as const, name: sub[2]!, spec: "", section: sub[1] ?? "dependencies" };
      dep.spec = (dep.spec ? `${dep.spec}, ` : "") + `${key} = ${value}`;
      subs.set(table, dep);
    }
  }
  return [...out, ...subs.values()].filter((d) => d.name.toLowerCase() !== "python");
}

// ── Cargo.toml ─────────────────────────────────────────────────────────────────────────────────

const CARGO_TABLE = /^(?:workspace\.|target\.[^]*?\.)?((?:dev-|build-)?dependencies)$/;

export function parseCargo(text: string): ManifestDep[] {
  const out: ManifestDep[] = [];
  const subs = new Map<string, ManifestDep>();
  for (const { table, key, value } of tomlEntries(text)) {
    const direct = CARGO_TABLE.exec(table);
    if (direct) {
      const name = key.split(".")[0]!;
      const rename = /\bpackage\s*=\s*"([^"]+)"/.exec(value)?.[1];
      out.push({ eco: "crates", name: rename ?? name, spec: specOf(value), section: direct[1]! });
      continue;
    }
    const sub = /^(?:workspace\.|target\.[^]*?\.)?((?:dev-|build-)?dependencies)\.([^.]+)$/.exec(table);
    if (sub) {
      const dep = subs.get(table) ?? { eco: "crates" as const, name: sub[2]!, spec: "", section: sub[1]! };
      dep.spec = dep.spec ? `${dep.spec}, ${key} = ${value}` : `${key} = ${value}`;
      if (key === "package") dep.name = unquote(value);
      subs.set(table, dep);
    }
  }
  return [...out, ...subs.values()];
}

// ── go.mod ─────────────────────────────────────────────────────────────────────────────────────

export function parseGoMod(text: string): ManifestDep[] {
  const out: ManifestDep[] = [];
  let inBlock = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (inBlock) {
      if (line.startsWith(")")) {
        inBlock = false;
        continue;
      }
      const m = /^(\S+)\s+(v\S+)(.*)$/.exec(line);
      if (m && !/\/\/\s*indirect/.test(m[3]!)) out.push({ eco: "go", name: m[1]!, spec: m[2]!, section: "require" });
      continue;
    }
    if (/^require\s*\(\s*$/.test(line)) inBlock = true;
    else {
      const m = /^require\s+(\S+)\s+(v\S+)(.*)$/.exec(line);
      if (m && !/\/\/\s*indirect/.test(m[3]!)) out.push({ eco: "go", name: m[1]!, spec: m[2]!, section: "require" });
    }
  }
  return out;
}

export function parseManifest(path: string, text: string): ManifestDep[] {
  const eco = manifestEco(path);
  const p = path.replace(/\\/g, "/");
  const base = p.slice(p.lastIndexOf("/") + 1);
  if (eco === "npm") return parsePackageJson(text);
  if (eco === "go") return parseGoMod(text);
  if (eco === "crates") return parseCargo(text);
  if (eco === "pypi") return base === "pyproject.toml" ? parsePyproject(text) : parseRequirements(text);
  return [];
}

// ── What a branch adds ─────────────────────────────────────────────────────────────────────────

export type DepAdd = ManifestDep & {
  /** `new`: not in the manifest at the base. `source`: it was there, and now comes from a git URL, a tarball or a path. */
  how: "new" | "source";
};

const keyOf = (d: ManifestDep): string => `${d.eco}:${d.name.toLowerCase()}`;

export function newDeps(before: readonly ManifestDep[], after: readonly ManifestDep[]): DepAdd[] {
  const was = new Map<string, ManifestDep>();
  for (const d of before) was.set(keyOf(d), d);
  const out: DepAdd[] = [];
  const seen = new Set<string>();
  for (const d of after) {
    const k = keyOf(d);
    if (seen.has(k)) continue;
    seen.add(k);
    const old = was.get(k);
    if (!old) out.push({ ...d, how: "new" });
    else if (sourceOf(d.eco, d.spec) && !sourceOf(old.eco, old.spec)) out.push({ ...d, how: "source" });
  }
  return out;
}

/** The name a lookalike check should use: an npm alias installs another package under this name. */
export const realName = (d: Pick<ManifestDep, "name" | "real">): string => d.real ?? d.name;

// ── Lockfiles and install scripts ──────────────────────────────────────────────────────────────

export type LockKind = "package-lock" | "yarn" | "pnpm" | "bun";

export const LOCKFILES: ReadonlyArray<{ file: string; kind: LockKind }> = [
  { file: "package-lock.json", kind: "package-lock" },
  { file: "npm-shrinkwrap.json", kind: "package-lock" },
  { file: "pnpm-lock.yaml", kind: "pnpm" },
  { file: "yarn.lock", kind: "yarn" },
  { file: "bun.lock", kind: "bun" },
];

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

/** True when the lockfile mentions the package: it was installed at some point, so it exists. */
export function lockMentions(kind: LockKind, text: string, name: string): boolean {
  const n = esc(name);
  if (kind === "package-lock") {
    try {
      const data = JSON.parse(text) as { packages?: Record<string, unknown>; dependencies?: Record<string, unknown> };
      if (data.packages && Object.keys(data.packages).some((k) => k === `node_modules/${name}` || k.endsWith(`/node_modules/${name}`))) return true;
      if (data.dependencies && name in data.dependencies) return true;
      return false;
    } catch {
      return new RegExp(`"(?:[^"]*node_modules/)?${n}"`).test(text);
    }
  }
  if (kind === "yarn") return new RegExp(`(?:^|\\n)"?${n}@`).test(text);
  if (kind === "pnpm") return new RegExp(`(?:^|\\n)\\s*['"]?/?${n}(?:@|['"]?:)`).test(text);
  return new RegExp(`"${n}(?:@[^"]*)?"`).test(text);
}

/** True when an installed package.json runs something at install time. */
export function hasInstallScript(packageJson: string): boolean {
  try {
    const scripts = (JSON.parse(packageJson) as { scripts?: Record<string, unknown> }).scripts;
    return !!scripts && ["preinstall", "install", "postinstall"].some((k) => typeof scripts[k] === "string" && (scripts[k] as string).trim() !== "");
  } catch {
    return false;
  }
}

// ── The npm name grammar, and what comes back from the registry ────────────────────────────────

/**
 * A name `npm view` can be given safely: letters, digits, `.`, `_`, `-` and `~`, with an optional
 * `@scope/` in front. The first character is a letter or digit, so a name can never be read as an
 * option, and nothing in it means anything to a shell.
 */
export function validNpmName(name: string): boolean {
  if (name.length < 1 || name.length > 214) return false;
  return /^(?:@[A-Za-z0-9][A-Za-z0-9._~-]*\/)?[A-Za-z0-9][A-Za-z0-9._~-]*$/.test(name);
}

export type RegistryAnswer = { exists: boolean | null; created: string | null; ageDays: number | null; fresh: boolean; repository: string | null; error: string | null };

export const FRESH_DAYS = 30;

/** Reads what `npm view <name> name time.created repository.url --json` printed (it prints JSON errors too). */
export function parseNpmView(output: string, now = Date.now()): RegistryAnswer {
  const none: RegistryAnswer = { exists: null, created: null, ageDays: null, fresh: false, repository: null, error: null };
  const text = output.trim();
  const from = text.indexOf("{");
  const to = text.lastIndexOf("}");
  let data: Record<string, unknown> | null = null;
  if (from >= 0 && to > from) {
    try {
      const parsed = JSON.parse(text.slice(from, to + 1)) as unknown;
      data = Array.isArray(parsed) ? ((parsed[0] as Record<string, unknown>) ?? null) : (parsed as Record<string, unknown>);
    } catch {
      data = null;
    }
  }
  const errCode = (data?.error as { code?: unknown } | undefined)?.code;
  if (errCode === "E404" || /\bE404\b|404 Not Found|is not in this registry/i.test(text)) return { ...none, exists: false };
  if (!data || data.error) {
    if (/ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EAI_AGAIN|network/i.test(text)) return { ...none, error: "Couldn't reach the registry." };
    if (/not recognized|command not found|ENOENT/i.test(text)) return { ...none, error: "npm isn't installed on this host." };
    return { ...none, error: "The registry didn't answer." };
  }
  const time = data["time.created"] ?? (data.time as { created?: unknown } | undefined)?.created;
  const created = typeof time === "string" && !Number.isNaN(Date.parse(time)) ? time : null;
  const repoRaw = data["repository.url"] ?? (data.repository as { url?: unknown } | string | undefined);
  const repoValue = typeof repoRaw === "string" ? repoRaw : typeof (repoRaw as { url?: unknown } | undefined)?.url === "string" ? ((repoRaw as { url: string }).url) : null;
  const repository = repoValue ? repoValue.replace(/^git\+/, "").replace(/\.git$/, "").slice(0, 200) : null;
  const ageDays = created ? Math.max(0, Math.floor((now - Date.parse(created)) / 86_400_000)) : null;
  return { exists: true, created, ageDays, fresh: ageDays !== null && ageDays < FRESH_DAYS, repository, error: null };
}

// ── The finding the panel shows ────────────────────────────────────────────────────────────────

export type DepFinding = {
  eco: Eco;
  name: string;
  /** An npm alias: the package that is really installed. */
  real?: string;
  spec: string;
  section: string;
  /** The manifest it was added to. */
  manifest: string;
  how: "new" | "source";
  /** The popular package it looks like. Holds the merge. */
  lookalike: string | null;
  /** The lockfile doesn't mention it: it was never installed, and may not exist. */
  notInLock: boolean;
  /** It runs a script when installed. */
  installScript: boolean;
  unpinned: DepSource | null;
  key: string;
};

export const depKey = (eco: Eco, name: string): string => `dep:${eco}:${name.toLowerCase()}`;

/** The checks that need no disk or network: the lookalike and the source. */
export function describeDep(dep: DepAdd, manifest: string): Omit<DepFinding, "notInLock" | "installScript"> {
  return {
    eco: dep.eco,
    name: dep.name,
    ...(dep.real ? { real: dep.real } : {}),
    spec: dep.spec.slice(0, 160),
    section: dep.section,
    manifest,
    how: dep.how,
    lookalike: lookalikeOf(dep.name, dep.eco) ?? (dep.real ? lookalikeOf(dep.real, dep.eco) : null),
    unpinned: sourceOf(dep.eco, dep.spec),
    key: depKey(dep.eco, dep.name),
  };
}

/** A finding is worth showing up top when anything about it is odd. */
export const isOdd = (d: Pick<DepFinding, "lookalike" | "notInLock" | "installScript" | "unpinned">): boolean => !!d.lookalike || d.notInLock || d.installScript || !!d.unpinned;
