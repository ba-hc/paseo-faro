import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = process.argv[2] ?? fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const load = (p) => import(pathToFileURL(root + p).href);
const B = await load("/shared/breaking.ts");
const Y = await load("/shared/breaking-yaml.ts");
const ES = (await load("/client/i18n/breaking.ts")).ES_BREAKING;
const C = await load("/shared/breaking-contracts.ts");

/** A parsed value as plain JSON: the parser's objects have no prototype. */
const plain = (v) => JSON.parse(JSON.stringify(v));
const yaml = (text) => {
  const r = Y.parseYaml(text);
  assert.ok(r.ok, `${r.reason ?? ""}`);
  return plain(r.doc.value);
};
const refused = (text) => {
  const r = Y.parseYaml(text);
  assert.equal(r.ok, false, "should be refused");
  return r;
};

// ── The YAML subset: what real OpenAPI files are made of ──
{
  // Indentation, sequences of maps, quotes, block scalars, flow collections and comments, as an OpenAPI file has them.
  const text = `# The users API
openapi: 3.0.3
info:
  title: "Users: API"   # a comment after a value
  version: '1.0'
  description: |
    Multi line text.
    # not a comment, it is the text
    key: value, - and [brackets]

    After a blank line.
  summary: >-
    folded
    text
paths:
  /users/{id}:
    get:
      summary: Get one
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string, enum: [a, b, "c d"] }
        - $ref: '#/components/parameters/Limit'
      responses:
        '200':
          description: ok
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/User'
        "404": {description: not found}
tags:
- a
- b: 1
  c: 2
- - x
  - y
empty:
nested:
  list: []
  map: {}
  long: this is
    continued here
  q: "folded
    string"
  url: http://example.com/a#frag
  neg: -1
  ver: 3.0.0
  flt: 1.5e3
  yes: yes
  nothing: ~
  on: true
`;
  assert.deepEqual(yaml(text), {
    openapi: "3.0.3",
    info: { title: "Users: API", version: "1.0", description: "Multi line text.\n# not a comment, it is the text\nkey: value, - and [brackets]\n\nAfter a blank line.", summary: "folded text" },
    paths: {
      "/users/{id}": {
        get: {
          summary: "Get one",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", enum: ["a", "b", "c d"] } }, { $ref: "#/components/parameters/Limit" }],
          responses: { 200: { description: "ok", content: { "application/json": { schema: { $ref: "#/components/schemas/User" } } } }, 404: { description: "not found" } },
        },
      },
    },
    tags: ["a", { b: 1, c: 2 }, ["x", "y"]],
    empty: null,
    nested: { list: [], map: {}, long: "this is continued here", q: "folded string", url: "http://example.com/a#frag", neg: -1, ver: "3.0.0", flt: 1500, yes: "yes", nothing: null, on: true },
  });

  // Quotes: doubled single quotes, escapes, quoted keys with colons, a quote in the middle of a plain scalar.
  assert.deepEqual(yaml(`a: 'it''s'\nb: "x\\ty\\u0041\\"q\\""\n"quoted: key": 1\n'single': 2\nc: don't stop\nd: "#not a comment"\ne: 'a # b'\n`), { a: "it's", b: 'x\tyA"q"', "quoted: key": 1, single: 2, c: "don't stop", d: "#not a comment", e: "a # b" });
  // Block scalars with their indicators; what is inside is text, whatever it looks like.
  assert.deepEqual(yaml(`a: |-\n  one\n  - two\n  three: 3\nb: >\n  folded\n  lines\n\n  next\nc: |+\n  kept\nd: 1\n`).d, 1);
  assert.deepEqual(yaml(`a: |-\n  one\n  - two\n  three: 3\n`), { a: "one\n- two\nthree: 3" });
  assert.deepEqual(yaml(`- |\n  text # here\n- >\n  more\n`), ["text # here", "more"]);
  // Flow collections over several lines and with comments inside.
  assert.deepEqual(yaml(`a: [1, 2\n  , 3] # tail\nb: {x: 1,\n  # inside\n  y: [a, {z: 2}]}\nc: ["a, b", 'c]']\n`), { a: [1, 2, 3], b: { x: 1, y: ["a", { z: 2 }] }, c: ["a, b", "c]"] });
  assert.deepEqual(yaml(`{"a": 1, "b": [true, null, "x"]}`), { a: 1, b: [true, null, "x"] });
  // A sequence indented like its key, and a map inside a sequence with the keys lined up under the first.
  assert.deepEqual(yaml(`tags:\n- a\n- b\nother: x\nitems:\n  - name: one\n    extra: 1\n  - name: two\n`), { tags: ["a", "b"], other: "x", items: [{ name: "one", extra: 1 }, { name: "two" }] });
  // Documents: `---` opens the first; a second one is not read.
  const doc = Y.parseYaml(`---\n# c\na: 1\n---\nb: 2\n`);
  assert.ok(doc.ok);
  assert.deepEqual(plain(doc.doc.value), { a: 1 });
  assert.equal(doc.extra, true);
  assert.deepEqual(yaml(`%YAML 1.2\n---\na: 1\n...\n`), { a: 1 });
  assert.deepEqual(yaml(`--- |\n  text\n`), "text");
  // Windows line endings, a byte order mark, and a file that is only comments.
  assert.deepEqual(yaml(`\uFEFFa: 1\r\nb:\r\n  - 2\r\n`), { a: 1, b: [2] });
  assert.deepEqual(yaml(`# nothing\n`), null);
  // Scalars: null, booleans, numbers; a version stays text.
  assert.deepEqual(yaml(`a: null\nb: false\nc: 0x1F\nd: 1.0\ne: "1"\nf: 1.2.3\n`), { a: null, b: false, c: 31, d: 1, e: "1", f: "1.2.3" });

  // What is refused, and said so: anchors, aliases, tags, merge keys and complex keys are unreadable.
  for (const [src, word] of [
    ["a: &x 1\nb: 2\n", "anchors"],
    ["a: &x\n  b: 1\nc: *x\n", "anchors"],
    ["a: *x\n", "aliases"],
    ["a: !!str 1\n", "anchors or tags"],
    ["a: !Ref x\n", "anchors or tags"],
    ["base: &b {x: 1}\n", "anchors"],
    ["a:\n  <<: {x: 1}\n", "merge keys"],
    ["? [a, b]\n: c\n", "complex keys"],
    ["- &item\n  a: 1\n", "anchors"],
    ["a: [*x, 1]\n", "aliases"],
    ["a: {b: &c 1}\n", "anchors"],
  ]) {
    const r = refused(src);
    assert.equal(r.why, "unreadable", src);
    assert.match(r.reason, new RegExp(word), src);
    assert.match(r.reason, /Faro doesn't read/, src);
  }
  // A `&` or `*` that is only text is text.
  assert.deepEqual(yaml(`a: Tom & Jerry\nb: "*all"\nc: x*y\nd: 'a: b'\n`), { a: "Tom & Jerry", b: "*all", c: "x*y", d: "a: b" });
  // Malformed files are invalid, not guessed at.
  assert.equal(refused("a:\n\tb: 1\n").why, "invalid");
  assert.match(refused("a:\n\tb: 1\n").reason, /tab/);
  assert.equal(refused("a:\n  b: 1\n c: 2\n").why, "invalid");
  assert.equal(refused('a: "never closed\nb: 1\n').why, "invalid");
  assert.equal(refused("a: [1, 2\nb: 3\n").why, "invalid");
  assert.equal(refused("a: 'x' y\n").why, "invalid");
  assert.equal(refused("a: 1\nb\n").why, "invalid");
  // A plain scalar goes on over the lines that are indented more, whatever they look like.
  assert.deepEqual(yaml("a: 1\n  - b\n"), { a: "1 - b" });
  assert.match(refused("a: [1\n").reason, /isn't well formed/);
  // Deep nesting is refused rather than followed.
  assert.equal(refused(`${"[".repeat(150)}${"]".repeat(150)}`).why, "invalid");

  // Where each key and item was written.
  const lines = Y.parseYaml(`a: 1\nb:\n  c: 2\n  d:\n    - x\n    - y: 3\n`);
  assert.ok(lines.ok);
  const top = lines.doc.value;
  assert.equal(lines.doc.lines.get(top).get("a"), 1);
  assert.equal(lines.doc.lines.get(top).get("b"), 2);
  assert.equal(lines.doc.lines.get(top.b).get("d"), 4);
  assert.equal(lines.doc.lines.get(top.b.d).get("1"), 6);
  assert.equal(lines.doc.lines.get(top.b.d[1]).get("y"), 6);
  // `__proto__` is only a key.
  const risky = Y.parseYaml(`__proto__: {polluted: true}\n`);
  assert.ok(risky.ok);
  assert.equal({}.polluted, undefined);
}

// ── A real-world file: the shape of the Swagger Petstore, with what its YAML does ──
const PETSTORE = `openapi: "3.0.2"
info:
  title: Swagger Petstore - OpenAPI 3.0
  description: |-
    This is a sample Pet Store Server based on the OpenAPI 3.0 specification.  You can find out more about
    Swagger at [http://swagger.io](http://swagger.io). In the third iteration of the pet store, we've switched to the design first approach!
  termsOfService: http://swagger.io/terms/
  contact:
    email: apiteam@swagger.io
  license:
    name: Apache 2.0
    url: http://www.apache.org/licenses/LICENSE-2.0.html
  version: 1.0.17
externalDocs:
  description: Find out more about Swagger
  url: http://swagger.io
servers:
  - url: /api/v3
tags:
  - name: pet
    description: Everything about your Pets
    externalDocs:
      description: Find out more
      url: http://swagger.io
paths:
  /pet:
    put:
      tags:
        - pet
      summary: Update an existing pet
      description: Update an existing pet by Id
      operationId: updatePet
      requestBody:
        description: Update an existent pet in the store
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/Pet'
          application/xml:
            schema:
              $ref: '#/components/schemas/Pet'
        required: true
      responses:
        '200':
          description: Successful operation
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Pet'
        '400':
          description: Invalid ID supplied
        '405':
          description: Validation exception
      security:
        - petstore_auth:
            - write:pets
            - read:pets
  /pet/findByStatus:
    get:
      summary: Finds Pets by status
      parameters:
        - name: status
          in: query
          description: Status values that need to be considered for filter
          required: false
          explode: true
          schema:
            type: string
            default: available
            enum:
              - available
              - pending
              - sold
      responses:
        '200':
          description: successful operation
          content:
            application/json:
              schema:
                type: array
                items:
                  $ref: '#/components/schemas/Pet'
  /pet/{petId}:
    get:
      parameters:
        - name: petId
          in: path
          description: ID of pet to return
          required: true
          schema:
            type: integer
            format: int64
      responses:
        '200':
          description: successful operation
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Pet'
      security:
        - api_key: []
        - petstore_auth:
            - write:pets
            - read:pets
components:
  schemas:
    Category:
      type: object
      properties:
        id:
          type: integer
          format: int64
          example: 1
        name:
          type: string
          example: Dogs
      xml:
        name: category
    Tag:
      type: object
      properties:
        id:
          type: integer
          format: int64
        name:
          type: string
      xml:
        name: tag
    Pet:
      required:
        - name
        - photoUrls
      type: object
      properties:
        id:
          type: integer
          format: int64
          example: 10
        name:
          type: string
          example: doggie
        category:
          $ref: '#/components/schemas/Category'
        photoUrls:
          type: array
          xml:
            wrapped: true
          items:
            type: string
            xml:
              name: photoUrl
        tags:
          type: array
          xml:
            wrapped: true
          items:
            $ref: '#/components/schemas/Tag'
        status:
          type: string
          description: pet status in the store
          enum:
            - available
            - pending
            - sold
      xml:
        name: pet
  securitySchemes:
    petstore_auth:
      type: oauth2
      flows:
        implicit:
          authorizationUrl: https://petstore3.swagger.io/oauth/authorize
          scopes:
            write:pets: modify pets in your account
            read:pets: read your pets
    api_key:
      type: apiKey
      name: api_key
      in: header
`;
{
  const parsed = yaml(PETSTORE);
  assert.equal(parsed.info.license.url, "http://www.apache.org/licenses/LICENSE-2.0.html");
  assert.deepEqual(parsed.paths["/pet"].put.security, [{ petstore_auth: ["write:pets", "read:pets"] }]);
  assert.deepEqual(parsed.components.securitySchemes.petstore_auth.flows.implicit.scopes, { "write:pets": "modify pets in your account", "read:pets": "read your pets" });
  assert.deepEqual(parsed.paths["/pet/{petId}"].get.security, [{ api_key: [] }, { petstore_auth: ["write:pets", "read:pets"] }]);
  assert.match(parsed.info.description, /^This is a sample Pet Store Server[\s\S]*design first approach!$/);
  // Against itself: nothing. With a few edits: what a client would feel.
  assert.deepEqual(B.compareOpenApi("openapi.yaml", "openapi.yaml", PETSTORE, PETSTORE).findings, []);
  const edited = PETSTORE.replace("        - photoUrls\n      type: object", "        - photoUrls\n        - status\n      type: object")
    .replace("              - sold\n      responses:\n        '200':\n          description: successful operation", "              - sold\n              - lost\n      responses:\n        '200':\n          description: successful operation")
    .replace("        category:\n          $ref: '#/components/schemas/Category'\n", "")
    .replace("  /pet/{petId}:", "  /pets/{petId}:")
    .replace("        '405':\n          description: Validation exception\n", "");
  const r = B.compareOpenApi("openapi.yaml", "openapi.yaml", PETSTORE, edited);
  assert.equal(r.status, "compared");
  const found = r.findings.map((f) => `${f.breaking ? "!" : "+"}${f.kind} ${f.pointer}`);
  assert.ok(found.includes("!prop-now-required PUT /pet (body) status"), found.join("\n"));
  assert.ok(found.includes("!op-removed GET /pet/{petId}"), found.join("\n"));
  assert.ok(found.includes("+op-added GET /pets/{petId}"), found.join("\n"));
  assert.ok(found.includes("!response-prop-removed PUT /pet (200) category"), found.join("\n"));
  assert.ok(found.includes("!response-prop-removed GET /pet/findByStatus (200) [].category"), found.join("\n"));
  assert.ok(found.includes("+param-enum-added GET /pet/findByStatus (query status)"), found.join("\n"));
  assert.ok(found.every((x) => !x.includes("405")), "an error response going away isn't a break");
  // `[2, allow: [warn, error]]`: a pair on its own in a flow list.
  assert.deepEqual(yaml("rules:\n  no-console: [2, allow: [warn, error]]\n"), { rules: { "no-console": [2, { allow: ["warn", "error"] }] } });
}

// ── JSON, with lines ──
{
  const text = `{\n  "a": 1,\n  "b": [\n    true,\n    {"c": null}\n  ],\n  "d": "x\\n\\u0041\\"y",\n  "e": -1.5e2\n}\n`;
  const r = Y.parseJson(text);
  assert.ok(r.ok);
  assert.deepEqual(plain(r.doc.value), JSON.parse(text));
  assert.equal(r.doc.lines.get(r.doc.value).get("b"), 3);
  assert.equal(r.doc.lines.get(r.doc.value.b).get("1"), 5);
  assert.equal(r.doc.lines.get(r.doc.value).get("e"), 8);
  for (const bad of ["{", '{"a": }', '{"a": 1,}', "[1 2]", '{"a" 1}', "nope", '{"a": "x\ny"}', "{} extra"]) assert.equal(Y.parseJson(bad).ok, false, bad);
  // The way in picks JSON by the name or the first character, and falls back to YAML for a `.yaml` that isn't JSON.
  assert.ok(Y.readDoc("x.json", '{"a": 1}').ok);
  assert.ok(Y.readDoc("x.yaml", '{"a": 1}').ok);
  assert.deepEqual(plain(Y.readDoc("x.yml", "{a: 1}").doc.value), { a: 1 });
  assert.equal(Y.readDoc("x.json", "a: 1").ok, false);
}

// ── OpenAPI: each change, in JSON ──
const spec = (o) => JSON.stringify({ openapi: "3.0.3", info: { title: "T", version: "1" }, paths: {}, ...o }, null, 2);
const op = (extra = {}) => ({ responses: { 200: { description: "ok" } }, ...extra });
const cmp = (a, b) => B.compareOpenApi("openapi.json", "openapi.json", spec(a), spec(b));
// The helpers that list findings insist the files were read: an unreadable file has none, which must not pass for "nothing changed".
const kinds = (r) => {
  assert.equal(r.status, "compared", JSON.stringify(r.why));
  return r.findings.map((f) => `${f.breaking ? "!" : "+"}${f.kind}`).sort();
};
const one = (r, kind) => r.findings.find((f) => f.kind === kind);
const json = (schema) => ({ content: { "application/json": { schema } } });
const obj = (properties, required = []) => ({ type: "object", properties, ...(required.length ? { required } : {}) });
const q = (name, extra = {}) => ({ name, in: "query", schema: { type: "string" }, ...extra });

{
  // An operation removed: the words and the pointer, and the line in the old file.
  const r = cmp({ paths: { "/users/{id}": { get: op(), delete: op({ deprecated: true }) } } }, { paths: { "/users/{id}": { get: op() } } });
  assert.deepEqual(kinds(r), ["!op-removed"]);
  const f = r.findings[0];
  assert.equal(f.pointer, "DELETE /users/{id}");
  assert.equal(f.words, "Removes DELETE /users/{id}: clients calling it get 404. It was deprecated first.");
  assert.equal(f.deprecated, true);
  assert.equal(f.lineIn, "old");
  assert.equal(f.file, "openapi.json");
  assert.ok(Number.isInteger(f.line) && f.line > 1);
  assert.equal(B.wordsOf({ ...f, deprecated: false }), "Removes DELETE /users/{id}: clients calling it get 404.");
  assert.equal(r.status, "compared");
  // The same words as the brief's example.
  assert.equal(cmp({ paths: { "/users/{id}": { get: op() } } }, {}).findings[0].words, "Removes GET /users/{id}: clients calling it get 404.");
  // A whole path removed: each of its operations.
  assert.deepEqual(kinds(cmp({ paths: { "/a": { get: op(), post: op() } } }, {})), ["!op-removed", "!op-removed"]);
  // Nothing changed.
  assert.deepEqual(cmp({ paths: { "/a": { get: op() } } }, { paths: { "/a": { get: op() } } }).findings, []);

  // A path parameter renamed: one finding, and the operation is still compared under its new name.
  const path = (name, schema = { type: "string" }) => ({ [`/u/{${name}}`]: { get: op({ parameters: [{ name, in: "path", required: true, schema }] }) } });
  let rename = cmp({ paths: path("id") }, { paths: path("userId") });
  assert.deepEqual(kinds(rename), ["!path-param-renamed"]);
  assert.equal(rename.findings[0].pointer, "GET /u/{id}");
  assert.match(rename.findings[0].words, /^Renames id to userId in the path \/u\/\{id\}/);
  rename = cmp({ paths: path("id") }, { paths: path("userId", { type: "integer" }) });
  assert.deepEqual(kinds(rename), ["!param-type-changed", "!path-param-renamed"]);
  // Two paths of the same shape are not guessed at: both are gone and one is new.
  assert.deepEqual(kinds(cmp({ paths: { "/u/{a}": { get: op() }, "/u/{b}": { get: op() } } }, { paths: { "/u/{c}": { get: op() } } })), ["!op-removed", "!op-removed", "+op-added"]);

  // Parameters.
  const withParams = (...parameters) => ({ paths: { "/users": { get: op({ parameters }) } } });
  assert.deepEqual(kinds(cmp(withParams(), withParams(q("limit", { required: true })))), ["!param-required-added"]);
  assert.deepEqual(kinds(cmp(withParams(), withParams(q("limit")))), ["+param-optional-added"]);
  assert.deepEqual(kinds(cmp(withParams(q("limit")), withParams(q("limit", { required: true })))), ["!param-now-required"]);
  assert.deepEqual(kinds(cmp(withParams(q("limit", { required: true })), withParams(q("limit")))), ["+param-relaxed"]);
  assert.deepEqual(kinds(cmp(withParams(q("limit")), withParams())), ["+param-removed"]);
  const typed = cmp(withParams({ name: "n", in: "query", schema: { type: "integer" } }), withParams({ name: "n", in: "query", schema: { type: "string" } }));
  assert.deepEqual(kinds(typed), ["!param-type-changed"]);
  assert.equal(typed.findings[0].words, "Changes query parameter n of GET /users from integer to string: clients that send the old type are rejected.");
  assert.equal(typed.findings[0].pointer, "GET /users (query n)");
  assert.deepEqual(kinds(cmp(withParams({ name: "n", in: "query", schema: { type: "array", items: { type: "string" } } }), withParams({ name: "n", in: "query", schema: { type: "array", items: { type: "integer" } } }))), ["!param-type-changed"]);
  // A header is the same header whatever its case; a cookie and a header named alike are two.
  assert.deepEqual(kinds(cmp(withParams({ name: "X-Id", in: "header", schema: { type: "string" } }), withParams({ name: "x-id", in: "header", schema: { type: "string" } }))), []);
  assert.deepEqual(kinds(cmp(withParams(), withParams({ name: "X-Id", in: "header", required: true, schema: { type: "string" } }))), ["!param-required-added"]);
  assert.match(cmp(withParams(), withParams({ name: "sid", in: "cookie", required: true, schema: { type: "string" } })).findings[0].words, /^Adds required cookie parameter sid to GET \/users/);
  // Parameters shared by the whole path are the operation's, and its own override them.
  const shared = (pathParams, own) => ({ paths: { "/s": { parameters: pathParams, get: op({ parameters: own }) } } });
  assert.deepEqual(kinds(cmp(shared([q("a")], []), shared([q("a", { required: true })], []))), ["!param-now-required"]);
  assert.deepEqual(kinds(cmp(shared([q("a", { required: true })], [q("a")]), shared([q("a", { required: true })], [q("a")]))), []);
  // Enums on a parameter: a value that clients may send, removed.
  const en = (values) => ({ name: "s", in: "query", schema: { type: "string", enum: values } });
  assert.deepEqual(kinds(cmp(withParams(en(["a", "b"])), withParams(en(["a"])))), ["!param-enum-removed"]);
  assert.deepEqual(kinds(cmp(withParams(en(["a"])), withParams(en(["a", "b"])))), ["+param-enum-added"]);

  // The request body.
  const body = (schema, required) => ({ paths: { "/u": { post: op({ requestBody: { ...(required === undefined ? {} : { required }), ...json(schema) } }) } } });
  const none = { paths: { "/u": { post: op() } } };
  assert.deepEqual(kinds(cmp(none, body(obj({ a: { type: "string" } }), true))), ["!body-required-added"]);
  assert.deepEqual(kinds(cmp(none, body(obj({ a: { type: "string" } }), false))), []);
  assert.deepEqual(kinds(cmp(body(obj({ a: { type: "string" } }), false), body(obj({ a: { type: "string" } }), true))), ["!body-now-required"]);
  const base = obj({ email: { type: "string" }, nick: { type: "string" } }, ["email"]);
  assert.deepEqual(kinds(cmp(body(base, true), body(obj({ email: { type: "string" }, nick: { type: "string" }, password: { type: "string" } }, ["email", "password"]), true))), ["!prop-required-added"]);
  assert.deepEqual(kinds(cmp(body(base, true), body(obj({ email: { type: "string" }, nick: { type: "string" }, bio: { type: "string" } }, ["email"]), true))), ["+prop-optional-added"]);
  assert.deepEqual(kinds(cmp(body(base, true), body(obj({ email: { type: "string" }, nick: { type: "string" } }, ["email", "nick"]), true))), ["!prop-now-required"]);
  assert.deepEqual(kinds(cmp(body(base, true), body(obj({ email: { type: "string" } }, ["email"]), true))), ["+request-prop-removed"]);
  // A required property inside an optional object is not asked of everyone; the new object is the change.
  assert.deepEqual(kinds(cmp(body(base, true), body(obj({ email: { type: "string" }, nick: { type: "string" }, addr: obj({ street: { type: "string" } }, ["street"]) }, ["email"]), true))), ["+prop-optional-added"]);
  assert.deepEqual(kinds(cmp(body(base, true), body(obj({ email: { type: "string" }, nick: { type: "string" }, addr: obj({ street: { type: "string" } }, ["street"]) }, ["email", "addr"]), true))), ["!prop-required-added"]);
  // Types: the body's property, an array's items, and nullability.
  assert.deepEqual(kinds(cmp(body(obj({ age: { type: "integer" } }), true), body(obj({ age: { type: "string" } }), true))), ["!prop-type-changed"]);
  assert.deepEqual(kinds(cmp(body(obj({ tags: { type: "array", items: { type: "string" } } }), true), body(obj({ tags: { type: "array", items: { type: "integer" } } }), true))), ["!prop-type-changed"]);
  assert.equal(cmp(body(obj({ age: { type: "integer" } }), true), body(obj({ age: { type: "string" } }), true)).findings[0].pointer, "POST /u (body) age");
  assert.deepEqual(kinds(cmp(body(obj({ n: { type: "string", nullable: true } }), true), body(obj({ n: { type: "string" } }), true))), ["!prop-null-rejected"]);
  assert.deepEqual(kinds(cmp(body(obj({ n: { type: "string" } }), true), body(obj({ n: { type: "string", nullable: true } }), true))), []);
  assert.deepEqual(kinds(cmp(body(obj({ n: { type: ["string", "null"] } }), true), body(obj({ n: { type: "string" } }), true))), ["!prop-null-rejected"]);
  // Enums in a request: a value removed breaks a client that sends it; one added does not.
  const enumBody = (values) => body(obj({ role: { type: "string", enum: values } }), true);
  assert.deepEqual(kinds(cmp(enumBody(["a", "b"]), enumBody(["a"]))), ["!prop-enum-removed"]);
  assert.deepEqual(kinds(cmp(enumBody(["a"]), enumBody(["a", "b"]))), ["+prop-enum-added-request"]);

  // Responses.
  const resp = (schema, code = "200") => ({ paths: { "/u": { get: { responses: { [code]: { description: "ok", ...(schema ? json(schema) : {}) } } } } } });
  assert.deepEqual(kinds(cmp(resp(obj({ id: { type: "string" }, email: { type: "string" } })), resp(obj({ id: { type: "string" } })))), ["!response-prop-removed"]);
  assert.deepEqual(kinds(cmp(resp(obj({ id: { type: "string" } })), resp(obj({ id: { type: "string" }, extra: { type: "string" } }, ["extra"])))), ["+prop-added-response"]);
  assert.deepEqual(kinds(cmp(resp(obj({ id: { type: "string" } })), resp(obj({ id: { type: "integer" } })))), ["!prop-type-changed"]);
  assert.deepEqual(kinds(cmp(resp(obj({ id: { type: "string" } })), resp(obj({ id: { type: "string", nullable: true } })))), ["!prop-null-returned"]);
  assert.deepEqual(kinds(cmp(resp(obj({ id: { type: "string", nullable: true } })), resp(obj({ id: { type: "string" } })))), []);
  const removedProp = cmp(resp(obj({ id: { type: "string" }, address: obj({ street: { type: "string" }, zip: { type: "string" } }) })), resp(obj({ id: { type: "string" } })));
  assert.deepEqual(kinds(removedProp), ["!response-prop-removed"], "a property that went with its parent is said once, at the parent");
  assert.equal(removedProp.findings[0].words, "Removes address from the 200 response of GET /u: clients that read it get nothing.");
  assert.equal(removedProp.findings[0].pointer, "GET /u (200) address");
  assert.deepEqual(kinds(cmp(resp(obj({ s: { type: "string", enum: ["a"] } })), resp(obj({ s: { type: "string", enum: ["a", "b"] } })))), ["!prop-enum-added-response"]);
  assert.deepEqual(kinds(cmp(resp(obj({ s: { type: "string", enum: ["a", "b"] } })), resp(obj({ s: { type: "string", enum: ["a"] } })))), ["+prop-enum-removed-response"]);
  assert.deepEqual(kinds(cmp(resp(obj({ id: { type: "string" } })), resp(null))), ["!response-body-removed"]);
  assert.deepEqual(kinds(cmp(resp(null), resp(obj({ id: { type: "string" } })))), []);
  // A success code that went away; an error code that did, or a new one, is not a break.
  const codes = (...cs) => ({ paths: { "/u": { get: { responses: Object.fromEntries(cs.map((c) => [c, { description: "x" }])) } } } });
  assert.deepEqual(kinds(cmp(codes("200", "201"), codes("200"))), ["!response-removed"]);
  assert.deepEqual(kinds(cmp(codes("200"), codes("201"))), ["!response-removed"]);
  assert.deepEqual(kinds(cmp(codes("200", "404"), codes("200"))), []);
  assert.deepEqual(kinds(cmp(codes("200"), codes("200", "404"))), []);
  assert.equal(cmp(codes("200", "201"), codes("200")).findings[0].words, "Removes the 201 response of GET /u: clients that expect it get another status.");

  // Credentials where there were none.
  const secured = (security, ...ops) => ({ ...(security ? { security } : {}), paths: Object.fromEntries(ops.map(([p, o]) => [p, { get: o }])) });
  assert.deepEqual(kinds(cmp(secured(null, ["/a", op()]), secured(null, ["/a", op({ security: [{ key: [] }] })]))), ["!security-added"]);
  assert.deepEqual(kinds(cmp(secured(null, ["/a", op()], ["/b", op()]), secured([{ key: [] }], ["/a", op()], ["/b", op()]))), ["!security-added-all"]);
  assert.deepEqual(kinds(cmp(secured(null, ["/a", op()]), secured([{ key: [] }], ["/a", op()]))), ["!security-added"]);
  assert.deepEqual(kinds(cmp(secured(null, ["/a", op()], ["/b", op()]), secured([{ key: [] }], ["/a", op()], ["/b", op({ security: [] })]))), ["!security-added"]);
  assert.deepEqual(kinds(cmp(secured([{ key: [] }], ["/a", op()]), secured(null, ["/a", op()]))), []);
  assert.deepEqual(kinds(cmp(secured(null, ["/a", op()]), secured(null, ["/a", op({ security: [{}, { key: [] }] })]))), [], "an empty requirement means credentials are optional");
  assert.match(cmp(secured(null, ["/a", op()]), secured(null, ["/a", op({ security: [{ key: [] }] })])).findings[0].words, /^Requires authentication on GET \/a, which had none/);

  // Not breaking: listed folded.
  assert.deepEqual(kinds(cmp({ paths: { "/a": { get: op() } } }, { paths: { "/a": { get: op() }, "/b": { get: op() } } })), ["+op-added"]);
  assert.deepEqual(kinds(cmp({ paths: { "/a": { get: op({ summary: "old" }) } } }, { paths: { "/a": { get: op({ summary: "new" }) } } })), ["+description-changed"]);
  assert.deepEqual(kinds(cmp({ info: { title: "T", description: "x" }, paths: {} }, { info: { title: "T", description: "y" }, paths: {} })), ["+description-changed-api"]);
  assert.deepEqual(kinds(cmp({ paths: { "/a": { get: op() } } }, { paths: { "/a": { get: op({ deprecated: true }) } } })), ["+op-deprecated"]);
  assert.deepEqual(kinds(cmp(withParams(q("a", { description: "x" })), withParams(q("a", { description: "y" })))), ["+description-changed"]);
  assert.deepEqual(kinds(cmp(resp(obj({ id: { type: "string", description: "x" } })), resp(obj({ id: { type: "string", description: "y" } })))), ["+description-changed"]);
  // Breaking findings come first.
  const mixed = cmp({ paths: { "/a": { get: op() }, "/b": { get: op() } } }, { paths: { "/b": { get: op() }, "/c": { get: op() } } });
  assert.deepEqual(mixed.findings.map((f) => f.breaking), [true, false]);
}

// ── OpenAPI: references, with a cycle, and the ones that are not followed ──
{
  const node = (extraProps = {}) => ({
    type: "object",
    required: ["id"],
    properties: { id: { type: "string" }, name: { type: "string" }, parent: { $ref: "#/components/schemas/Node" }, children: { type: "array", items: { $ref: "#/components/schemas/Node" } }, ...extraProps },
  });
  const doc = (schemas, extra = {}) => ({
    paths: { "/nodes": { get: op({ parameters: [{ $ref: "#/components/parameters/Limit" }], responses: { 200: { $ref: "#/components/responses/Nodes" } } }) } },
    components: {
      parameters: { Limit: { name: "limit", in: "query", schema: { type: "integer" } } },
      responses: { Nodes: { description: "ok", ...json({ $ref: "#/components/schemas/Node" }) } },
      schemas,
      ...extra,
    },
  });
  // A schema that holds itself is followed once and not forever; what changed inside it is found.
  const r = cmp(doc({ Node: node() }), doc({ Node: node({ name: undefined }) }));
  assert.deepEqual(kinds(r), ["!response-prop-removed"]);
  assert.equal(r.findings[0].pointer, "GET /nodes (200) name");
  // A parameter that is a reference is read as the parameter it points at.
  const limited = doc({ Node: node() });
  limited.components.parameters.Limit.required = true;
  assert.deepEqual(kinds(cmp(doc({ Node: node() }), limited)), ["!param-now-required"]);
  // `allOf` merges: a property taken from a part is a property of the whole.
  const parts = (...props) => doc({ Node: { allOf: [{ $ref: "#/components/schemas/Base" }, { type: "object", properties: Object.fromEntries(props.map((p) => [p, { type: "string" }])) }] }, Base: obj({ id: { type: "string" } }, ["id"]) });
  assert.deepEqual(kinds(cmp(parts("a", "b"), parts("a"))), ["!response-prop-removed"]);
  // `oneOf` variants add their properties as optional ones.
  const either = (...props) => doc({ Node: { oneOf: props.map((p) => obj({ [p]: { type: "string" } }, [p])) } });
  assert.deepEqual(kinds(cmp(either("a", "b"), either("a"))), ["!response-prop-removed"]);
  // A chain of references and circles of references end.
  const loop = doc({ A: { $ref: "#/components/schemas/B" }, B: { $ref: "#/components/schemas/A" }, Node: node() });
  assert.deepEqual(cmp(loop, loop).findings, []);
  // References that point nowhere or into another file are not followed, and counted.
  const away = (ref) => ({ paths: { "/x": { get: { responses: { 200: { description: "ok", ...json({ $ref: ref }) } } } } } });
  const external = cmp(away("other.yaml#/components/schemas/X"), away("other.yaml#/components/schemas/Y"));
  assert.deepEqual(external.findings, []);
  assert.deepEqual(external.notes, [{ kind: "external-refs", d: { n: 1 } }]);
  assert.equal(B.noteWords(external.notes[0]), "1 references to other files were not followed.");
  assert.deepEqual(cmp(away("#/components/schemas/Missing"), away("#/components/schemas/Missing")).findings, []);
  // `~1` and percent signs in a pointer.
  const odd = (extra) => ({ paths: { "/x": { get: { responses: { 200: { description: "ok", ...json({ $ref: "#/components/schemas/a~1b%20c" }) } } } } }, components: { schemas: { "a/b c": obj({ id: { type: "string" }, ...extra }) } } });
  assert.deepEqual(kinds(cmp(odd({ more: { type: "string" } }), odd({}))), ["!response-prop-removed"]);
  // Hundreds of properties don't hold the daemon up: the schema is read to a limit.
  const wide = obj(Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`p${i}`, { type: "string" }])));
  assert.ok(cmp({ paths: { "/w": { get: op({ responses: { 200: { description: "ok", ...json(wide) } } }) } } }, {}).findings.length >= 1);
}

// ── Swagger 2.0 ──
{
  const swagger = (o) => JSON.stringify({ swagger: "2.0", info: { title: "T", version: "1" }, paths: {}, ...o }, null, 2);
  const cmp2 = (a, b) => B.compareOpenApi("swagger.json", "swagger.json", swagger(a), swagger(b));
  const pet = (...props) => ({ type: "object", required: ["name"], properties: Object.fromEntries(props.map((p) => [p, { type: "string" }])) });
  const api = (def, extra = {}) => ({
    paths: {
      "/pets/{id}": {
        get: { parameters: [{ name: "id", in: "path", required: true, type: "string" }, { name: "limit", in: "query", type: "integer", enum: [1, 2, 3] }], responses: { 200: { description: "ok", schema: { $ref: "#/definitions/Pet" } } } },
        put: { parameters: [{ name: "body", in: "body", required: true, schema: { $ref: "#/definitions/Pet" } }], responses: { 204: { description: "ok" } } },
      },
    },
    definitions: { Pet: def },
    ...extra,
  });
  assert.deepEqual(kinds(cmp2(api(pet("name", "tag")), api(pet("name", "tag")))), []);
  // The definition is used by a request and a response: a property removed breaks the response; the request just stops taking it.
  assert.deepEqual(kinds(cmp2(api(pet("name", "tag")), api(pet("name")))), ["!response-prop-removed", "+request-prop-removed"]);
  // A required property added is asked of every request; the response only gains.
  const added = cmp2(api(pet("name")), api({ ...pet("name", "owner"), required: ["name", "owner"] }));
  assert.deepEqual(kinds(added), ["!prop-required-added", "+prop-added-response"]);
  // A parameter's type is on the parameter, and so are its enum values.
  const changed = api(pet("name"));
  changed.paths["/pets/{id}"].get.parameters[1] = { name: "limit", in: "query", type: "string", enum: [1, 2] };
  assert.deepEqual(kinds(cmp2(api(pet("name")), changed)), ["!param-enum-removed", "!param-type-changed"]);
  // Operations, responses and security work as they do in OpenAPI 3.
  const less = api(pet("name"));
  delete less.paths["/pets/{id}"].put;
  assert.deepEqual(kinds(cmp2(api(pet("name")), less)), ["!op-removed"]);
  assert.deepEqual(kinds(cmp2(api(pet("name")), api(pet("name"), { security: [{ key: [] }] }))), ["!security-added-all"]);
  const noBody = api(pet("name"));
  delete noBody.paths["/pets/{id}"].get.responses["200"].schema;
  assert.deepEqual(kinds(cmp2(api(pet("name")), noBody)), ["!response-body-removed"]);
  // A required body that wasn't a body before.
  const bodyless = api(pet("name"));
  bodyless.paths["/pets/{id}"].put.parameters = [];
  assert.deepEqual(kinds(cmp2(bodyless, api(pet("name")))), ["!body-required-added"]);
  // `swagger: 2.0` written as a number in YAML is read as Swagger too.
  const y = B.compareOpenApi("swagger.yaml", "swagger.yaml", "swagger: 2.0\npaths:\n  /a:\n    get:\n      responses:\n        '200': {description: ok}\n", "swagger: 2.0\npaths: {}\n");
  assert.deepEqual(kinds(y), ["!op-removed"]);
}

// ── OpenAPI: in YAML, with the lines it was written on ──
const OLD_YAML = `openapi: 3.0.3
info:
  title: Users
  version: '1.0'
paths:
  /users:
    get:
      summary: List
      parameters:
        - name: limit
          in: query
          schema:
            type: integer
        - name: status
          in: query
          schema:
            type: string
            enum: [active, banned, gone]
      responses:
        '200':
          description: ok
          content:
            application/json:
              schema:
                type: array
                items:
                  $ref: '#/components/schemas/User'
  /users/{id}:
    get:
      summary: Get one
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        '200':
          description: ok
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/User'
    delete:
      deprecated: true
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        '204': { description: gone }
components:
  schemas:
    User:
      type: object
      required: [id, email]
      properties:
        id: { type: string }
        email: { type: string }
        role: { type: string, enum: [admin, member] }
`;
const NEW_YAML = `openapi: 3.0.3
info:
  title: Users
  version: '1.1'
paths:
  /users:
    get:
      summary: List
      parameters:
        - name: limit
          in: query
          required: true
          schema:
            type: integer
        - name: status
          in: query
          schema:
            type: string
            enum: [active, banned]
        - name: sort
          in: query
          schema: { type: string }
      responses:
        '200':
          description: ok
          content:
            application/json:
              schema:
                type: array
                items:
                  $ref: '#/components/schemas/User'
  /users/{id}:
    get:
      summary: Get one
      parameters:
        - name: id
          in: path
          required: true
          schema: { type: string }
      responses:
        '200':
          description: ok
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/User'
  /health:
    get:
      responses:
        '200': { description: ok }
components:
  schemas:
    User:
      type: object
      required: [id, email]
      properties:
        id: { type: integer }
        role: { type: string, enum: [admin, member, guest] }
        created: { type: string }
`;
{
  const r = B.compareOpenApi("openapi.yaml", "openapi.yaml", OLD_YAML, NEW_YAML);
  assert.equal(r.status, "compared");
  const found = r.findings.map((f) => `${f.breaking ? "!" : "+"}${f.kind} ${f.pointer}`);
  assert.deepEqual(found, [
    "!op-removed DELETE /users/{id}",
    "!param-now-required GET /users (query limit)",
    "!param-enum-removed GET /users (query status)",
    "!prop-type-changed GET /users (200) [].id",
    "!prop-enum-added-response GET /users (200) [].role",
    "!response-prop-removed GET /users (200) [].email",
    "!prop-type-changed GET /users/{id} (200) id",
    "!prop-enum-added-response GET /users/{id} (200) role",
    "!response-prop-removed GET /users/{id} (200) email",
    "+op-added GET /health",
    "+param-optional-added GET /users (query sort)",
    "+prop-added-response GET /users (200) [].created",
    "+prop-added-response GET /users/{id} (200) created",
  ]);
  // Lines: in the new file for what is there, in the old file for what was removed.
  const oldLines = OLD_YAML.split("\n");
  const newLines = NEW_YAML.split("\n");
  const at = (list, text) => list.findIndex((l) => l.includes(text)) + 1;
  const by = (kind, pointer) => r.findings.find((f) => f.kind === kind && f.pointer === pointer);
  assert.deepEqual([by("op-removed", "DELETE /users/{id}").line, by("op-removed", "DELETE /users/{id}").lineIn], [at(oldLines, "delete:"), "old"]);
  assert.deepEqual([by("param-optional-added", "GET /users (query sort)").line, by("param-optional-added", "GET /users (query sort)").lineIn], [at(newLines, "- name: sort"), "new"]);
  assert.equal(by("param-now-required", "GET /users (query limit)").line, at(newLines, "- name: limit"));
  assert.equal(by("response-prop-removed", "GET /users/{id} (200) email").line, at(oldLines, "email: { type: string }"));
  assert.equal(by("response-prop-removed", "GET /users/{id} (200) email").lineIn, "old");
  assert.equal(by("op-added", "GET /health").line, at(newLines, "/health:") + 1);
  assert.equal(by("prop-type-changed", "GET /users/{id} (200) id").line, at(newLines, "id: { type: integer }"));

  // The same spec in JSON gives the same findings.
  const asJson = (text) => JSON.stringify(yaml(text));
  const j = B.compareOpenApi("openapi.json", "openapi.json", asJson(OLD_YAML), asJson(NEW_YAML));
  assert.deepEqual(j.findings.map((f) => `${f.breaking ? "!" : "+"}${f.kind} ${f.pointer}`), found);

  // A file that is only added, or only deleted, has nothing to compare.
  assert.equal(B.compareOpenApi("openapi.yaml", null, null, NEW_YAML).status, "added");
  assert.equal(B.compareOpenApi("openapi.yaml", null, OLD_YAML, null).status, "removed");
  assert.deepEqual(B.compareOpenApi("openapi.yaml", null, null, NEW_YAML).findings, []);
  // A file that wasn't a spec before and is now: all new. A file that isn't a spec: skipped.
  assert.equal(B.compareOpenApi("openapi.yaml", "openapi.yaml", "title: not a spec\n", NEW_YAML).status, "added");
  assert.equal(B.compareOpenApi("openapi.yaml", "openapi.yaml", OLD_YAML, "title: not a spec\n").status, "skipped");
  // Anchors make the file unreadable, said in words, never compared as if empty.
  const anchored = NEW_YAML.replace("info:\n  title: Users", "info: &info\n  title: Users");
  const bad = B.compareOpenApi("openapi.yaml", "openapi.yaml", OLD_YAML, anchored);
  assert.equal(bad.status, "unreadable");
  assert.deepEqual(bad.findings, []);
  assert.equal(bad.why.kind, "unreadable-new");
  assert.match(B.noteWords(bad.why), /^Couldn't compare openapi\.yaml: it uses anchors or tags \(line 2\), which Faro doesn't read\.$/);
  const badOld = B.compareOpenApi("openapi.yaml", "openapi.yaml", anchored, NEW_YAML);
  assert.equal(badOld.why.kind, "unreadable-old");
  assert.match(B.noteWords(badOld.why), /the version before this branch uses anchors/);
  assert.equal(B.compareOpenApi("openapi.yaml", "openapi.yaml", OLD_YAML, "paths:\n\t/a: 1\n").why.kind, "unreadable-new");
  // A moved file is read as its old self at the old path.
  const moved = B.compareOpenApi("spec/openapi.yaml", "openapi.yaml", OLD_YAML, NEW_YAML);
  assert.equal(moved.was, "openapi.yaml");
  assert.equal(moved.findings.length, r.findings.length);
}

// ── Time: a spec that takes too long is left unsaid, and a schema used everywhere is read once ──
{
  const wide = (n, change) => ({
    paths: Object.fromEntries(Array.from({ length: n }, (_, i) => [`/p${i}`, { get: op({ responses: { 200: { description: "ok", ...json({ $ref: "#/components/schemas/Shared" }) } } }) }])),
    components: { schemas: { Shared: obj({ id: { type: change ? "integer" : "string" } }) } },
  });
  const late = B.compareOpenApi("openapi.json", "openapi.json", spec(wide(600, false)), spec(wide(600, true)), Date.now() - 1);
  assert.equal(late.status, "skipped");
  assert.deepEqual(late.why, { kind: "skipped-time", d: { file: "openapi.json" } });
  assert.deepEqual(late.findings, []);
  assert.equal(B.noteWords(late.why), "Faro ran out of time before it reached openapi.json.");
  // With time, the same files are compared: one finding for each of the 600 operations that use the schema.
  const done = B.compareOpenApi("openapi.json", "openapi.json", spec(wide(600, false)), spec(wide(600, true)), Date.now() + 60_000);
  assert.equal(done.status, "compared");
  assert.equal(done.findings.length, 200, "the breaking ones are capped, the rest counted");
  assert.equal(done.more, 400);
  assert.equal(B.isSpecName("services/a/openapi.yaml"), true);
  assert.equal(B.isSpecName("api/users.yaml"), false);
  // A secret that a path or a name carries is masked in what the daemon says.
  const key = "sk-" + "ant-api03-" + "abcdefghijklmnopqrstuvwxyz0123456789";
  const raw = B.assemble([B.compareOpenApi("o.yaml", "o.yaml", `openapi: 3.0.0\npaths:\n  /${key}:\n    get:\n      responses:\n        '200': {description: x}\n`, "openapi: 3.0.0\npaths: {}\n")], [{ path: `${key}.yaml`, why: { kind: "skipped-big", d: { file: `${key}.yaml`, mb: 2 } } }], null, "");
  assert.ok(JSON.stringify(raw).includes(key));
  const masked = B.redactView(raw);
  assert.ok(!JSON.stringify(masked).includes(key));
  assert.equal(masked.files[0].findings[0].kind, "op-removed");
  assert.equal(masked.breaking, raw.breaking);
}

// ── GraphQL ──
const gql =(path, before, after) => B.compareGraphql([{ path, was: path, before, after }]);
const gkinds = (rs) => {
  for (const r of rs) assert.notEqual(r.status, "unreadable", JSON.stringify(r.why));
  return rs.flatMap((r) => r.findings.map((f) => `${f.breaking ? "!" : "+"}${f.kind} ${f.pointer}`)).sort();
};
{
  const OLD = `# the schema
"""
The root, with { braces } and "quotes"
"""
schema { query: Query mutation: Mutation }

scalar DateTime @specifiedBy(url: "https://x")

interface Node { id: ID! }

"A user"
type User implements Node & Entity @key(fields: "id") {
  id: ID!
  "the email"
  email: String!
  nickname: String @deprecated(reason: "use name")
  name: String
  posts(first: Int = 10, after: String, filter: PostFilter): [Post!]!
  status: Status!
}

type Post { id: ID! title: String! author: User }

input PostFilter { tag: String  minLikes: Int! = 0  author: ID  ids: [ID!] = [1, 2] }

enum Status { ACTIVE BANNED @deprecated GONE }

union SearchResult = User | Post | Comment
type Comment { id: ID! }

type Query {
  user(id: ID!): User
  users(limit: Int, offset: Int = 0): [User!]!
  search(q: String!): [SearchResult!]!
  legacy: String @deprecated
}
type Mutation { createUser(input: UserInput!): User! }
input UserInput { email: String! name: String }

query GetUser($id: ID!) { user(id: $id) { id ...F } }
fragment F on User { email }
`;
  const NEW = `schema { query: Query mutation: Mutation }
scalar DateTime
interface Node { id: ID! }
type User implements Node {
  id: ID!
  email: String
  name: String!
  posts(first: Int = 20, after: String!, filter: PostFilter, sort: String): [Post!]!
  status: Status!
  bio: String
}
type Post { id: ID! title: String! author: User! }
input PostFilter { tag: String  minLikes: Int  author: ID  ids: [ID!] = [1, 2]  since: String!  until: String }
enum Status { ACTIVE BANNED PENDING }
union SearchResult = User | Post
type Query {
  user(id: ID!, includeDeleted: Boolean!): User
  users(limit: Int): [User]!
  search(q: String!): [SearchResult!]!
}
type Mutation { createUser(input: UserInput!): User! }
input UserInput { email: String! name: String phone: String }
`;
  const rs = gql("schema.graphql", OLD, NEW);
  assert.deepEqual(gkinds(rs), [
    "!gql-arg-now-required User.posts(after:)",
    "!gql-arg-removed Query.users(offset:)",
    "!gql-arg-required-added Query.user(includeDeleted:)",
    "!gql-enum-value-removed Status.GONE",
    "!gql-field-removed Query.legacy",
    "!gql-field-removed User.nickname",
    "!gql-field-type-changed Query.users",
    "!gql-field-type-changed User.email",
    "!gql-input-required-added PostFilter.since",
    "!gql-interface-removed User implements Entity",
    "!gql-type-removed Comment",
    "!gql-union-member-removed SearchResult | Comment",
    "+gql-arg-default-changed User.posts(first:)",
    "+gql-arg-optional-added User.posts(sort:)",
    "+gql-enum-value-added Status.PENDING",
    "+gql-field-added User.bio",
    "+gql-field-type-safe Post.author",
    "+gql-field-type-safe PostFilter.minLikes",
    "+gql-field-type-safe User.name",
    "+gql-input-optional-added PostFilter.until",
    "+gql-input-optional-added UserInput.phone",
  ]);
  const f = (kind, pointer) => rs[0].findings.find((x) => x.kind === kind && x.pointer === pointer);
  // A field that was `@deprecated` before it went says so: softer, and still breaking.
  assert.equal(f("gql-field-removed", "User.nickname").deprecated, true);
  assert.equal(f("gql-field-removed", "User.nickname").words, "Removes User.nickname: queries that ask for it fail. It was deprecated first.");
  assert.equal(f("gql-field-removed", "Query.legacy").deprecated, true);
  assert.equal(f("gql-field-removed", "Query.legacy").breaking, true);
  assert.equal(f("gql-type-removed", "Comment").deprecated, undefined);
  assert.equal(f("gql-enum-value-removed", "Status.GONE").words, "Removes GONE from enum Status: clients that send or expect it break.");
  // Lines: the new file for what is there, the old one for what was removed.
  const oldLines = OLD.split("\n");
  const newLines = NEW.split("\n");
  const at = (list, text) => list.findIndex((l) => l.includes(text)) + 1;
  assert.deepEqual([f("gql-field-removed", "User.nickname").line, f("gql-field-removed", "User.nickname").lineIn], [at(oldLines, "nickname:"), "old"]);
  assert.deepEqual([f("gql-field-type-changed", "User.email").line, f("gql-field-type-changed", "User.email").lineIn], [at(newLines, "email: String"), "new"]);
  assert.equal(f("gql-type-removed", "Comment").line, at(oldLines, "type Comment"));
  assert.equal(f("gql-field-added", "User.bio").line, at(newLines, "bio: String"));
  assert.equal(rs[0].status, "compared");
  // Queries and fragments in the same file are skipped.
  assert.deepEqual(gkinds(gql("q.graphql", "type A { x: Int }\nquery Q { a { x } }\n", "type A { x: Int }\nquery Q { a { x } }\nfragment F on A { x }\n")), []);

  // Types: the same type made stricter or looser, in an output and in an input.
  const t = (out, inp) => gkinds(gql("s.graphql", "type Q { f(a: A1): O1 }\ninput I { x: IN1 }\n".replace("A1", out[0]).replace("O1", out[0]).replace("IN1", inp[0]), "type Q { f(a: A1): O1 }\ninput I { x: IN1 }\n".replace("A1", out[1]).replace("O1", out[1]).replace("IN1", inp[1])));
  assert.deepEqual(t(["String", "String!"], ["String", "String"]), ["!gql-arg-now-required Q.f(a:)", "+gql-field-type-safe Q.f"]);
  assert.deepEqual(t(["String!", "String"], ["String", "String"]), ["!gql-field-type-changed Q.f", "+gql-arg-type-safe Q.f(a:)"]);
  assert.deepEqual(gkinds(gql("s.graphql", "type Q { f: [A!]! }\n", "type Q { f: [A!] }\n")), ["!gql-field-type-changed Q.f"]);
  assert.deepEqual(gkinds(gql("s.graphql", "type Q { f: [A] }\n", "type Q { f: [A]! }\n")), ["+gql-field-type-safe Q.f"]);
  assert.deepEqual(gkinds(gql("s.graphql", "type Q { f: A }\n", "type Q { f: [A] }\n")), ["!gql-field-type-changed Q.f"]);
  assert.deepEqual(gkinds(gql("s.graphql", "type Q { f: A }\n", "type Q { f: B }\n")), ["!gql-field-type-changed Q.f"]);
  assert.deepEqual(gkinds(gql("s.graphql", "input I { x: [A!] }\n", "input I { x: [A] }\n")), ["+gql-field-type-safe I.x"]);
  assert.deepEqual(gkinds(gql("s.graphql", "input I { x: [A] }\n", "input I { x: [A!] }\n")), ["!gql-field-type-changed I.x"]);
  // An input field made required: breaking without a default; with one, clients may still leave it out.
  assert.deepEqual(gkinds(gql("s.graphql", "input I { x: Int }\n", "input I { x: Int! }\n")), ["!gql-input-now-required I.x"]);
  assert.deepEqual(gkinds(gql("s.graphql", "input I { x: Int }\n", "input I { x: Int! = 1 }\n")), ["!gql-field-type-changed I.x"]);
  assert.deepEqual(gkinds(gql("s.graphql", "input I { x: Int }\n", "input I { x: Int, y: Int! = 3 }\n")), ["+gql-input-optional-added I.y"]);
  assert.match(gql("s.graphql", "input I { x: Int }\n", "input I { x: Int! }\n")[0].findings[0].words, /^Makes I\.x required \(it was Int, now Int!\)/);
  // An input field and an argument removed; an argument retyped.
  assert.deepEqual(gkinds(gql("s.graphql", "input I { x: Int y: Int }\n", "input I { x: Int }\n")), ["!gql-input-field-removed I.y"]);
  assert.deepEqual(gkinds(gql("s.graphql", "type Q { f(a: Int): Int }\n", "type Q { f(a: String): Int }\n")), ["!gql-arg-type-changed Q.f(a:)"]);
  assert.deepEqual(gkinds(gql("s.graphql", "type Q { f(a: Int): Int }\n", "type Q { f(a: Int!, b: Int = 1, c: Int!): Int }\n")), ["!gql-arg-now-required Q.f(a:)", "!gql-arg-required-added Q.f(c:)", "+gql-arg-optional-added Q.f(b:)"]);
  // A type that became another kind of type.
  assert.deepEqual(gkinds(gql("s.graphql", "type A { x: Int }\n", "interface A { x: Int }\n")), ["!gql-type-kind-changed A"]);
  // Deprecated on its way out: a field, an argument, an enum value, and one that is newly deprecated.
  assert.deepEqual(gkinds(gql("s.graphql", "type Q { a: Int b: Int }\n", "type Q { a: Int @deprecated(reason: \"x, y\") b: Int }\n")), ["+gql-deprecated Q.a"]);
  assert.equal(gql("s.graphql", "enum E { A B @deprecated }\n", "enum E { A }\n")[0].findings[0].deprecated, true);
  assert.equal(gql("s.graphql", "type Q { f(a: Int @deprecated): Int }\n", "type Q { f: Int }\n")[0].findings[0].deprecated, true);
  assert.equal(gql("s.graphql", "type Q { f: Int }\n", "type Q { }\n")[0].findings[0].deprecated, undefined);

  // Descriptions, strings and comments don't confuse the reader.
  const described = `"""
A "block" # with { brackets } and \\""" nothing
"""
type Q {
  "a field # not a comment"
  f(
    "an arg, with a comma"
    a: String = "x # y"
    """
    block doc
    """
    b: [Int!] = [1, 2]  # trailing comment
  ): Int
  # g: Int
}
`;
  assert.deepEqual(gkinds(gql("s.graphql", described, described)), []);
  assert.deepEqual(gkinds(gql("s.graphql", described, described.replace("b: [Int!] = [1, 2]", "b: [Int!] = [1, 3]"))), ["+gql-arg-default-changed Q.f(b:)"]);
  // The old `implements A, B` syntax and `&`.
  assert.deepEqual(gkinds(gql("s.graphql", "type A implements B, C { x: Int }\ninterface B { x: Int }\ninterface C { x: Int }\n", "type A implements B & C { x: Int }\ninterface B { x: Int }\ninterface C { x: Int }\n")), []);
  assert.deepEqual(gkinds(gql("s.graphql", "type A implements B & C { x: Int }\n", "type A implements B { x: Int }\n")), ["!gql-interface-removed A implements C"]);

  // Files read together as one schema: a type that moved is not removed; one that went from a file that stays is.
  const moved = B.compareGraphql([
    { path: "a.graphql", was: "a.graphql", before: "type A { x: Int }\ntype B { y: Int }\n", after: "type A { x: Int }\n" },
    { path: "b.graphql", was: null, before: null, after: "type B { y: Int }\ntype C { z: Int }\n" },
  ]);
  assert.deepEqual(gkinds(moved), ["+gql-type-added C"]);
  assert.deepEqual(moved.map((r) => [r.path, r.status]), [["a.graphql", "compared"], ["b.graphql", "added"]]);
  assert.equal(moved[1].findings[0].file, "b.graphql");
  // A file that was deleted takes its types with it, and says which file.
  const deleted = B.compareGraphql([{ path: "old.graphql", was: "old.graphql", before: "type Gone { x: Int }\n", after: null }]);
  assert.equal(deleted[0].status, "removed");
  assert.deepEqual(gkinds(deleted), ["!gql-type-removed Gone"]);
  assert.equal(deleted[0].findings[0].file, "old.graphql");
  // `extend type` adds to the type in another file.
  const extended = B.compareGraphql([
    { path: "a.graphql", was: "a.graphql", before: "type Query { a: Int }\n", after: "type Query { a: Int }\n" },
    { path: "b.graphql", was: "b.graphql", before: "extend type Query { b: Int }\n", after: "extend type Query { b: Int c: Int }\n" },
  ]);
  assert.deepEqual(gkinds(extended), ["+gql-field-added Query.c"]);
  // A moved file keeps its types: the path it had is where the old ones were.
  const renamed = B.compareGraphql([{ path: "schema/user.graphql", was: "user.graphql", before: "type U { a: Int b: Int }\n", after: "type U { a: Int }\n" }]);
  assert.deepEqual(gkinds(renamed), ["!gql-field-removed U.b"]);
  assert.equal(renamed[0].was, "user.graphql");
  // A file with only queries has no schema to compare.
  const docs = gql("q.graphql", "query A { a }\n", "query A { a b }\n");
  assert.equal(docs[0].status, "skipped");
  assert.equal(B.noteWords(docs[0].why), "q.graphql has no schema in it, only queries.");
  // ...and next to a schema, a file of queries is left out of the view.
  const mixed = B.compareGraphql([
    { path: "schema.graphql", was: "schema.graphql", before: "type Q { a: Int }\n", after: "type Q { a: Int b: Int }\n" },
    { path: "queries.graphql", was: "queries.graphql", before: "query A { a }\n", after: "query A { a b }\n" },
  ]);
  assert.deepEqual(mixed.map((r) => [r.path, r.status]), [["schema.graphql", "compared"], ["queries.graphql", "skipped"]]);
  assert.equal(B.assemble(mixed, [], null, "").files.length, 1);
  // A file that isn't GraphQL is unreadable, said so, and the others carry a note that a type may have moved there.
  const broken = B.compareGraphql([
    { path: "ok.graphql", was: "ok.graphql", before: "type A { x: Int }\n", after: "type A { x: Int }\n" },
    { path: "bad.graphql", was: "bad.graphql", before: "type B { y: Int }\n", after: "type B { y: " },
  ]);
  assert.equal(broken[1].status, "unreadable");
  assert.equal(broken[1].why.kind, "unreadable-new");
  assert.match(B.noteWords(broken[1].why), /^Couldn't compare bad\.graphql: it isn't well formed/);
  assert.deepEqual(broken[0].notes, [{ kind: "bundle-partial", d: { n: 1 } }]);
  assert.equal(gql("x.graphql", "type A { x: Int }", "type A { x: Int } }")[0].status, "unreadable");
}

// ── Protobuf ──
const proto = (path, before, after) => B.compareProto([{ path, was: path, before, after }]);
const pkinds = (rs) => {
  for (const r of rs) assert.notEqual(r.status, "unreadable", JSON.stringify(r.why));
  return rs.flatMap((r) => r.findings.map((f) => `${f.breaking ? "!" : "+"}${f.kind} ${f.pointer}`)).sort();
};
{
  const OLD = `syntax = "proto3";
package users.v1;

import "google/protobuf/timestamp.proto";
option go_package = "x/y";
option (custom.opt) = { a: 1 b: "x;y" };

// A user
message User {
  reserved 9, 10 to 12;
  reserved "legacy";
  string id = 1;
  string email = 3;
  int32 age = 4;
  string nick = 5;
  repeated string tags = 6;
  Address address = 7 [deprecated = true];
  map<string, Address> places = 8;
  oneof contact {
    string phone = 13;
    string fax = 14;
  }
  message Address { string street = 1; string zip = 2; }
  enum Kind { KIND_UNSPECIFIED = 0; HUMAN = 1; BOT = 2; ALIEN = 3; reserved 9; }
  Kind kind = 15;
  string removed_reserved = 16;
  string removed_plain = 17;
  /* a block
     comment */
  string moved = 20;
}

message Gone { int32 x = 1; }
message Used { int32 y = 1; }
message Holder { Used used = 1; }

enum Status { STATUS_UNSPECIFIED = 0; ACTIVE = 1; BANNED = 2; OLD = 3; }

service UserService {
  rpc GetUser (GetUserRequest) returns (User);
  rpc ListUsers (ListRequest) returns (stream User) { option deprecated = true; }
  rpc DeleteUser (GetUserRequest) returns (Empty);
  rpc Watch (stream GetUserRequest) returns (stream User);
}
message GetUserRequest { string id = 1; }
message ListRequest { int32 page = 1; }
message Empty {}
`;
  const NEW = `syntax = "proto3";
package users.v1;

message User {
  reserved 9, 10 to 12, 16;
  string id = 1;
  string mail = 3;
  string age = 4;
  int64 nick = 5;
  string tags = 6;
  Address address = 7;
  map<string, Address> places = 8;
  oneof contact {
    string phone = 13;
  }
  string fax = 14;
  message Address { string street = 1; string zip = 2; string country = 3; }
  enum Kind { KIND_UNSPECIFIED = 0; HUMAN = 1; BOT = 5; reserved 3; }
  Kind kind = 15;
  string created = 18;
  string newcomer = 4000;
  string moved_again = 21;
}

message Holder { Used used = 1; }

enum Status { STATUS_UNSPECIFIED = 0; ACTIVE = 1; BLOCKED = 2; }

service UserService {
  rpc GetUser (GetUserRequest) returns (UserReply);
  rpc ListUsers (ListRequest) returns (User);
  rpc Watch (GetUserRequest) returns (stream User);
  rpc Create (GetUserRequest) returns (User);
}
message UserReply { string id = 1; }
message GetUserRequest { string id = 1; }
message ListRequest { int32 page = 1; }
message Empty {}
`;
  const rs = proto("users.proto", OLD, NEW);
  assert.deepEqual(pkinds(rs), [
    "!proto-enum-number-changed users.v1.User.Kind.BOT = 5",
    "!proto-enum-value-removed users.v1.Status.OLD = 3",
    "!proto-enum-value-renamed users.v1.Status.BANNED = 2",
    "!proto-field-cardinality users.v1.User.tags = 6",
    "!proto-field-oneof users.v1.User.fax = 14",
    "!proto-field-removed users.v1.User.moved = 20",
    "!proto-field-removed users.v1.User.removed_plain = 17",
    "!proto-field-renamed users.v1.User.mail = 3",
    "!proto-field-retyped users.v1.User.age = 4",
    "!proto-field-retyped users.v1.User.nick = 5",
    "!proto-message-removed-used users.v1.Used",
    "!proto-rpc-removed users.v1.UserService.DeleteUser",
    "!proto-rpc-response-changed users.v1.UserService.GetUser",
    "!proto-rpc-stream-request users.v1.UserService.Watch",
    "!proto-rpc-stream-response users.v1.UserService.ListUsers",
    "+proto-added users.v1.User.Address.country = 3",
    "+proto-added users.v1.User.created = 18",
    "+proto-added users.v1.User.moved_again = 21",
    "+proto-added users.v1.User.newcomer = 4000",
    "+proto-added users.v1.UserService.Create",
    "+proto-added users.v1.UserReply",
    "+proto-message-removed users.v1.Gone",
    "+proto-removed-reserved users.v1.User.Kind.ALIEN = 3",
    "+proto-removed-reserved users.v1.User.removed_reserved = 16",
  ].sort());
  const f = (kind, pointer) => rs[0].findings.find((x) => x.kind === kind && x.pointer === pointer);
  assert.equal(f("proto-field-removed", "users.v1.User.removed_plain = 17").words, "Removes users.v1.User.removed_plain = 17 without reserving number 17: the number can be reused, and old clients would read the new field as this one.");
  assert.equal(f("proto-message-removed-used", "users.v1.Used").words, "Removes users.v1.Used, but it is still named in users.v1.Holder.used: it won't compile or decode.");
  assert.equal(f("proto-rpc-removed", "users.v1.UserService.DeleteUser").words, "Removes rpc users.v1.UserService.DeleteUser: clients calling it get UNIMPLEMENTED.");
  // Lines: the new file for what is there, the old one for what was removed.
  const oldLines = OLD.split("\n");
  const newLines = NEW.split("\n");
  const at = (list, text) => list.findIndex((l) => l.includes(text)) + 1;
  assert.deepEqual([f("proto-field-removed", "users.v1.User.removed_plain = 17").line, f("proto-field-removed", "users.v1.User.removed_plain = 17").lineIn], [at(oldLines, "removed_plain"), "old"]);
  assert.deepEqual([f("proto-field-retyped", "users.v1.User.age = 4").line, f("proto-field-retyped", "users.v1.User.age = 4").lineIn], [at(newLines, "string age = 4"), "new"]);
  assert.equal(f("proto-rpc-removed", "users.v1.UserService.DeleteUser").line, at(oldLines, "rpc DeleteUser"));

  // A number reused with another type and name; the type alone; a type the wire format still reads.
  assert.deepEqual(pkinds(proto("a.proto", "message A { string x = 1; }", "message A { int32 y = 1; }")), ["!proto-number-reused A.y = 1"]);
  assert.match(proto("a.proto", "message A { string x = 1; }", "message A { int32 y = 1; }")[0].findings[0].words, /^Reuses number 1 of A for y \(int32\); it was x \(string\)/);
  assert.deepEqual(pkinds(proto("a.proto", "message A { string x = 1; }", "message A { int32 x = 1; }")), ["!proto-field-retyped A.x = 1"]);
  const compat = proto("a.proto", "message A { int32 x = 1; }", "message A { int64 x = 1; }");
  assert.deepEqual(pkinds(compat), ["!proto-field-retyped-compat A.x = 1"]);
  assert.equal(compat[0].findings[0].breaking, true);
  assert.match(compat[0].findings[0].words, /the wire format still decodes/);
  // A field that kept its name and type at another number is renumbered, not just removed.
  assert.deepEqual(pkinds(proto("a.proto", "message A { string x = 1; }", "message A { string x = 2; }")), ["!proto-field-renumbered A.x = 1"]);
  // Removed with its number reserved is fine; reserving only the name is not; ranges and `max` count.
  assert.deepEqual(pkinds(proto("a.proto", "message A { string x = 1; string y = 2; }", "message A { reserved 1 to 3; }")), ["+proto-removed-reserved A.x = 1", "+proto-removed-reserved A.y = 2"]);
  assert.deepEqual(pkinds(proto("a.proto", "message A { string x = 5; }", "message A { reserved 4 to max; }")), ["+proto-removed-reserved A.x = 5"]);
  assert.deepEqual(pkinds(proto("a.proto", "message A { string x = 1; }", 'message A { reserved "x"; }')), ["!proto-field-removed A.x = 1"]);
  // Nested messages and enums are named by their outer ones.
  assert.deepEqual(pkinds(proto("a.proto", "package p; message O { message I { message D { int32 a = 1; } } enum E { Z = 0; Y = 1; } }", "package p; message O { message I { message D { } } enum E { Z = 0; } }")), ["!proto-enum-value-removed p.O.E.Y = 1", "!proto-field-removed p.O.I.D.a = 1"]);
  // Singular and repeated; a oneof.
  assert.deepEqual(pkinds(proto("a.proto", "message A { oneof o { string a = 1; string b = 2; } }", "message A { oneof o { string a = 1; } string b = 2; }")), ["!proto-field-oneof A.b = 2"]);
  assert.deepEqual(pkinds(proto("a.proto", "message A { string a = 1; }", "message A { oneof o { string a = 1; } }")), ["!proto-field-oneof A.a = 1"]);
  // proto2: labels, `required`, groups, extensions.
  const two = (body) => `syntax = "proto2";\nmessage A {\n  extensions 100 to 199;\n  optional string a = 1;\n${body}\n  optional group Result = 9 { optional string url = 1; }\n}\nextend A { optional int32 ext = 100; }\n`;
  assert.deepEqual(pkinds(proto("a.proto", two(""), two("  required string b = 2;"))), ["!proto-required-added A.b = 2"]);
  assert.deepEqual(pkinds(proto("a.proto", two(""), two("  optional string b = 2;"))), ["+proto-added A.b = 2"]);
  assert.deepEqual(pkinds(proto("a.proto", two(""), two(""))), []);
  // A type written by its short name or its full name is the same type; one written from the root too.
  assert.deepEqual(pkinds(proto("a.proto", "package p; message A { B b = 1; } message B {}", "package p; message A { p.B b = 1; } message B {}")), []);
  assert.deepEqual(pkinds(proto("a.proto", "package p; message A { B b = 1; } message B {}", "package p; message A { .p.B b = 1; } message B {}")), []);
  assert.deepEqual(pkinds(proto("a.proto", "package p; message A { B b = 1; } message B {} message C {}", "package p; message A { C b = 1; } message B {} message C {}")), ["!proto-field-retyped p.A.b = 1"]);
  // A type from a file that isn't among the changed ones can't be resolved: the same name written two ways is not a change.
  assert.deepEqual(pkinds(proto("a.proto", "message A { common.Money m = 1; }", "message A { Money m = 1; }")), []);
  // Maps.
  assert.deepEqual(pkinds(proto("a.proto", "message A { map<string, int32> m = 1; }", "message A { map<string, string> m = 1; }")), ["!proto-field-retyped A.m = 1"]);
  // Enums: the number changed, renamed, removed with and without its number reserved.
  assert.deepEqual(pkinds(proto("a.proto", "enum E { Z = 0; A = 1; }", "enum E { Z = 0; A = 2; }")), ["!proto-enum-number-changed E.A = 2"]);
  assert.deepEqual(pkinds(proto("a.proto", "enum E { Z = 0; A = 1; }", "enum E { Z = 0; reserved 1; }")), ["+proto-removed-reserved E.A = 1"]);
  assert.deepEqual(pkinds(proto("a.proto", "enum E { Z = 0; A = 1; }", 'enum E { Z = 0; reserved "A"; }')), ["+proto-removed-reserved E.A = 1"]);
  assert.deepEqual(pkinds(proto("a.proto", "enum E { option allow_alias = true; Z = 0; A = 1; B = 1 [deprecated = true]; }", "enum E { option allow_alias = true; Z = 0; A = 1; B = 1; }")), []);
  // Services: an rpc removed, its types changed, a stream turned on; options with braces are read past.
  const svc = (rpcs) => `service S {\n${rpcs}\n}\nmessage Q {}\nmessage P {}\nmessage R {}\n`;
  assert.deepEqual(pkinds(proto("a.proto", svc("rpc A (Q) returns (P);\nrpc B (Q) returns (P) { option (google.api.http) = { get: \"/b\" }; }"), svc("rpc A (R) returns (P);"))), ["!proto-rpc-removed S.B", "!proto-rpc-request-changed S.A"]);
  assert.deepEqual(pkinds(proto("a.proto", "service S { rpc A (Q) returns (P); }", "service T { rpc A (Q) returns (P); }")), ["!proto-rpc-removed S.A", "+proto-added T"]);
  // A message removed: still named, or nothing names it any more.
  assert.deepEqual(pkinds(proto("a.proto", "message A { B b = 1; } message B {}", "message A { B b = 1; }")), ["!proto-message-removed-used B"]);
  assert.deepEqual(pkinds(proto("a.proto", "message A { B b = 1; } message B {}", "message A { }")), ["!proto-field-removed A.b = 1", "+proto-message-removed B"]);
  // Files read together: a message that moved to another file of the same package is not removed.
  const moved = B.compareProto([
    { path: "a.proto", was: "a.proto", before: "package p; message A { int32 x = 1; } message B { int32 y = 1; }", after: "package p; message A { int32 x = 1; }" },
    { path: "b.proto", was: null, before: null, after: "package p; message B { int32 y = 1; }" },
  ]);
  assert.deepEqual(pkinds(moved), []);
  assert.deepEqual(moved.map((r) => [r.path, r.status]), [["a.proto", "compared"], ["b.proto", "added"]]);
  // A package change is one finding that says what it does, and the messages are still compared under the new name.
  const repackaged = proto("a.proto", "package p.v1; message A { int32 x = 1; int32 y = 2; }", "package p.v2; message A { int32 x = 1; }");
  assert.deepEqual(pkinds(repackaged), ["!proto-field-removed p.v2.A.y = 2", "!proto-package-changed package p.v2"]);
  assert.match(repackaged[0].findings.find((x) => x.kind === "proto-package-changed").words, /^Changes the package of a\.proto from p\.v1 to p\.v2: every rpc path/);
  // A file that was deleted.
  const gone = B.compareProto([{ path: "old.proto", was: "old.proto", before: "message G { int32 x = 1; }", after: null }]);
  assert.equal(gone[0].status, "removed");
  assert.deepEqual(pkinds(gone), ["+proto-message-removed G"]);
  // A file that can't be read.
  const bad = proto("a.proto", "message A { int32 x = 1; }", "message A { int32 x = ; }");
  assert.equal(bad[0].status, "unreadable");
  assert.match(B.noteWords(bad[0].why), /^Couldn't compare a\.proto: it isn't well formed: expected a number \(line 1\)\.$/);
  assert.equal(proto("a.proto", "message A { int32 x = 1; int32 y = 1; }", "message A { int32 x = 1; }")[0].status, "unreadable");
  assert.equal(proto("a.proto", "message A {", "message A { }")[0].status, "unreadable");
  assert.equal(proto("a.proto", "/* never closed", "message A { }")[0].status, "unreadable");
}

// ── Which files are contracts, and the words around them ──
{
  for (const p of ["openapi.yaml", "openapi.json", "openapi.yml", "openapi-v2.yaml", "OpenAPI.YAML", "api/openapi.yaml", "swagger.json", "swagger-ui.yaml", "users.openapi.yaml", "users.openapi.json", "docs/users.openapi.yml"]) assert.deepEqual(B.contractKind(p), { format: "openapi", sniff: true }, p);
  for (const p of ["api/users.yaml", "spec/v1/users.json", "services/a/api/spec.yml", "docs/api/ref.yaml", "api\\users.yaml"]) assert.deepEqual(B.contractKind(p), { format: "openapi", sniff: true }, p);
  for (const p of ["schema.graphql", "a/b/types.gql", "Schema.GraphQL"]) assert.deepEqual(B.contractKind(p), { format: "graphql", sniff: false }, p);
  for (const p of ["users.proto", "proto/v1/a.PROTO"]) assert.deepEqual(B.contractKind(p), { format: "proto", sniff: false }, p);
  for (const p of ["package.json", "src/openapi.ts", "docs/readme.md", "config.yaml", "docs/guide.json", "spec.txt", "openapi", "src/api.ts", "apis/a.yaml"]) assert.equal(B.contractKind(p), null, p);
  assert.equal(B.sniffOpenApi("openapi: 3.0.0\ninfo: {}\n"), true);
  assert.equal(B.sniffOpenApi("# c\nswagger: '2.0'\n"), true);
  assert.equal(B.sniffOpenApi('{\n  "openapi": "3.1.0"\n}'), true);
  assert.equal(B.sniffOpenApi('{"swagger":"2.0"}'), true);
  assert.equal(B.sniffOpenApi("title: x\nopenapi_version: 1\n"), false);
  assert.equal(B.sniffOpenApi("  openapi: nested\n"), false);
  assert.equal(B.sniffOpenApi(`${"x: 1\n".repeat(600)}openapi: 3.0.0\n`), false, "only the first 2 KB are looked at");

  // The words of every kind have their Spanish, with the same placeholders; a `where` is said first.
  const ph = (s) => (s.match(/\{\w+\}/g) ?? []).sort();
  for (const [kind, en] of Object.entries(B.PHRASES)) {
    assert.ok(ES[en] && ES[en] !== en, `${kind} has Spanish`);
    assert.deepEqual(ph(ES[en]), ph(en), `placeholders of ${kind}`);
  }
  assert.ok(ES[B.DEPRECATED_TAIL]);
  for (const where of ["query parameter", "path parameter", "request header", "cookie parameter", "form field", "request body", "{code} response"]) {
    assert.ok(ES[where], where);
    assert.deepEqual(ph(ES[where]), ph(where));
  }
  const say = (en, vars) => {
    const s = ES[en] ?? en;
    return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
  };
  const sample = B.compareOpenApi("openapi.json", "openapi.json", spec({ paths: { "/u": { get: op({ responses: { 200: { description: "ok", ...json(obj({ a: { type: "string" } })) } } }) } } }), spec({ paths: { "/u": { get: op({ responses: { 200: { description: "ok", ...json(obj({})) } } }) } } }));
  assert.equal(B.wordsOf(sample.findings[0], say), "Quita a de la respuesta 200 de GET /u: los clientes que la leen no reciben nada.");
  assert.equal(B.wordsOf(sample.findings[0]), "Removes a from the 200 response of GET /u: clients that read it get nothing.");
  assert.equal(sample.findings[0].words, B.wordsOf(sample.findings[0]));
  // A phrase that is missing says its kind rather than nothing.
  assert.equal(B.wordsOf({ kind: "nope", d: {} }), "nope");
  assert.equal(B.fill("{a} and {b}", { a: 1 }), "1 and {b}");

  // A view: breaking files first, the counts, the one-line summary and the texts.
  const wrap = (rs, skipped = []) => B.assemble(rs, skipped, "abc", "2026-01-01T00:00:00.000Z");
  const withBreak = B.compareOpenApi("openapi.yaml", "openapi.yaml", OLD_YAML, NEW_YAML);
  const quiet = B.compareOpenApi("b.yaml", "b.yaml", "openapi: 3.0.0\npaths:\n  /a:\n    get:\n      responses:\n        '200': {description: x}\n", "openapi: 3.0.0\npaths:\n  /a:\n    get:\n      responses:\n        '200': {description: x}\n  /b:\n    get:\n      responses:\n        '200': {description: x}\n");
  const view = wrap([quiet, withBreak]);
  assert.deepEqual(view.files.map((f) => f.path), ["openapi.yaml", "b.yaml"]);
  assert.equal(view.breaking, 9);
  assert.equal(view.safe, 5);
  assert.equal(view.changed, 2);
  assert.equal(B.summaryLine(view), "API contract: 9 breaking changes (DELETE /users/{id} removed; GET /users (query limit) now required; GET /users (query status) value removed; and 6 more)");
  assert.equal(B.summaryLine(wrap([quiet])), "API contract: no breaking changes in b.yaml");
  assert.equal(B.summaryLine(wrap([])), null);
  assert.equal(B.summaryLine(B.emptyView("")), null);
  const unreadable = B.compareOpenApi("x.yaml", "x.yaml", "a: 1\n", "a: &x 1\n");
  assert.equal(B.summaryLine(wrap([unreadable])), "API contract: couldn't compare x.yaml");
  assert.equal(B.summaryLine(wrap([quiet, unreadable])), "API contract: no breaking changes in b.yaml; couldn't compare x.yaml");
  const two = B.compareOpenApi("o.yaml", "o.yaml", "openapi: 3.0.0\npaths:\n  /a:\n    get:\n      responses:\n        '200': {description: x}\n", "openapi: 3.0.0\npaths: {}\n");
  assert.equal(B.summaryLine(wrap([two])), "API contract: 1 breaking change (GET /a removed)");
  assert.equal(B.briefOf({ kind: "gql-field-removed", pointer: "User.email" }), "User.email removed");

  const text = B.breakingText(view);
  assert.match(text, /^9 changes in the API contract break clients built for the old one:\n\nopenapi\.yaml:\n- Removes DELETE \/users\/\{id\}: clients calling it get 404\. It was deprecated first\. \(line \d+ of the old file\)\n- Makes query parameter limit of GET \/users required/);
  assert.match(text, /\nNot breaking \(5\): Adds GET \/health; Adds optional query parameter sort to GET \/users; /);
  assert.match(text, /Clients outside this repository \(a mobile app, partners, other services\) were built for the old contract/);
  assert.match(text, /a new version of the endpoint or field, a deprecation period before a removal, a new field that is optional/);
  assert.match(text, /say who has to update, and by when\.$/);
  assert.equal(B.breakingText(B.emptyView("")), "No API contract file (OpenAPI or Swagger, GraphQL schema, protobuf) changed on this branch.");
  assert.match(B.breakingText(wrap([quiet])), /^No change in the API contract breaks a client built for the old one\.\n\nNot breaking \(1\): Adds GET \/b\.$/);
  assert.match(B.breakingText(wrap([unreadable])), /x\.yaml: Couldn't compare x\.yaml: it uses anchors or tags/);
  assert.ok(B.breakingText(view, 300).length <= 300 && B.breakingText(view, 300).endsWith("…"));
  assert.equal(B.breakingText(B.onlyPaths(view, ["b.yaml"])).startsWith("No change in the API contract breaks"), true);
  assert.equal(B.onlyPaths(view, ["./openapi.yaml"]).files.length, 1);
  assert.equal(B.onlyPaths(view, ["nope.yaml"]).files.length, 0);
  assert.equal(B.onlyPaths(view, undefined), view);
  assert.equal(B.onlyPaths(view, ["spec\\x"]).files.length, 0);
  const tell = B.tellText(view);
  assert.match(tell, /^This branch changes the API contract in ways that break clients built for the old one:\n\nopenapi\.yaml:\n  - Removes DELETE/);
  assert.equal(B.tellText(wrap([quiet])), null);
  assert.equal(B.tellText(B.emptyView("")), null);
  assert.ok(B.signatureOf(view).includes("openapi.yaml\u0000op-removed\u0000DELETE /users/{id}"));
  assert.equal(B.signatureOf(wrap([quiet])), "");
  // Settling: duplicates are one, breaking ones stay when the safe ones are capped.
  const many = Array.from({ length: 150 }, (_, i) => B.finding("f", "op-added", `GET /p${i}`, {}, { breaking: false, line: i }));
  const settled = B.settle([B.finding("f", "op-removed", "GET /x", {}, { breaking: true, line: 1 }), B.finding("f", "op-removed", "GET /x", {}, { breaking: true, line: 1 }), ...many]);
  assert.equal(settled.findings.length, 121);
  assert.equal(settled.findings[0].breaking, true);
  assert.equal(settled.more, 30);
}

// ── A repository: contract files change on a branch ──
let git = null;
try {
  execFileSync("git", ["--version"], { stdio: "ignore" });
  git = (cwd, ...args) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).trim();
} catch {
  console.log("breaking: git not installed, repository part skipped");
}
if (git) {
  const S = await load("/server/breaking.ts");
  const T = await load("/server/breaking-tool.ts");
  const made = [];
  const repo = async (name = "faro-breaking-") => {
    const dir = await mkdtemp(join(tmpdir(), name));
    made.push(dir);
    git(dir, "init", "-q", "-b", "main");
    return dir;
  };
  const put = async (dir, rel, body) => {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), body);
  };
  const SCHEMA = "type Query {\n  user(id: ID!): User\n  legacy: String\n}\ntype User {\n  id: ID!\n  email: String!\n}\n";
  const PROTO = 'syntax = "proto3";\npackage users.v1;\nmessage User {\n  string id = 1;\n  string email = 3;\n}\nservice Users { rpc Get (User) returns (User); }\n';
  try {
    const dir = await repo();
    await put(dir, "openapi.yaml", OLD_YAML);
    await put(dir, "schema.graphql", SCHEMA);
    await put(dir, "proto/users.proto", PROTO);
    await put(dir, "package.json", '{"name": "x"}\n');
    await put(dir, "src/index.ts", "export const x = 1;\n");
    await put(dir, "api/notes.yaml", "title: not a spec\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "checkout", "-q", "-b", "feature");

    // Nothing changed: nothing to say.
    S.resetBreaking();
    const none = await S.readBreaking(dir);
    assert.equal(none.changed, 0);
    assert.deepEqual(none.files, []);
    assert.equal(none.base.length, 40);
    assert.equal(S.latestBreaking(dir), null);
    assert.equal(await S.breakingEvidence(dir), null);
    assert.equal(B.breakingText(none), "No API contract file (OpenAPI or Swagger, GraphQL schema, protobuf) changed on this branch.");

    // The agent changes the spec and commits.
    await put(dir, "openapi.yaml", NEW_YAML);
    await put(dir, "src/index.ts", "export const x = 2;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "change the API");
    const view = await S.readBreaking(dir);
    assert.equal(view.changed, 1);
    // What the daemon sends fits the contract the screens read it with.
    C.breakingRead.output.parse(view);
    assert.deepEqual(view.files.map((f) => f.path), ["openapi.yaml"]);
    assert.equal(view.files[0].status, "compared");
    assert.equal(view.breaking, 9);
    assert.ok(view.files[0].findings.some((f) => f.words === "Removes DELETE /users/{id}: clients calling it get 404. It was deprecated first."));
    assert.equal(view.base, git(dir, "merge-base", "HEAD", "main"));

    // The same answer again is the one that was kept; a change to the file reads it again.
    assert.equal(await S.readBreaking(dir), view);
    assert.equal(S.latestBreaking(dir).breaking, 9);
    assert.deepEqual(S.latestBreaking(dir).files, ["openapi.yaml"]);
    assert.equal(S.latestBreaking(dir).line, B.summaryLine(view));
    assert.match(S.latestBreaking(dir).line, /^API contract: 9 breaking changes \(DELETE \/users\/\{id\} removed; /);
    assert.equal(await S.breakingEvidence(dir), S.latestBreaking(dir).line);
    assert.equal(typeof S.latestBreaking(dir).state, "string");
    await put(dir, "openapi.yaml", NEW_YAML.replace("version: '1.1'", "version: '1.2'") + "# edited\n");
    const again = await S.readBreaking(dir);
    assert.notEqual(again, view);
    assert.equal(again.breaking, 9);
    assert.equal((await S.readBreaking(dir, { fresh: true })).breaking, 9);

    // An uncommitted change counts, and so does a file nobody has added yet, in a folder that isn't tracked either.
    await put(dir, "schema.graphql", SCHEMA.replace("  legacy: String\n", "").replace("email: String!", "email: String"));
    await put(dir, "docs/api/orders.yaml", "openapi: 3.0.0\ninfo: {title: o, version: '1'}\npaths: {}\n");
    await put(dir, "api/notes.yaml", "title: still not a spec\n");
    await put(dir, "src/extra.ts", "export const y = 1;\n");
    const more = await S.readBreaking(dir);
    assert.deepEqual(more.files.map((f) => [f.path, f.format, f.status]).sort(), [["docs/api/orders.yaml", "openapi", "added"], ["openapi.yaml", "openapi", "compared"], ["schema.graphql", "graphql", "compared"]]);
    assert.deepEqual(more.files.find((f) => f.path === "schema.graphql").findings.map((f) => `${f.breaking ? "!" : "+"}${f.kind} ${f.pointer}`).sort(), ["!gql-field-removed Query.legacy", "!gql-field-type-changed User.email"]);
    assert.equal(more.files.find((f) => f.path === "docs/api/orders.yaml").why.kind, "status-added");
    C.breakingRead.output.parse(more);
    assert.equal(more.breaking, 11);
    // The files with breaking changes come first.
    assert.deepEqual(more.files.map((f) => f.path), ["openapi.yaml", "schema.graphql", "docs/api/orders.yaml"]);

    // The agent tool: the same answer as text. `paths` narrows it; the setting turns it off; a plain folder has nothing.
    const tool = T.breakingTool({ enabled: async () => true });
    assert.equal(tool.name, "faro_contract_changes");
    const out = await tool.execute({}, { agent: { cwd: dir } });
    assert.equal(out.isError, undefined);
    assert.match(out.text, /^11 changes in the API contract break clients built for the old one:\n\nopenapi\.yaml:\n- Removes DELETE \/users\/\{id\}/);
      assert.match(out.text, /\nschema\.graphql:\n- Removes Query\.legacy: queries that ask for it fail\. \(line 3 of the old file\)\n- Changes the type of User\.email from String! to String/);
    assert.match(out.text, /Keep the old shape working where you can/);
    const narrow = await tool.execute({ paths: ["schema.graphql"] }, { agent: { cwd: dir } });
    assert.match(narrow.text, /^2 changes in the API contract break clients built for the old one:\n\nschema\.graphql:\n/);
    assert.ok(!narrow.text.includes("openapi.yaml"));
    const off = await T.breakingTool({ enabled: async () => false }).execute({}, { agent: { cwd: dir } });
    assert.match(off.text, /turned off/);
    const plain = await mkdtemp(join(tmpdir(), "faro-breaking-plain-"));
    made.push(plain);
    assert.equal((await tool.execute({}, { agent: { cwd: plain } })).text, "No API contract file (OpenAPI or Swagger, GraphQL schema, protobuf) changed on this branch.");
    assert.equal((await S.readBreaking(plain)).changed, 0);
    assert.equal((await S.readBreaking("relative/folder")).changed, 0);
    // A secret that ends up in a finding's text is masked in what the agent reads.
    const key = "sk-" + "ant-api03-" + "abcdefghijklmnopqrstuvwxyz0123456789";
    const leaky = await T.breakingTool({ enabled: async () => true, read: async () => B.assemble([B.compareOpenApi("o.yaml", "o.yaml", `openapi: 3.0.0\npaths:\n  /${key}:\n    get:\n      responses:\n        '200': {description: x}\n`, "openapi: 3.0.0\npaths: {}\n")], [], null, "") }).execute({}, { agent: { cwd: dir } });
    assert.ok(!leaky.text.includes(key));

    // The registration: who gets the tool, and "Tell the agent" once for each list.
    const handlers = new Map();
    const wire = T.registerBreaking({ handle: (rpc, fn) => handlers.set(rpc.name, fn) }, { values: async () => ({ breakingTool: true }) });
    assert.deepEqual([...handlers.keys()].sort(), ["faro.breaking.read", "faro.breaking.tell"]);
    assert.equal(wire.tools()[0].name, "faro_contract_changes");
    assert.equal(await wire.wants({ cwd: dir, role: undefined, kind: null }), true);
    assert.equal(await wire.wants({ cwd: dir, role: undefined, kind: "explore" }), false);
    assert.equal(await wire.wants({ cwd: dir, role: "critic", kind: null }), false);
    assert.equal(await wire.wants({ cwd: plain, role: undefined, kind: null }), false);
    assert.equal(await wire.wants({ cwd: "relative", role: undefined, kind: null }), false);
    assert.equal(await wire.wants({ cwd: "", role: undefined, kind: null }), false);
    const read = await handlers.get("faro.breaking.read")({ cwd: dir });
    assert.equal(read.breaking, 11);
    assert.equal((await handlers.get("faro.breaking.read")({ cwd: dir, fresh: true })).breaking, 11);

    const agents = new Map();
    const fake = (id, status) => {
      const meta = {};
      const sent = [];
      agents.set(id, { meta, sent, status });
      return { meta, sent };
    };
    const paseo = {
      agents: {
        ref: (id) => ({
          refresh: async () => undefined,
          current: () => (agents.has(id) ? { status: agents.get(id).status, metadata: agents.get(id).meta } : null),
          send: async (text) => void agents.get(id).sent.push(text),
          setMetadata: async (patch) => void Object.assign(agents.get(id).meta, patch),
        }),
      },
    };
    const tellRpc = handlers.get("faro.breaking.tell");
    const idle = fake("lead", "idle");
    const first = await tellRpc({ cwd: dir, agentId: "lead" }, { paseo });
    assert.deepEqual(first, { ok: true, queued: false, message: "Sent to the agent." });
    assert.equal(idle.sent.length, 1);
    assert.match(idle.sent[0], /^This branch changes the API contract in ways that break clients built for the old one:/);
    assert.match(idle.sent[0], /say who has to update/);
    assert.ok(typeof idle.meta["faro.breaking.told"] === "string");
    // The same list is not sent twice; a new one is.
    assert.deepEqual(await tellRpc({ cwd: dir, agentId: "lead" }, { paseo }), { ok: true, queued: false, message: "The agent already has this list." });
    assert.equal(idle.sent.length, 1);
    await put(dir, "schema.graphql", SCHEMA.replace("  legacy: String\n", "").replace("email: String!", "email: String").replace("type User {", "type User {\n  bio: String"));
    assert.equal((await tellRpc({ cwd: dir, agentId: "lead" }, { paseo })).message, "The agent already has this list.", "a safe change doesn't make a new list");
    await put(dir, "schema.graphql", SCHEMA.replace("  legacy: String\n", "").replace("email: String!", "").replace("  user(id: ID!): User\n", ""));
    assert.equal((await tellRpc({ cwd: dir, agentId: "lead" }, { paseo })).message, "Sent to the agent.");
    assert.equal(idle.sent.length, 2);
    // A working agent gets it at the end of its turn.
    const busy = fake("busy", "running");
    const queued = await tellRpc({ cwd: dir, agentId: "busy" }, { paseo });
    assert.equal(queued.ok, true);
    assert.equal(queued.queued, true);
    assert.equal(queued.message, "Queued for when the turn ends.");
    assert.equal(busy.sent.length, 0);
    assert.equal((await tellRpc({ cwd: dir, agentId: "gone" }, { paseo })).message, "That agent is gone.");
    // Nothing to say when nothing breaks.
    const calm = await repo("faro-breaking-calm-");
    await put(calm, "openapi.yaml", "openapi: 3.0.0\npaths: {}\n");
    git(calm, "add", "-A");
    git(calm, "commit", "-q", "-m", "base");
    git(calm, "checkout", "-q", "-b", "feature");
    await put(calm, "openapi.yaml", "openapi: 3.0.0\npaths:\n  /a:\n    get:\n      responses:\n        '200': {description: x}\n");
    fake("calm", "idle");
    assert.deepEqual(await tellRpc({ cwd: calm, agentId: "calm" }, { paseo }), { ok: false, message: "Nothing to send: no change breaks a client.", queued: false });
    const calmView = await S.readBreaking(calm);
    assert.equal(calmView.breaking, 0);
    assert.equal(calmView.safe, 1);
    assert.equal(await S.breakingEvidence(calm), "API contract: no breaking changes in openapi.yaml");
  } finally {
    for (const dir of made) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }

  // A file that moved is followed; a file in a folder of the project, not the repository's top; a file YAML can't read; one too big.
  const made2 = [];
  try {
    const dir = await mkdtemp(join(tmpdir(), "faro-breaking2-"));
    made2.push(dir);
    git(dir, "init", "-q", "-b", "main");
    await put(dir, "services/users/openapi.yaml", OLD_YAML);
    await put(dir, "services/users/proto/users.proto", PROTO);
    await put(dir, "services/users/swagger.yaml", "swagger: '2.0'\npaths: {}\n");
    await put(dir, "services/other/openapi.yaml", OLD_YAML);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "checkout", "-q", "-b", "feature");
    const project = join(dir, "services", "users");
    // The spec moves into api/ with a few edits; the proto file is renamed and loses a field; the swagger file gets anchors.
    git(dir, "mv", "services/users/openapi.yaml", "services/users/api-v1.openapi.yaml");
    await put(project, "api-v1.openapi.yaml", NEW_YAML);
    git(dir, "mv", "services/users/proto/users.proto", "services/users/proto/accounts.proto");
    await put(project, "proto/accounts.proto", PROTO.replace("  string email = 3;\n", ""));
    await put(project, "swagger.yaml", "swagger: '2.0'\ndefaults: &d {a: 1}\npaths: {}\n");
    // A change in a sibling project is not this one's.
    await put(dir, "services/other/openapi.yaml", OLD_YAML.replace("  /users/{id}:", "  /people/{id}:"));
    // Too big to read: 2.1 MB of comments.
    await put(project, "big/openapi.yaml", `openapi: 3.0.0\npaths: {}\n${"# padding padding padding padding padding\n".repeat(55_000)}`);
    // A big file that is only under `spec/` and isn't a spec is nobody's business: it isn't mentioned at all.
    await put(project, "spec/fixtures/huge.json", `{"data": "${"x".repeat(2_300_000)}"}`);
    await put(project, "spec/fixtures/small.json", '{"data": 1}');
    S.resetBreaking();
    const view = await S.readBreaking(project);
    C.breakingRead.output.parse(view);
    const byPath = Object.fromEntries(view.files.map((f) => [f.path, f]));
    assert.deepEqual(Object.keys(byPath).sort(), ["api-v1.openapi.yaml", "proto/accounts.proto", "swagger.yaml"]);
    assert.equal(byPath["api-v1.openapi.yaml"].was, "openapi.yaml");
    assert.equal(byPath["api-v1.openapi.yaml"].status, "compared");
    assert.equal(byPath["api-v1.openapi.yaml"].findings.filter((f) => f.breaking).length, 9);
    assert.equal(byPath["proto/accounts.proto"].was, "proto/users.proto");
    assert.deepEqual(byPath["proto/accounts.proto"].findings.map((f) => `${f.kind} ${f.pointer}`), ["proto-field-removed users.v1.User.email = 3"]);
    assert.equal(byPath["swagger.yaml"].status, "unreadable");
    assert.equal(byPath["swagger.yaml"].why.kind, "unreadable-new");
    assert.deepEqual(view.skipped.map((s) => [s.path, s.why.kind]), [["big/openapi.yaml", "skipped-big"]]);
    assert.equal(B.noteWords(view.skipped[0].why), "big/openapi.yaml is bigger than 2 MB, so it was not compared.");
    assert.equal(view.changed, 4);
    assert.equal(view.breaking, 10);
    const text = B.breakingText(view);
    assert.match(text, /swagger\.yaml: Couldn't compare swagger\.yaml: it uses anchors or tags/);
    assert.match(text, /big\/openapi\.yaml is bigger than 2 MB/);
    assert.match(text, /api-v1\.openapi\.yaml \(was openapi\.yaml\):/);
    // At the repository's top, the sibling's change counts too.
    const top = await S.readBreaking(dir, { fresh: true });
    assert.ok(top.files.some((f) => f.path === "services/other/openapi.yaml"));
    // A deleted contract file: nothing is guessed about what clients lose.
    git(dir, "rm", "-q", "-f", "services/users/swagger.yaml");
    const deleted = await S.readBreaking(project, { fresh: true });
    const del = deleted.files.find((f) => f.path === "swagger.yaml");
    assert.equal(del.status, "removed");
    assert.equal(B.noteWords(del.why), "The file was deleted: Faro can't tell what clients lose.");
  } finally {
    for (const dir of made2) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }

  // No default branch to fork from: the branch is compared with its last commit. No commit yet: every contract file is new.
  const made3 = [];
  try {
    const dir = await mkdtemp(join(tmpdir(), "faro-breaking3-"));
    made3.push(dir);
    git(dir, "init", "-q", "-b", "trunk");
    S.resetBreaking();
    await put(dir, "openapi.yaml", OLD_YAML);
    const fresh = await S.readBreaking(dir);
    assert.deepEqual(fresh.files.map((f) => [f.path, f.status]), [["openapi.yaml", "added"]]);
    assert.equal(fresh.base, null);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "first");
    await put(dir, "openapi.yaml", NEW_YAML);
    const next = await S.readBreaking(dir);
    assert.equal(next.base, null);
    assert.equal(next.breaking, 9);
    assert.equal(next.files[0].status, "compared");
  } finally {
    for (const dir of made3) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }

  // The parsing of what git says changed.
  assert.deepEqual(S.parseNameStatus("M\u0000a.yaml\u0000A\u0000b c.proto\u0000D\u0000d.gql\u0000R097\u0000old.yaml\u0000new.yaml\u0000C100\u0000x\u0000y\u0000T\u0000t.yaml\u0000"), [
    { path: "a.yaml", was: null, status: "M" },
    { path: "b c.proto", was: null, status: "A" },
    { path: "d.gql", was: null, status: "D" },
    { path: "new.yaml", was: "old.yaml", status: "R" },
    { path: "y", was: null, status: "A" },
    { path: "t.yaml", was: null, status: "M" },
  ]);
}
console.log("breaking: ok");
