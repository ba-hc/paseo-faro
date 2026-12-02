/**
 * What a contract change looks like and how it is worded (Faro 1.17 C). A finding is a kind plus the facts its sentence
 * needs (`d`); the sentence comes from `PHRASES`, so the daemon says it in English and a screen says it again in the
 * reader's language from the same facts (`wordsOf(finding, t)`). `client/i18n/breaking.ts` has each phrase in Spanish.
 *
 * Words say what happens to a client that was built for the old contract, plainly: "Removes GET /users/{id}: clients
 * calling it get 404." They don't say "BREAKING".
 */

export type Say = (en: string, vars?: Record<string, string | number>) => string;

/** English, with `{name}` filled in: what the daemon and the tool use. */
export const fill: Say = (en, vars) => (vars ? en.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : en);

export type Format = "openapi" | "graphql" | "proto";

export type Facts = Record<string, string | number>;

export type Finding = {
  /** The file the change is in: the new one, or the old one when the file or the thing was removed. */
  file: string;
  kind: string;
  /** What changed, as code: `GET /users/{id}`, `Query.user`, `users.v1.User.email = 3`. */
  pointer: string;
  /** What `PHRASES[kind]` needs. */
  d: Facts;
  /** The sentence, in English. */
  words: string;
  breaking: boolean;
  /** Where it is written: in the new file, or in the old one for something that was removed. Null when it can't be found. */
  line: number | null;
  lineIn: "new" | "old";
  /** The thing was marked deprecated before it was removed: the words say so. */
  deprecated?: boolean;
};

/** A thing worth saying about a file as a whole: why it wasn't compared, or what wasn't followed. */
export type Note = { kind: string; d: Facts };

export type FileStatus = "compared" | "added" | "removed" | "unreadable" | "skipped";

export type FileResult = {
  /** The file's path now (or before, when it was deleted). */
  path: string;
  /** Where it was before, when it moved. */
  was: string | null;
  format: Format;
  status: FileStatus;
  /** Why nothing was compared, when nothing was. */
  why: Note | null;
  notes: Note[];
  findings: Finding[];
  /** Safe changes beyond the ones listed. */
  more: number;
};

/** The sentences, by kind. Keep the `{name}` of a phrase the same in `client/i18n/breaking.ts`. */
export const PHRASES: Readonly<Record<string, string>> = {
  // OpenAPI and Swagger: breaking
  "op-removed": "Removes {p}: clients calling it get 404.",
  "path-param-renamed": "Renames {from} to {to} in the path {path}: the URL is the same, but clients generated from the spec lose the old name.",
  "param-required-added": "Adds required {where} {name} to {op}: clients that don't send it are rejected.",
  "param-now-required": "Makes {where} {name} of {op} required: clients that don't send it are rejected.",
  "param-type-changed": "Changes {where} {name} of {op} from {from} to {to}: clients that send the old type are rejected.",
  "param-enum-removed": "Stops accepting {values} for {where} {name} of {op}: clients that send them are rejected.",
  "body-required-added": "Adds a required request body to {op}: clients that send none are rejected.",
  "body-now-required": "Makes the request body of {op} required: clients that send none are rejected.",
  "prop-required-added": "Adds required property {prop} to the request body of {op}: clients that don't send it are rejected.",
  "prop-now-required": "Makes property {prop} of the request body of {op} required: clients that don't send it are rejected.",
  "prop-type-changed": "Changes {prop} in the {where} of {op} from {from} to {to}: clients that read or send the old type break.",
  "prop-null-rejected": "Stops accepting null for {prop} in the request body of {op}: clients that send null are rejected.",
  "prop-null-returned": "Lets {prop} in the {where} of {op} be null: clients that don't expect null break.",
  "prop-enum-removed": "Stops accepting {values} for property {prop} in the request body of {op}: clients that send them are rejected.",
  "prop-enum-added-response": "Adds {values} to property {prop} in the {where} of {op}: clients that switch over the values may not handle them.",
  "response-prop-removed": "Removes {prop} from the {where} of {op}: clients that read it get nothing.",
  "response-body-removed": "Stops returning a body in the {where} of {op}: clients that read it get nothing.",
  "response-removed": "Removes the {code} response of {op}: clients that expect it get another status.",
  "security-added": "Requires authentication on {op}, which had none: clients that send no credentials are rejected.",
  "security-added-all": "Requires authentication by default on {n} operations that had none: clients that send no credentials are rejected.",
  // OpenAPI and Swagger: safe
  "op-added": "Adds {p}.",
  "param-optional-added": "Adds optional {where} {name} to {op}.",
  "param-relaxed": "Makes {where} {name} of {op} optional.",
  "param-removed": "Removes {where} {name} from {op}: clients that still send it may be ignored.",
  "param-enum-added": "Accepts {values} for {where} {name} of {op}.",
  "prop-optional-added": "Adds optional property {prop} to the request body of {op}.",
  "prop-added-response": "Adds property {prop} to the {where} of {op}.",
  "request-prop-removed": "No longer accepts property {prop} in the request body of {op}.",
  "prop-enum-added-request": "Accepts {values} for property {prop} in the request body of {op}.",
  "prop-enum-removed-response": "No longer returns {values} for property {prop} in the {where} of {op}.",
  "description-changed": "Changes the description of {p}.",
  "description-changed-api": "Changes the description of the API.",
  "op-deprecated": "Marks {p} as deprecated.",

  // GraphQL: breaking
  "gql-type-removed": "Removes type {p}: queries and variables that name it fail.",
  "gql-type-kind-changed": "Turns {p} from {from} into {to}: clients that use it as before fail.",
  "gql-field-removed": "Removes {p}: queries that ask for it fail.",
  "gql-input-field-removed": "Removes {p}: clients that send it are rejected.",
  "gql-field-type-changed": "Changes the type of {p} from {from} to {to}: clients that rely on the old type break.",
  "gql-input-now-required": "Makes {p} required (it was {from}, now {to}): clients that don't send it are rejected.",
  "gql-input-required-added": "Adds required input field {p}: clients that don't send it are rejected.",
  "gql-arg-required-added": "Adds required argument {arg} to {field}: queries that don't pass it fail.",
  "gql-arg-now-required": "Makes argument {arg} of {field} required (it was {from}, now {to}): queries that don't pass it fail.",
  "gql-arg-removed": "Removes argument {arg} from {field}: queries that pass it fail.",
  "gql-arg-type-changed": "Changes argument {arg} of {field} from {from} to {to}: queries that pass the old type fail.",
  "gql-enum-value-removed": "Removes {value} from enum {type}: clients that send or expect it break.",
  "gql-union-member-removed": "Removes {member} from union {type}: clients that read it as one of the results break.",
  "gql-interface-removed": "{type} no longer implements {interface}: queries that read it as {interface} fail.",
  // GraphQL: safe
  "gql-type-added": "Adds type {p}.",
  "gql-field-added": "Adds {p}.",
  "gql-arg-optional-added": "Adds optional argument {arg} to {field}.",
  "gql-input-optional-added": "Adds optional input field {p}.",
  "gql-enum-value-added": "Adds {value} to enum {type}: clients that switch over the values may not handle it.",
  "gql-union-member-added": "Adds {member} to union {type}: clients that handle every member may miss it.",
  "gql-field-type-safe": "Changes the type of {p} from {from} to {to}: existing clients still work.",
  "gql-arg-type-safe": "Changes argument {arg} of {field} from {from} to {to}: existing clients still work.",
  "gql-arg-default-changed": "Changes the default of argument {arg} of {field} from {from} to {to}.",
  "gql-deprecated": "Marks {p} as deprecated.",

  // Protobuf: breaking
  "proto-field-removed": "Removes {p} without reserving number {n}: the number can be reused, and old clients would read the new field as this one.",
  "proto-field-retyped": "Changes {p} from {from} to {to}: clients built with the old type read the wrong value or fail.",
  "proto-field-retyped-compat": "Changes {p} from {from} to {to}: the wire format still decodes, but large values can be cut or read differently.",
  "proto-number-reused": "Reuses number {n} of {msg} for {to} ({totype}); it was {from} ({fromtype}): old clients read the new field as the old one.",
  "proto-field-renamed": "Renames field {n} of {msg} from {from} to {to}: the wire format is the same, but generated code and JSON clients that use the name break.",
  "proto-field-renumbered": "Changes the number of {msg}.{name} from {from} to {to}: old and new clients disagree about where it is.",
  "proto-field-cardinality": "Changes {p} between a single value and a repeated one: clients decode it wrongly.",
  "proto-field-oneof": "Moves {p} into or out of a oneof: clients that set it the old way break.",
  "proto-required-added": "Adds required field {p}: clients built before it don't send it, so they are rejected.",
  "proto-enum-value-removed": "Removes {p} without reserving number {n}: the number can be reused.",
  "proto-enum-number-changed": "Changes {p} from number {from} to {to}: clients decode it as another value.",
  "proto-enum-value-renamed": "Renames {p} to {to}: the binary format is the same, but generated code and JSON clients that use the name break.",
  "proto-rpc-removed": "Removes rpc {p}: clients calling it get UNIMPLEMENTED.",
  "proto-rpc-request-changed": "Changes the request of {p} from {from} to {to}: clients send the old message.",
  "proto-rpc-response-changed": "Changes the response of {p} from {from} to {to}: clients expect the old message.",
  "proto-rpc-stream-request": "Changes whether the request of {p} is a stream: clients built for the old call can't talk to it.",
  "proto-rpc-stream-response": "Changes whether the response of {p} is a stream: clients built for the old call can't talk to it.",
  "proto-message-removed-used": "Removes {p}, but it is still named in {where}: it won't compile or decode.",
  "proto-package-changed": "Changes the package of {file} from {from} to {to}: every rpc path and type name changes for clients.",
  // Protobuf: safe
  "proto-added": "Adds {p}.",
  "proto-removed-reserved": "Removes {p}; number {n} is reserved.",
  "proto-message-removed": "Removes {p}: nothing in the compared files refers to it.",

  // What is said about a file as a whole
  "status-added": "A new contract file: there is nothing older to compare it with.",
  "status-removed": "The file was deleted: Faro can't tell what clients lose.",
  "status-not-spec": "{file} isn't an OpenAPI document.",
  "status-not-schema": "{file} has no schema in it, only queries.",
  "unreadable-new": "Couldn't compare {file}: it {reason}.",
  "unreadable-old": "Couldn't compare {file}: the version before this branch {reason}.",
  "external-refs": "{n} references to other files were not followed.",
  "bundle-partial": "{n} other schema files could not be read, so a type that moved there would show as removed.",
  "skipped-big": "{file} is bigger than {mb} MB, so it was not compared.",
  "skipped-limit": "Only the first {n} contract files were compared; {file} was not.",
  "skipped-time": "Faro ran out of time before it reached {file}.",
  "skipped-unreadable": "{file} could not be read.",
};

/** Said after the words of something that was deprecated before it was removed. */
export const DEPRECATED_TAIL = "It was deprecated first.";

/** The sentence for a finding or a note, in the language `say` speaks. */
export function wordsOf(f: { kind: string; d: Facts; deprecated?: boolean }, say: Say = fill): string {
  const phrase = PHRASES[f.kind];
  // `where` is itself a phrase ("query parameter", "{code} response"): it is said in the same language first.
  const facts: Facts = typeof f.d.where === "string" ? { ...f.d, where: say(f.d.where, f.d) } : f.d;
  const base = phrase ? say(phrase, facts) : f.kind;
  return f.deprecated ? `${base} ${say(DEPRECATED_TAIL)}` : base;
}

/** A finding, with its sentence in English. */
export function finding(file: string, kind: string, pointer: string, d: Facts, o: { breaking: boolean; line: number | null; lineIn?: "new" | "old"; deprecated?: boolean }): Finding {
  const facts: Facts = { p: pointer, ...d };
  const f: Finding = { file, kind, pointer, d: facts, words: "", breaking: o.breaking, line: o.line ?? null, lineIn: o.lineIn ?? "new" };
  if (o.deprecated) f.deprecated = true;
  f.words = wordsOf(f);
  return f;
}

/** Orders findings (breaking first, the rest in the order found) and keeps at most `maxSafe` of the safe ones. */
export function settle(list: readonly Finding[], maxBreaking = 200, maxSafe = 120): { findings: Finding[]; more: number } {
  const seen = new Set<string>();
  const unique = list.filter((f) => {
    const key = `${f.kind}\u0000${f.pointer}\u0000${JSON.stringify(f.d)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const hard = unique.filter((f) => f.breaking).slice(0, maxBreaking);
  const soft = unique.filter((f) => !f.breaking);
  return { findings: [...hard, ...soft.slice(0, maxSafe)], more: Math.max(0, soft.length - maxSafe) + Math.max(0, unique.length - soft.length - hard.length) };
}

/** A note, as a plain sentence in English. */
export const noteWords = (n: Note, say: Say = fill): string => wordsOf(n, say);
