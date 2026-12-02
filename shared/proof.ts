/**
 * What an answer says about itself, checked against what the turn did: how sure it is in words
 * (never a percentage), claims that can be set against the diff ("six schemas" when one changed)
 * with a way to ask for proof, the plan's assumptions, and how closely the turn followed its plan.
 * No model: plain reading of the answer, the plan and the changed paths. Pure.
 */

// ── How sure (8.4c) ────────────────────────────────────────────────────────────────────────────

export type Sure = { level: "sure" | "unsure" | "guess"; text: string; need: string | null };

const LEVEL: ReadonlyArray<[RegExp, Sure["level"]]> = [
  [/^(?:sure|seguro|segura)$/i, "sure"],
  [/^(?:unsure|not sure|con dudas|dudoso|dudosa|no estoy seguro|no estoy segura)$/i, "unsure"],
  [/^(?:guessing|guess|adivinando|suponiendo)$/i, "guess"],
];
const NEED = /\b(?:to be sure,? i['’]d need|to be sure i would need|para estar seguro(?:,)? necesitar[ií]a|para estar segura(?:,)? necesitar[ií]a)\s*[:：]?\s*(.+)$/i;

/**
 * The "Sure / Unsure / Guessing: …" line an answer ends on, with "To be sure I'd need …" when it
 * has one. The last such line wins; anything else returns null.
 */
export function sureOf(text: string | null | undefined): Sure | null {
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^\s*(?:[-*•]\s+)?(?:\*\*|__)?([A-Za-zñÑáéíóúÁÉÍÓÚ ]{3,20}?)(?:\*\*|__)?\s*[:：]\s*(?:\*\*|__)?\s*(.+?)\s*$/.exec(lines[i]!);
    const level = m ? LEVEL.find(([re]) => re.test(m[1]!.trim()))?.[1] : undefined;
    if (!m || !level) continue;
    const body = m[2]!.replace(/(?:\*\*|__)+$/, "").trim();
    const need = NEED.exec(body)?.[1] ?? NEED.exec(lines[i + 1] ?? "")?.[1] ?? null;
    const said = body.replace(NEED, "").replace(/[\s.,;—–-]+$/, "").trim();
    if (!said && !need) continue;
    return { level, text: (said || body).slice(0, 220), need: need ? need.replace(/[\s.]+$/, "").slice(0, 200) : null };
  }
  return null;
}

// ── Claims against the diff (8.4b) ─────────────────────────────────────────────────────────────

export type Claim = { text: string; /** Why it doesn't match, in English; null for a claim that is only tagged. */ why: string | null; bad: boolean; ask: string };

const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12 };
const NOUNS: Record<string, string> = { files: "file", file: "file", archivos: "file", archivo: "file", schemas: "schema", schema: "schema", esquemas: "schema", esquema: "schema", components: "component", component: "component", componentes: "component", componente: "component", tests: "test", test: "test", pruebas: "test", prueba: "test", routes: "route", route: "route", rutas: "route", ruta: "route", endpoints: "endpoint", endpoint: "endpoint", migrations: "migration", migration: "migration", migraciones: "migration", modules: "module", module: "module", módulos: "module", módulo: "module", hooks: "hook", hook: "hook", pages: "page", page: "page", páginas: "page", página: "page" };
const COUNTED = new RegExp(`\\b(?:all\\s+|todos\\s+(?:los\\s+)?|the\\s+|los\\s+|las\\s+)?(\\d{1,3}|${Object.keys(NUMBERS).join("|")})\\s+(?:\\w+\\s+)?(${Object.keys(NOUNS).join("|")})\\b`, "gi");
const TAGGED = /\((?:inferred|guess|inferido|inferida|supuesto|suposición)\)/i;
const TESTISH = /(?:^|\/)(?:tests?|__tests__|spec)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|_test\.\w+$|(?:^|\/)test_/i;

/** Things that live one to a file, so a count of them can be set against the changed paths. Several tests or hooks can share a file. */
const ONE_PER_FILE = new Set(["file", "schema", "component", "migration", "page", "module"]);

/** How many of the changed paths a noun can mean: files of that kind (a "schema" is a path with schema in it). */
function countFor(noun: string, changed: readonly string[]): number {
  if (noun === "file") return changed.length;
  if (noun === "test") return changed.filter((p) => TESTISH.test(p)).length;
  const re = new RegExp(noun, "i");
  return changed.filter((p) => re.test(p)).length;
}

const sentenceOf = (text: string, at: number): string => {
  const from = Math.max(text.lastIndexOf("\n", at), text.lastIndexOf(". ", at) + 1, 0);
  const to = [text.indexOf(". ", at), text.indexOf("\n", at)].filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? text.length;
  return text.slice(from, to).replace(/^[\s.\-*•]+/, "").replace(/[\s*_`]+/g, " ").trim().slice(0, 200);
};

/**
 * Claims worth a second look: a counted claim that the changed paths contradict ("six schemas",
 * the diff touches one), and sentences the answer tagged (inferred) or (guess). The wording stays
 * soft: "claimed", and "doesn't match the diff" only for a count the paths can check. At most three.
 */
export function claimsOf(text: string | null | undefined, changed: readonly string[]): Claim[] {
  if (!text) return [];
  const out: Claim[] = [];
  const seen = new Set<string>();
  const prose = text.replace(/```[\s\S]*?```/g, " ");
  for (const m of prose.matchAll(COUNTED)) {
    const n = /^\d/.test(m[1]!) ? Number(m[1]) : (NUMBERS[m[1]!.toLowerCase()] ?? 0);
    const noun = NOUNS[m[2]!.toLowerCase()];
    if (!noun || !ONE_PER_FILE.has(noun) || n < 2 || n > 100) continue;
    const real = countFor(noun, changed);
    // A claim the paths can't judge (no such kind of file changed at all) is left alone; one they contradict is flagged.
    if (real === 0 || real >= n) continue;
    const said = sentenceOf(prose, m.index ?? 0);
    if (!said || seen.has(said)) continue;
    seen.add(said);
    out.push({ text: said, why: `The diff touches ${real} ${noun === "file" ? "" : `${noun} `}file${real === 1 ? "" : "s"}, not ${n}.`, bad: true, ask: `You said ${n} ${noun}s, but the diff touches ${real}. Which is it? Show it with a command.` });
  }
  for (const line of prose.split(/\r?\n/)) {
    if (!TAGGED.test(line)) continue;
    const said = line.replace(TAGGED, "").replace(/^[\s\-*•]+/, "").replace(/[\s*_`]+/g, " ").replace(/\s+([.,;:!?])/g, "$1").replace(/[.\s]+$/, "").trim().slice(0, 200);
    if (said.length < 12 || seen.has(said)) continue;
    seen.add(said);
    out.push({ text: said, why: null, bad: false, ask: `Prove it: "${said.slice(0, 120)}". Run what shows it and paste the output.` });
  }
  return out.slice(0, 3);
}

// ── The plan's assumptions (8.4d) ──────────────────────────────────────────────────────────────

/** "Assumes: …" lines, or bullets under an "Assumes" / "Assumptions" heading. At most six. */
export function assumptionsOf(plan: string | null | undefined): string[] {
  if (!plan) return [];
  const out: string[] = [];
  const lines = plan.split(/\r?\n/);
  let under = false;
  for (const raw of lines) {
    const line = raw.trim();
    const inline = /^(?:[-*•]\s+)?(?:\*\*|__)?(?:assumes|assumptions?|supone|supuestos|asumo|asumimos)(?:\*\*|__)?\s*[:：]\s*(?:\*\*|__)?\s*(.+)$/i.exec(line);
    if (inline) {
      out.push(inline[1]!);
      under = false;
      continue;
    }
    if (/^#{0,4}\s*(?:\*\*|__)?(?:assumes|assumptions?|supone|supuestos)(?:\*\*|__)?\s*[:：]?\s*$/i.test(line)) {
      under = true;
      continue;
    }
    if (under) {
      const bullet = /^(?:[-*•]|\d+[.)])\s+(.+)$/.exec(line);
      if (bullet) out.push(bullet[1]!);
      else if (line) under = false;
    }
  }
  return out.map((s) => s.replace(/(?:\*\*|__|`)/g, "").replace(/\s+/g, " ").trim().slice(0, 200)).filter((s) => s.length > 3).slice(0, 6);
}

/** What the agent hears when you mark an assumption not true: the request is denied with this. */
export const notTrue = (assumption: string): string => `Not true: «${assumption}». Replan around it.`;

// ── How closely the turn followed its plan (8.4e) ──────────────────────────────────────────────

export type PlanFollow = { followed: number; total: number; /** Edited files the plan never names. */ outside: string[] };

type Todo = { text?: string; status?: string; completed?: boolean };

/**
 * After a turn that ran a plan: how many of the plan's steps it finished (from the last todo list
 * of the turn) and which edited files the plan's text never names. Null when the turn had no plan.
 */
export function planFollow(todos: readonly Todo[] | null | undefined, outside: readonly string[]): PlanFollow | null {
  const list = (todos ?? []).filter((t) => typeof t.text === "string");
  if (list.length < 2) return null;
  const followed = list.filter((t) => t.completed === true || t.status === "completed").length;
  return { followed, total: list.length, outside: [...outside].slice(0, 6) };
}
