/**
 * Faro 1.23: the Token Pack's pure layer, shared by the daemon and the client. A pack is a
 * versioned, offline table of what models cost and how much context they carry; none of this
 * talks to a provider. The estimator is deliberately a heuristic: it uses character classes and
 * word shapes, never a downloaded tokenizer, so it works on a machine with no network and in O(n)
 * time. Prices are what the pack says, never a guess: an unknown model, or a missing rate for a
 * bucket the turn used, prices as `null`.
 */

// ── Shapes ────────────────────────────────────────────────────────────────────────────────────

export type TokenPrices = {
  /** USD per million input tokens. */
  input: number;
  /** USD per million output tokens. */
  output: number;
  /** USD per million cached input tokens. */
  cacheRead?: number;
  /** USD per million tokens written to a 5-minute cache. */
  cacheWrite5m?: number;
  /** USD per million tokens written to a 1-hour cache. */
  cacheWrite1h?: number;
};

/** A model's context, compaction point and prices. A free lane is `prices: [0, 0, 0]`. */
export type ModelTokenSpec = {
  /** The model id the provider reports, e.g. "claude-haiku-5-5". */
  id: string;
  /** A name for a card, e.g. "Haiku 5.5". */
  label?: string;
  /** "anthropic", "openai", "deepseek", "glm", "kimi", "minimax". */
  vendor?: string;
  /** Other ids or lane keys this spec answers to, including provider-prefixed forms. */
  aliases?: string[];
  /** Context window, in tokens. */
  context: number;
  /** Compact before this many tokens. A Haiku thread uses 90K, under its 100K price line. */
  compactAt: number;
  /** Largest answer the model gives, when the pack knows it. */
  maxOutput?: number;
  /** USD per million tokens; null or absent means no price is known. */
  prices?: TokenPrices | number[] | null;
  /** Past this many input-side tokens the whole request is billed at `multiplier` times the rates. */
  longContext?: { threshold: number; multiplier: number } | null;
  /** A free or preview lane: its prices are zero, not unknown. */
  free?: boolean;
  /** A coarse routing tier, for callers that have no better signal. */
  tier?: "ultra" | "max" | "std" | "fast";
};

export type TokenPack = {
  version: string;
  generatedAt: string;
  /** SHA-256 of `{ version, generatedAt, specs }` (see `tokenPackDigest` on the daemon side). */
  sha256: string;
  specs: ModelTokenSpec[];
};

/** What a turn used, in tokens. Every field is optional; absent counts as zero. */
export type Usage = {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
};

/**
 * What `priceUsage` computed. Each bucket is USD for the tokens used in that bucket, or null when
 * the pack has no rate for it. `usd` is null when any bucket the usage needs has no rate: Faro
 * never fills a missing price with a guess. `free` is true for a genuinely zero-priced lane.
 */
export type PriceBreakdown = {
  usd: number | null;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite5m: number | null;
  cacheWrite1h: number | null;
  /** All tokens in the usage. */
  tokens: number;
  /** input + cacheRead + cacheWrite5m + cacheWrite1h: the number the long-context line is about. */
  inputTokens: number;
  outputTokens: number;
  /** 1 normally; the spec's long-context multiplier when the input side passed its line. */
  multiplier: number;
  longContext: boolean;
  free: boolean;
};

type UsageKey = keyof Required<Usage>;

const USAGE_KEYS: readonly UsageKey[] = ["input", "output", "cacheRead", "cacheWrite5m", "cacheWrite1h"];

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const round = (value: number): number => Math.round(value * 1e12) / 1e12;

// ── Looking a model up ────────────────────────────────────────────────────────────────────────

/** Lowercase, trim, drop a `[1m]`-style suffix and make separators agree. */
function normModel(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\\/g, "/")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/[_ ]+/g, "-")
    .replace(/\/+/g, "/")
    .replace(/^-+|-+$/g, "");
}

const bare = (value: string): string => (value.includes("/") ? value.slice(value.lastIndexOf("/") + 1) : value);

function namesOf(spec: ModelTokenSpec): string[] {
  const names: string[] = [];
  if (typeof spec.id === "string") names.push(spec.id);
  if (Array.isArray(spec.aliases)) for (const alias of spec.aliases) if (typeof alias === "string") names.push(alias);
  if (typeof spec.label === "string") names.push(spec.label);
  return names.map(normModel).filter(Boolean);
}

/**
 * The spec for a model id or a lane key ("claude/claude-haiku-5-5",
 * "opencode-go/deepseek-v4.1-flash", "minimax:free"). Exact names win; a unique id with a
 * version or date suffix is accepted; an ambiguous prefix is not. Unknown means null, never a
 * made-up fallback.
 */
export function specFor(pack: TokenPack, modelOrLane: string): ModelTokenSpec | null {
  if (!pack || typeof modelOrLane !== "string") return null;
  const specs = Array.isArray(pack.specs)
    ? pack.specs
    : Array.isArray((pack as unknown as { models?: ModelTokenSpec[] }).models)
      ? (pack as unknown as { models: ModelTokenSpec[] }).models
      : [];
  if (!specs.length) return null;
  const query = normModel(modelOrLane);
  if (!query) return null;
  const queryBare = bare(query);

  // 1. Exact id, alias or label, with or without the provider in front.
  for (const spec of specs) {
    for (const name of namesOf(spec)) {
      if (name === query || name === queryBare || bare(name) === queryBare) return spec;
    }
  }

  // 2. One model with a date or build suffix ("…-20241022", "…-preview"): the longest matching
  //    name wins, and a one-letter leftover is not enough to pick a model.
  let best: { spec: ModelTokenSpec; length: number } | null = null;
  let tied = false;
  for (const spec of specs) {
    for (const name of namesOf(spec)) {
      let suffix = "";
      if (name.startsWith(`${query}-`)) suffix = name.slice(query.length + 1);
      else if (name.startsWith(`${queryBare}-`)) suffix = name.slice(queryBare.length + 1);
      else if (query.startsWith(`${name}-`)) suffix = query.slice(name.length + 1);
      else if (queryBare.startsWith(`${name}-`)) suffix = queryBare.slice(name.length + 1);
      else continue;
      if (suffix.length < 2) continue;
      if (!best || name.length > best.length) {
        best = { spec, length: name.length };
        tied = false;
      } else if (name.length === best.length && spec.id !== best.spec.id) {
        tied = true;
      }
    }
  }
  return best && !tied ? best.spec : null;
}

// ── Prices ────────────────────────────────────────────────────────────────────────────────────

type PriceRecord = Partial<Record<UsageKey, unknown>>;

/**
 * The pack's rates in the canonical shape. A checked-in pack uses an object; short array packs
 * (`[input, output, cacheRead]`) and older objects with snake_case keys are read too. A free
 * three-number lane is all zeros, so its absent cache writes are zero; a paid short lane leaves
 * them missing, and a cache write then prices as null rather than an invented rate.
 */
function pricesOf(spec: ModelTokenSpec | null): { record: PriceRecord; any: boolean } | null {
  if (!spec || typeof spec !== "object") return null;
  const raw = (spec as unknown as { prices?: unknown; price?: unknown; rates?: unknown }).prices ?? (spec as unknown as { price?: unknown }).price ?? (spec as unknown as { rates?: unknown }).rates;
  const record: PriceRecord = {};
  const array = Array.isArray(raw);
  if (array) {
    const values = raw as unknown[];
    record.input = values[0];
    record.output = values[1];
    record.cacheRead = values[2];
    record.cacheWrite5m = values[3];
    record.cacheWrite1h = values[4];
  } else if (raw && typeof raw === "object") {
    Object.assign(record, raw as PriceRecord);
  } else {
    const top = spec as unknown as Record<string, unknown>;
    for (const key of USAGE_KEYS) if (top[key] !== undefined) record[key] = top[key];
    record.input ??= top.inputPrice;
    record.output ??= top.outputPrice;
    record.cacheRead ??= top.cacheReadPrice;
    record.cacheWrite5m ??= top.cacheWrite5mPrice;
    record.cacheWrite1h ??= top.cacheWrite1hPrice;
  }
  // Snake_case, "per million" and older "-Price" spellings, for packs written by hand.
  const aliases: Record<string, UsageKey> = {
    inputPrice: "input",
    outputPrice: "output",
    cacheReadPrice: "cacheRead",
    cacheWrite5mPrice: "cacheWrite5m",
    cacheWrite1hPrice: "cacheWrite1h",
    input_per_mtok: "input",
    input_per_million: "input",
    output_per_mtok: "output",
    output_per_million: "output",
    cache_read: "cacheRead",
    cache_write_5m: "cacheWrite5m",
    cache_write_1h: "cacheWrite1h",
  };
  for (const [from, to] of Object.entries(aliases)) {
    if (record[to] === undefined && record[from as keyof PriceRecord] !== undefined) record[to] = record[from as keyof PriceRecord];
  }
  const any = USAGE_KEYS.some((key) => num(record[key]) !== null);
  if (!any) return null;
  // Three zeros, or a spec flagged free, mean a zero-priced lane in either spelling.
  const freeFlag = (spec as unknown as { free?: unknown }).free === true;
  if (freeFlag || [record.input, record.output, record.cacheRead].every((v) => v === 0)) {
    for (const key of USAGE_KEYS) if (record[key] === undefined) record[key] = 0;
  }
  return { record, any };
}

type LongContext = { threshold: number; multiplier: number };

function longContextOf(spec: ModelTokenSpec | null): LongContext | null {
  if (!spec || typeof spec !== "object") return null;
  const raw = (spec as unknown as { longContext?: unknown }).longContext;
  let threshold: number | null = null;
  let multiplier: number | null = null;
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    threshold = num(r.threshold) ?? num(r.at) ?? num(r.over) ?? num(r.tokens);
    multiplier = num(r.multiplier) ?? num(r.factor) ?? num(r.mult);
  } else if (typeof raw === "number") {
    threshold = num(raw);
  }
  const top = spec as unknown as Record<string, unknown>;
  threshold ??= num(top.longContextAt) ?? num(top.longContextThreshold) ?? num(top.longContextOver);
  multiplier ??= num(top.longContextMultiplier) ?? num(top.longContextFactor) ?? num(top.longContextMult);
  if (threshold === null || threshold <= 0 || multiplier === null || multiplier < 1) return null;
  return { threshold, multiplier };
}

const usageOf = (usage: Usage | null | undefined): Record<UsageKey, number> => {
  const u = (usage ?? {}) as Record<string, unknown>;
  return {
    input: num(u.input) ?? 0,
    output: num(u.output) ?? 0,
    cacheRead: num(u.cacheRead) ?? 0,
    cacheWrite5m: num(u.cacheWrite5m) ?? 0,
    cacheWrite1h: num(u.cacheWrite1h) ?? 0,
  };
};

const emptyPrice = (used: Record<UsageKey, number>): PriceBreakdown => ({
  usd: null,
  input: null,
  output: null,
  cacheRead: null,
  cacheWrite5m: null,
  cacheWrite1h: null,
  tokens: used.input + used.output + used.cacheRead + used.cacheWrite5m + used.cacheWrite1h,
  inputTokens: used.input + used.cacheRead + used.cacheWrite5m + used.cacheWrite1h,
  outputTokens: used.output,
  multiplier: 1,
  longContext: false,
  free: false,
});

/**
 * Prices one turn's usage against a spec. Unknown or null specs, and a missing rate for any
 * bucket the usage actually used, give `usd: null`; the token counts are still returned. A turn
 * whose input side passes the spec's long-context line is billed with the multiplier on every
 * bucket, output included, which is how Haiku's 5× over 100K works. Cache reads count toward
 * that line.
 */
export function priceUsage(spec: ModelTokenSpec | null, usage: Usage): PriceBreakdown {
  const used = usageOf(usage);
  const prices = pricesOf(spec);
  if (!spec || !prices) return emptyPrice(used);
  const lc = longContextOf(spec);
  const inputTokens = used.input + used.cacheRead + used.cacheWrite5m + used.cacheWrite1h;
  const longContext = lc !== null && inputTokens > lc.threshold;
  const multiplier = longContext ? lc.multiplier : 1;

  const buckets = {} as Record<UsageKey, number | null>;
  let complete = true;
  for (const key of USAGE_KEYS) {
    const rate = num(prices.record[key]);
    if (rate === null) {
      if (used[key] > 0) complete = false;
      buckets[key] = null;
    } else {
      buckets[key] = round((used[key] * rate * multiplier) / 1_000_000);
    }
  }
  const usd = complete ? round(USAGE_KEYS.reduce((sum, key) => sum + (buckets[key] ?? 0), 0)) : null;
  const allZero = prices.any && USAGE_KEYS.every((key) => num(prices.record[key]) === null || num(prices.record[key]) === 0);
  return {
    usd,
    input: buckets.input,
    output: buckets.output,
    cacheRead: buckets.cacheRead,
    cacheWrite5m: buckets.cacheWrite5m,
    cacheWrite1h: buckets.cacheWrite1h,
    tokens: used.input + used.output + used.cacheRead + used.cacheWrite5m + used.cacheWrite1h,
    inputTokens,
    outputTokens: used.output,
    multiplier,
    longContext,
    free: usd !== null && ((spec as unknown as { free?: unknown }).free === true || allZero),
  };
}

/**
 * The context window at which a thread on this model should compact, in tokens. A model with a
 * tighter `compactAt` (Haiku: 90K, under its 100K price line) wins over a larger configured
 * window; a smaller configured window is kept. Unknown models use the configured value, or 0.
 */
export function compactionWindow(spec: ModelTokenSpec | null, configuredAt?: number): number {
  const configured = num(configuredAt) !== null && (configuredAt as number) > 0 ? Math.floor(configuredAt as number) : 0;
  if (!spec || typeof spec !== "object") return configured;
  const top = spec as unknown as Record<string, unknown>;
  const raw = top.compactAt ?? top.compactAtTokens ?? top.window ?? top.context ?? top.contextWindow;
  const cap = num(raw) !== null && (raw as number) > 0 ? Math.floor(raw as number) : 0;
  if (configured > 0 && cap > 0) return Math.min(configured, cap);
  return cap || configured;
}

// ── The offline estimator ────────────────────────────────────────────────────────────────────

export type EstimateKind = "prose" | "code" | "json";

/** One pass reads at most this much; longer text is scaled from its head, so the cost is bounded. */
const MAX_ESTIMATE_CHARS = 1_000_000;
const KIND_SAMPLE = 4_000;
const SPANISH_SAMPLE = 2_500;
/** Spanish prose this short earns a per-word bonus (its vocabulary splits more); exported for the WASM path. */
export const SPANISH_SHORT = 200;

const SPANISH_STOP = new Set([
  "el", "la", "los", "las", "un", "una", "unos", "unas", "de", "del", "que", "y", "en", "por", "para", "con", "sin", "sobre",
  "se", "es", "son", "su", "sus", "al", "como", "más", "pero", "este", "esta", "estos", "estas", "entre", "cuando", "muy",
  "también", "hay", "donde", "desde", "todo", "todos", "nos", "les", "ni", "contra", "otro", "otra", "ellos", "ella", "yo",
  "él", "tanto", "esa", "eso", "esto", "antes", "algunos", "qué", "quien", "quienes", "nada", "mucho", "muchos", "poco",
  "cual", "estar", "estas", "algo", "nosotros", "mi", "mis", "tú", "te", "ti", "tu", "tus", "ellas", "os", "mío", "mía",
  "nuestro", "nuestra", "nuestros", "nuestras", "vuestro", "vuestra", "vuestros", "vuestras", "ser", "fue", "era", "han",
  "ha", "he", "has", "hemos", "está", "están", "estaba", "estaban", "sí", "no", "ya", "o", "e", "u", "porque", "pues",
]);

/** "Let me return to the class" is prose; "const x = 1;" and "=>" are not. */
function detectKind(text: string): EstimateKind {
  const head = text.slice(0, KIND_SAMPLE).trim();
  if (!head) return "prose";
  const first = head[0];
  const last = head[head.length - 1];
  if ((first === "{" || first === "[") && (last === "}" || last === "]") && /[:"]/.test(head)) return "json";
  if (/=>|::/.test(head)) return "code";
  const words = head.match(/\b(?:const|let|var|function|return|import|export|class|interface|type|def|fn|pub|async|await|struct|enum|package|using|namespace)\b/g)?.length ?? 0;
  const marks = head.match(/[{}()[\];=<>]/g)?.length ?? 0;
  if (words >= 2 && marks >= 2) return "code";
  if (words >= 1 && (marks >= 4 || /[;{}]/.test(head))) return "code";
  return "prose";
}

/** Accents or a handful of common Spanish words are enough; the sample keeps it cheap. */
function spanishProse(text: string): boolean {
  const sample = text.slice(0, SPANISH_SAMPLE);
  if (/[áéíóúüñÁÉÍÓÚÜÑ¿¡]/.test(sample)) return true;
  const words = sample.toLowerCase().match(/\b[a-záéíóúüñ]{1,8}\b/g) ?? [];
  let hits = 0;
  for (const word of words) {
    if (!SPANISH_STOP.has(word)) continue;
    hits++;
    if (hits >= 3) return true;
  }
  return false;
}

function isSpaceCode(code: number): boolean {
  return (
    code === 9 ||
    code === 10 ||
    code === 11 ||
    code === 12 ||
    code === 13 ||
    code === 32 ||
    code === 160 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function isNewlineCode(code: number): boolean {
  return code === 10 || code === 13 || code === 0x2028 || code === 0x2029;
}

/** Latin-1 punctuation and the common blocks; everything else above ASCII reads as a letter. */
function isPunctCode(code: number): boolean {
  if ((code >= 33 && code <= 47) || (code >= 58 && code <= 64) || (code >= 91 && code <= 96) || (code >= 123 && code <= 126)) return true;
  if (code === 161 || code === 171 || code === 187 || code === 191 || code === 215 || code === 247) return true;
  if (code >= 0x2000 && code <= 0x206f && !isSpaceCode(code)) return true;
  if (code >= 0x2e00 && code <= 0x2e7f) return true;
  if (code >= 0x3001 && code <= 0x303f) return true;
  if (code >= 0xd800 && code <= 0xdfff) return true; // a surrogate, paired or lone
  if ((code >= 0xff01 && code <= 0xff0f) || (code >= 0xff1a && code <= 0xff20) || (code >= 0xff3b && code <= 0xff40) || (code >= 0xff5b && code <= 0xff65)) return true;
  return code >= 0x1f000;
}

function isWordCode(code: number): boolean {
  if (code === 95) return true; // underscore is part of code identifiers
  if (code >= 48 && code <= 57) return true;
  if (code >= 65 && code <= 90) return true;
  if (code >= 97 && code <= 122) return true;
  if (code < 128) return false;
  if (isSpaceCode(code) || isPunctCode(code)) return false;
  return true;
}

function wordCost(len: number, camel: number, digits: number, underscores: number, kind: EstimateKind, spanish: boolean): number {
  let cost: number;
  if (kind === "code") {
    cost = 1 + Math.max(0, len - 6) * 0.08 + camel * 0.12 + underscores * 0.1;
    if (digits >= 4) cost += (digits - 3) * 0.25;
  } else if (kind === "json") {
    cost = 1 + Math.max(0, len - 6) * 0.08;
    if (digits >= 4) cost += (digits - 3) * 0.2;
  } else {
    cost = 1 + Math.max(0, len - 3) * 0.075;
    if (spanish && len >= 4) cost += 0.18;
  }
  // A long unbroken run (base64, a minified blob) tokenizes by pieces, not by word length.
  if (len > 20) cost += (len - 20) * 0.18;
  return cost;
}

type Scan = { words: number; wordCost: number; punctRuns: number; spaceRuns: number; newlines: number; nonAscii: number };

function scan(text: string, kind: EstimateKind, spanish: boolean): Scan {
  let words = 0;
  let wordCostTotal = 0;
  let punctRuns = 0;
  let spaceRuns = 0;
  let newlines = 0;
  let nonAscii = 0;
  let inWord = false;
  let wordLen = 0;
  let camel = 0;
  let digits = 0;
  let underscores = 0;
  let prevLower = false;
  let inPunct = false;
  let inSpace = false;

  const endWord = (): void => {
    if (!inWord) return;
    words++;
    wordCostTotal += wordCost(wordLen, camel, digits, underscores, kind, spanish);
    inWord = false;
    wordLen = 0;
    camel = 0;
    digits = 0;
    underscores = 0;
    prevLower = false;
  };

  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    // A surrogate pair is one symbol: count it as punctuation rather than as two word letters. A lone
    // surrogate counts the same, so completing it later never lowers the count (invariant O2).
    if (code >= 0xd800 && code <= 0xdfff) {
      endWord();
      inSpace = false;
      if (!inPunct) punctRuns++;
      inPunct = true;
      nonAscii++;
      if (code <= 0xdbff && i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) i++;
      }
      continue;
    }
    if (isSpaceCode(code)) {
      endWord();
      inPunct = false;
      if (isNewlineCode(code)) {
        newlines++;
        if (code === 13 && i + 1 < text.length && text.charCodeAt(i + 1) === 10) i++;
      } else if (!inSpace) {
        spaceRuns++;
      }
      inSpace = true;
      continue;
    }
    if (isWordCode(code)) {
      if (!inWord) {
        inWord = true;
        wordLen = 0;
        camel = 0;
        digits = 0;
        underscores = 0;
        prevLower = false;
      }
      wordLen++;
      if (code >= 48 && code <= 57) digits++;
      if (code === 95) underscores++;
      if (code >= 65 && code <= 90 && prevLower) camel++;
      prevLower = code >= 97 && code <= 122;
      if (code >= 128) nonAscii++;
      inPunct = false;
      inSpace = false;
      continue;
    }
    if (!isPunctCode(code)) {
      // A control character or an unclassified symbol: one token at most, never a thousands-long word.
      code = 1;
    }
    endWord();
    inSpace = false;
    if (!inPunct) punctRuns++;
    inPunct = true;
    if (code >= 128) nonAscii++;
  }
  endWord();
  return { words, wordCost: wordCostTotal, punctRuns, spaceRuns, newlines, nonAscii };
}

function tokensOf(text: string, kind: EstimateKind): number {
  if (!text) return 0;
  const sample = text.length > MAX_ESTIMATE_CHARS ? text.slice(0, MAX_ESTIMATE_CHARS) : text;
  const spanish = kind === "prose" && spanishProse(sample);
  const s = scan(sample, kind, spanish);
  let tokens: number;
  if (kind === "code") {
    tokens = s.wordCost + s.punctRuns + s.newlines * 0.2;
  } else if (kind === "json") {
    tokens = s.wordCost + s.punctRuns + s.newlines * 0.35 + s.spaceRuns * 0.35;
  } else {
    tokens = s.wordCost + s.punctRuns * 0.35 + s.newlines * 0.4 + s.spaceRuns * 0.05 + s.nonAscii * 0.12;
    // A short Spanish sentence has less common vocabulary, which the tokenizers split more.
    // Only the words that start in the first 200 characters earn it, so appending text past that
    // point never takes the bonus away (the estimate stays monotone; below 200 nothing changes).
    if (spanish) tokens += (sample.length < SPANISH_SHORT ? s.words : scan(sample.slice(0, SPANISH_SHORT), kind, spanish).words) * 0.18;
  }
  if (text.length > sample.length) tokens *= text.length / sample.length;
  const rounded = Math.max(0, Math.round(tokens));
  // "!!!" has no words but is still a token; whitespace alone is not.
  return rounded === 0 && (s.words > 0 || s.punctRuns > 0) ? 1 : rounded;
}

/**
 * An estimate of the tokens a text will use, without a tokenizer, a model or a network. Prose is
 * counted by word shape (English and Spanish are tuned separately); code by identifiers, camel
 * humps, digits and symbols; JSON by its punctuation and indentation. Deterministic, O(n), and
 * capped at 1M characters read (longer text is scaled from its head). `exact` is always false:
 * only a provider's tokenizer knows the exact count.
 */
export function estimateTokens(text: string, kind?: EstimateKind): { tokens: number; exact: false } {
  const value = typeof text === "string" ? text : "";
  const chosen = kind === "prose" || kind === "code" || kind === "json" ? kind : detectKind(value);
  if (tokenAccelerator && value) {
    // The native scanner gives the same number; null (or a throw) means it can't, and JS answers.
    try {
      const fast = tokenAccelerator(value, chosen);
      if (typeof fast === "number" && Number.isFinite(fast) && fast >= 0) return { tokens: fast, exact: false };
    } catch {
      // fall through to JavaScript
    }
  }
  return { tokens: tokensOf(value, chosen), exact: false };
}

/** The same count as `estimateTokens` from a native scanner (server/wasm.ts), or null when it can't. */
export type TokenAccelerator = (text: string, kind: EstimateKind) => number | null;
let tokenAccelerator: TokenAccelerator | null = null;

/** Registers (or, with null, removes) the native scanner `estimateTokens` tries first. */
export function setTokenWasm(fn: TokenAccelerator | null): void {
  tokenAccelerator = fn;
}
