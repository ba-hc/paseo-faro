import assert from "node:assert/strict";
import test from "node:test";
import { render } from "./src/template.mjs";

test("replaces a simple variable", () => {
  assert.equal(render("Hi {{name}}", { name: "Ada" }), "Hi Ada");
});

test("leaves an unknown variable alone", () => {
  assert.equal(render("Hi {{missing}}", { name: "Ada" }), "Hi {{missing}}");
});

test("trims spaces inside the braces", () => {
  assert.equal(render("Hi {{ name }}", { name: "Ada" }), "Hi Ada");
});

test("escapes HTML in a value", () => {
  assert.equal(render("{{value}}", { value: `<b>&"'` }), "&lt;b&gt;&amp;&quot;&#39;");
});

test("triple braces leave a value unescaped", () => {
  assert.equal(render("{{{value}}}", { value: "<b>ok</b>" }), "<b>ok</b>");
});

test("an empty template stays empty", () => {
  assert.equal(render("", {}), "");
});
