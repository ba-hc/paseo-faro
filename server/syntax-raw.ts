/**
 * The unbundled Shiki loader: `require` the grammar and theme modules by name.
 *
 * The server bundle never carries this file's imports: scripts/build.mjs replaces `./syntax-raw`
 * with a throwing stub and injects the gzipped `server/shiki-pack.gz` instead. In tests and a
 * source checkout, where no define exists, this loader is the fallback.
 */
import { createRequire } from "node:module";
import type { LanguageRegistration, ThemeRegistration } from "@shikijs/core";

type Loaded<T> = { default: T };

const require = createRequire(import.meta.url);

/** The raw grammars and themes, exactly as their Shiki modules export them. */
export function loadRawGrammars(): { themes: ThemeRegistration[]; langs: LanguageRegistration[][] } {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const themes = [require("@shikijs/themes/github-dark-default") as Loaded<ThemeRegistration>, require("@shikijs/themes/github-light-default") as Loaded<ThemeRegistration>];
  const langs = [
    require("@shikijs/langs/tsx"),
    require("@shikijs/langs/json"),
    require("@shikijs/langs/jsonc"),
    require("@shikijs/langs/css"),
    require("@shikijs/langs/scss"),
    require("@shikijs/langs/python"),
    require("@shikijs/langs/go"),
    require("@shikijs/langs/rust"),
    require("@shikijs/langs/shellscript"),
    require("@shikijs/langs/yaml"),
    require("@shikijs/langs/toml"),
    require("@shikijs/langs/sql"),
    require("@shikijs/langs/markdown"),
    require("@shikijs/langs/docker"),
  ] as Array<Loaded<LanguageRegistration[]>>;
  /* eslint-enable @typescript-eslint/no-require-imports */
  return { themes: themes.map((m) => m.default), langs: langs.map((m) => m.default) };
}
