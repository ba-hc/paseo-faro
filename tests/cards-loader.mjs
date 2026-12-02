// For tests/cards.test.mjs: client/ files are compiled with the repo's TypeScript (they hold JSX, which Node can't
// strip), and react, react-native, react-query and the plugin SDK's client modules come from tests/cards-stubs.mjs.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const stubsUrl = new URL("./cards-stubs.mjs", import.meta.url).href;
const stubs = await import(stubsUrl);
const clientDir = new URL("../client/", import.meta.url).href;
const MODULES = {
  react: "react",
  "react/jsx-runtime": "jsxRuntime",
  "react-native": "rn",
  "@tanstack/react-query": "rq",
  "@getpaseo/plugin/client": "client",
  "@getpaseo/plugin/client/ui": "ui",
};

export async function resolve(spec, ctx, next) {
  const name = MODULES[spec];
  if (name) {
    const keys = Object.keys(stubs[name]);
    const source = `import { ${name} as m } from ${JSON.stringify(stubsUrl)};\nexport default m;\nexport const { ${keys.join(", ")} } = m;\n`;
    return { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true };
  }
  return next(spec, ctx);
}

export async function load(url, ctx, next) {
  if (url.startsWith(clientDir) && /\.tsx?$/.test(url)) {
    const fileName = fileURLToPath(url);
    const { outputText } = ts.transpileModule(readFileSync(fileName, "utf8"), {
      fileName,
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, isolatedModules: true },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  }
  return next(url, ctx);
}
