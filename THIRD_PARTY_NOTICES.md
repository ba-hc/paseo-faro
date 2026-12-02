# Third-party notices

Faro includes material from the projects below. Each keeps its own licence.

## Lobe Icons

The vendor marks in `client/logos.ts` are vector copies from [Lobe Icons](https://github.com/lobehub/lobe-icons) 1.102.0: Claude, Anthropic, OpenAI, Gemini, DeepSeek, OpenCode, Grok, Kimi, Zhipu, Qwen, Mistral, MiniMax and Codex. The marks are trademarks of their owners. Faro uses them only to show which company's model or service a row refers to.

```
MIT License

Copyright (c) 2023 LobeHub

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Shiki

The syntax colours in diffs (`client/syntax.ts`) come from [Shiki](https://shiki.style) 4.6.0: `@shikijs/core`, `@shikijs/engine-javascript`, `@shikijs/langs` and `@shikijs/themes`, bundled with Faro's client (`client/faro.bundle.js`, which the repository carries prebuilt since 1.19). With them come `@shikijs/vscode-textmate` (Microsoft, MIT) and the regular expression helpers `oniguruma-to-es`, `oniguruma-parser`, `regex`, `regex-recursion` and `regex-utilities` (Steven Levithan, MIT). Shiki's other dependencies, small hast, unist, micromark and vfile helpers, are MIT, except `@ungap/structured-clone` (ISC).

The themes are GitHub Dark Default and GitHub Light Default, from [GitHub's VS Code theme](https://github.com/primer/github-vscode-theme) (MIT). The grammars are TextMate grammars from VS Code and other upstream projects, collected by [tm-grammars](https://github.com/shikijs/textmate-grammars-themes), which lists each one's source and licence. Faro bundles TSX, JSON, JSONC, CSS, SCSS, Python, Go, Rust, Shell, YAML, TOML, SQL, Markdown and Docker.

```
MIT License

Copyright (c) 2021 Pine Wu
Copyright (c) 2023 Anthony Fu <https://github.com/antfu>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## uFuzzy

The fuzzy search in Faro's filters (`client/fuzzy.ts`) is [uFuzzy](https://github.com/leeoniya/uFuzzy) 1.0.19, bundled with Faro's client (`client/faro.bundle.js`, which the repository carries prebuilt since 1.19).

```
MIT License

Copyright (c) 2022 Leon Sorokin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
