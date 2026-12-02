/**
 * The package names most projects depend on, kept here so a new dependency can be compared with
 * them with no network: a name one typo away from `express` or `requests` is worth a second look.
 * Written from memory and meant as a net for the obvious typos, not as a complete list; an exact
 * match with any name here is never flagged. npm, PyPI and crates.io only.
 */

export type Eco = "npm" | "pypi" | "crates" | "go";

const words = (text: string): string[] => text.split(/\s+/).filter(Boolean);

export const POPULAR_NPM: readonly string[] = words(`
react react-dom react-native react-router react-router-dom react-redux react-scripts react-query react-helmet react-select
react-icons react-hook-form react-test-renderer react-is react-transition-group react-window react-intl react-i18next i18next
redux redux-thunk redux-saga @reduxjs/toolkit zustand jotai recoil mobx mobx-react immer immutable
next nuxt gatsby vue vue-router vuex pinia svelte @sveltejs/kit angular preact solid-js lit alpinejs ember-source
@angular/core @angular/common @angular/cli @angular/router @angular/forms @angular/material @angular/compiler
@nestjs/core @nestjs/common @nestjs/platform-express @nestjs/config @nestjs/swagger
@babel/core @babel/preset-env @babel/preset-react @babel/preset-typescript @babel/cli @babel/runtime @babel/parser
@babel/traverse @babel/types @babel/generator @babel/plugin-transform-runtime
@testing-library/react @testing-library/jest-dom @testing-library/user-event @testing-library/dom @testing-library/vue
@tanstack/react-query @tanstack/react-table @tanstack/query-core @apollo/client @mui/material @mui/icons-material
@emotion/react @emotion/styled @fortawesome/fontawesome-free @fortawesome/react-fontawesome @sentry/node @sentry/react
@octokit/rest @octokit/core @google-cloud/storage @aws-sdk/client-s3 @aws-sdk/client-dynamodb @aws-sdk/client-sqs
@azure/storage-blob @azure/identity @prisma/client @trpc/server @trpc/client @supabase/supabase-js @playwright/test
@anthropic-ai/sdk @langchain/core @hapi/hapi @hapi/joi @sinclair/typebox @vitejs/plugin-react @storybook/react
@typescript-eslint/parser @typescript-eslint/eslint-plugin @swc/core @vercel/node @slack/web-api @stripe/stripe-js
lodash lodash-es underscore ramda rxjs async bluebird core-js regenerator-runtime tslib semver glob rimraf mkdirp
fs-extra minimist yargs commander inquirer ora chalk kleur picocolors debug dotenv cross-env concurrently
npm-run-all nodemon pm2 uuid nanoid shortid moment moment-timezone dayjs date-fns luxon zod yup joi ajv ajv-formats
validator classnames clsx express koa fastify hapi restify body-parser cors helmet morgan cookie-parser express-session
multer passport passport-jwt passport-local jsonwebtoken bcrypt bcryptjs argon2 compression serve-static
http-proxy-middleware http-errors express-validator express-rate-limit axios node-fetch cross-fetch got superagent
request request-promise isomorphic-fetch undici ws socket.io socket.io-client cheerio jsdom puppeteer puppeteer-core
playwright selenium-webdriver cypress jest mocha chai sinon vitest ts-jest jest-environment-jsdom babel-jest supertest
nock karma jasmine ava tap typescript ts-node tsx esbuild webpack webpack-cli webpack-dev-server webpack-merge
rollup vite parcel gulp grunt browserify babel-loader css-loader style-loader sass-loader file-loader url-loader
ts-loader html-webpack-plugin mini-css-extract-plugin terser terser-webpack-plugin sass node-sass less postcss
postcss-loader autoprefixer cssnano tailwindcss stylelint eslint eslint-config-prettier eslint-plugin-react
eslint-plugin-import eslint-plugin-jest eslint-plugin-react-hooks eslint-config-airbnb prettier husky lint-staged
commitlint standard-version semantic-release lerna nx turbo mongoose mongodb mysql mysql2 pg pg-promise sequelize
typeorm prisma knex redis ioredis sqlite sqlite3 better-sqlite3 firebase firebase-admin aws-sdk nodemailer winston pino
bunyan log4js graphql graphql-tag apollo-server apollo-client apollo-server-express type-graphql swr styled-components
bootstrap tailwind-merge jquery sharp jimp three d3 chart.js highcharts leaflet mapbox-gl marked markdown-it
highlight.js prismjs js-yaml yaml xml2js fast-xml-parser csv-parse papaparse exceljs xlsx pdfkit pdf-lib archiver
adm-zip tar mime mime-types qs query-string form-data formidable busboy iconv-lite
crypto-js jose node-forge formik antd swiper sweetalert2 lottie-web
framer-motion react-spring react-native-web expo expo-router electron electron-builder storybook openai langchain ai
`);

export const POPULAR_PYPI: readonly string[] = words(`
requests urllib3 certifi charset-normalizer idna six setuptools wheel pip virtualenv packaging attrs click colorama
numpy pandas scipy matplotlib seaborn plotly bokeh dash streamlit gradio scikit-learn scikit-image statsmodels sympy
networkx numba joblib dask pyarrow fsspec s3fs tensorflow keras torch torchvision torchaudio transformers tokenizers
huggingface-hub datasets onnx tensorboard nltk spacy gensim opencv-python pillow imageio pytesseract
django flask fastapi starlette uvicorn gunicorn werkzeug jinja2 markupsafe itsdangerous asgiref pydantic pydantic-core
sqlalchemy alembic psycopg psycopg2 psycopg2-binary pymysql mysqlclient redis celery kombu boto3 botocore awscli s3transfer
google-api-python-client google-auth google-cloud-storage googleapis-common-protos protobuf grpcio openai anthropic
langchain pytest pytest-cov pytest-mock pytest-asyncio pytest-xdist tox nox black flake8 pylint mypy isort ruff
pre-commit coverage mock nose docutils sphinx pygments markdown markdown2 pyyaml python-dateutil pytz tzdata beautifulsoup4
lxml scrapy selenium openpyxl xlrd xlsxwriter cryptography pyjwt bcrypt passlib paramiko pycparser cffi httpx aiohttp
requests-oauthlib oauthlib tqdm rich typer tabulate termcolor python-dotenv toml tomli decorator wrapt
typing-extensions orjson ujson simplejson msgpack pyparsing zipp importlib-metadata jsonschema pyrsistent gevent
greenlet eventlet websockets websocket-client pyserial psutil docker kubernetes ansible fabric invoke poetry pipenv
uv twine build flit hatchling cython pybind11 numexpr sqlparse pymongo motor elasticsearch faker factory-boy
marshmallow arrow pendulum humanize tenacity backoff cachetools more-itertools toolz cloudpickle dill
`);

export const POPULAR_CRATES: readonly string[] = words(`
serde serde_json serde_derive serde_yaml tokio async-std futures rand regex clap anyhow thiserror log env_logger
tracing tracing-subscriber hyper reqwest axum actix-web warp rocket tower tonic prost chrono time uuid bytes
lazy_static once_cell parking_lot rayon crossbeam itertools syn quote proc-macro2 libc cc cfg-if bitflags byteorder
base64 hex sha2 sha1 md5 ring openssl rustls native-tls url http mime semver toml bincode diesel sqlx rusqlite
redis mongodb sled dashmap smallvec indexmap hashbrown memchr num num-traits num-bigint nom pest tempfile walkdir
glob dirs ctrlc crossterm ratatui colored termcolor indicatif criterion proptest quickcheck mockall wasm-bindgen
web-sys js-sys yew image png flate2 zip tar zstd getrandom unicode-width unicode-segmentation textwrap shlex which
`);

export const POPULAR: Readonly<Record<Eco, readonly string[]>> = { npm: POPULAR_NPM, pypi: POPULAR_PYPI, crates: POPULAR_CRATES, go: [] };

// ── Names, compared the way each registry compares them ────────────────────────────────────────

/** A name as its registry sees it: PyPI ignores case and treats `-`, `_` and `.` alike; crates.io treats `-` and `_` alike. */
export function canonName(name: string, eco: Eco): string {
  const lower = name.trim().toLowerCase();
  if (eco === "pypi") return lower.replace(/[-_.]+/g, "-");
  if (eco === "crates") return lower.replace(/_/g, "-");
  return lower;
}

/** True when the strings are one edit apart: one letter added, dropped or changed, or two neighbours swapped (Damerau-Levenshtein 1). */
export function oneEdit(a: string, b: string): boolean {
  if (a === b) return false;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) {
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  const long = la > lb ? a : b;
  const short = la > lb ? b : a;
  return long.slice(i + 1) === short.slice(i);
}

/**
 * The name without the decoration that makes a lookalike: a `node-`, `js-`, `py-` or `python-` in
 * front, a `-js`, `.js`, `-node`, `-py` or `-python` behind (and a bare `js` glued on), and every
 * separator. `reactjs`, `react.js` and `react-js` all come out as `react`.
 */
export function coreName(name: string): string {
  let s = name.trim().toLowerCase();
  s = s.replace(/^(?:node|js|py|python)[-_.]/, "");
  s = s.replace(/[-_.](?:js|node|py|python|rs|rust)$/, "");
  const bare = s.replace(/js$/, "");
  if (bare !== s && bare.replace(/[-_.]/g, "").length >= 4) s = bare;
  return s.replace(/[-_.]/g, "");
}

const SETS = new Map<Eco, { names: Set<string>; list: string[]; cores: Map<string, string> }>();
function setOf(eco: Eco) {
  let s = SETS.get(eco);
  if (!s) {
    const list = [...new Set(POPULAR[eco].map((n) => canonName(n, eco)))];
    const cores = new Map<string, string>();
    for (const n of list) {
      const core = coreName(n);
      if (core.length >= 5 && !cores.has(core)) cores.set(core, n);
    }
    s = { names: new Set(list), list, cores };
    SETS.set(eco, s);
  }
  return s;
}

/**
 * The popular package `name` looks like without being it, or null. An exact popular name is fine.
 * A lookalike is one edit away from a popular name (both at least 5 characters long), or the
 * same name once separators and affixes like `js` or `python-` are taken off. Scoped npm names
 * are compared with scoped ones, and `@types/x` as `x`.
 */
export function lookalikeOf(name: string, eco: Eco): string | null {
  if (eco === "go") return null;
  const set = setOf(eco);
  let c = canonName(name, eco);
  if (!c || set.names.has(c)) return null;
  let typesOnly = false;
  if (eco === "npm" && c.startsWith("@types/")) {
    c = c.slice("@types/".length);
    typesOnly = true;
    if (set.names.has(c)) return null;
  }
  const scoped = c.startsWith("@");
  // The same name once separators and affixes are taken off says the most: `react-js` is `react`, not a typo of `react-is`.
  if (!scoped && !typesOnly) {
    const core = coreName(c);
    if (core.length >= 5) {
      const hit = set.cores.get(core);
      if (hit && hit !== c) return hit;
    }
  }
  if (c.length >= 5) {
    for (const p of set.list) {
      if (p.length >= 5 && p.startsWith("@") === scoped && oneEdit(c, p)) return p;
    }
  }
  return null;
}
