/**
 * Faro's pushes in the language you picked. They are built in a dozen modules from English
 * pieces and agents' own words, so they are translated once, on the way out, by template: Faro's
 * phrases change, an agent's title, question or summary inside them stays exactly as written.
 * A line no template knows goes out as it is.
 */

export type PushLang = "en" | "es";

/** Placeholders that only ever hold a number. */
const NUMERIC = new Set(["n", "total", "pct"]);

type Rule = { re: RegExp; names: string[]; to: string };

function compile(pairs: ReadonlyArray<readonly [string, string]>): Rule[] {
  return pairs.map(([en, to]) => {
    const names: string[] = [];
    const source = en
      .split(/(\{\w+\})/)
      .map((part) => {
        const m = /^\{(\w+)\}$/.exec(part);
        if (!m) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        names.push(m[1]!);
        return NUMERIC.has(m[1]!) ? "(\\d+)" : "(.+?)";
      })
      .join("");
    return { re: new RegExp(`^${source}$`), names, to };
  });
}

/** Titles: the agent's name comes first and Faro's words follow. Number templates before name ones. */
const TITLES = compile([
  ["{n} agents finished", "{n} agentes terminaron"],
  ["{n} need you", "{n} te necesitan"],
  ["{n} failed", "{n} fallaron"],
  ["{n} finished", "{n} terminaron"],
  ["{n} working", "{n} trabajando"],
  ["All clear", "Todo en orden"],
  ["Threads done, {n} failed", "Hilos terminados, {n} fallaron"],
  ["All {n} threads done", "Los {n} hilos terminaron"],
  ['Arena "{name}" finished', "Arena «{name}» terminada"],
  ['Arena "{name}": a second judge', "Arena «{name}»: un segundo juez"],
  ["The council decided", "El consejo decidió"],
  ["The council couldn't decide", "El consejo no pudo decidir"],
  ["Worktree setup failed", "Falló la preparación del worktree"],
  ["Auto-Run stopped", "Auto-Run se detuvo"],
  ["Auto-Run finished", "Auto-Run terminó"],
  ["Auto-Run needs you", "Auto-Run te necesita"],
  ["Auto-Run waits on a permission", "Auto-Run espera un permiso"],
  ["Auto-Run is stuck", "Auto-Run está atascado"],
  ["Auto-Run waits on the critic", "Auto-Run espera al crítico"],
  ["Parallel build stopped", "La construcción en paralelo se detuvo"],
  ["Parallel build finished", "La construcción en paralelo terminó"],
  ["Mission done: {goal}", "Misión cumplida: {goal}"],
  ["PR watch stopped", "Vigilancia del PR detenida"],
  ["PR #{n} is green", "PR #{n} en verde"],
  ["PR #{n} is still red", "PR #{n} sigue en rojo"],
  ["PR #{n} merged", "PR #{n} fusionado"],
  ["PR #{n} closed", "PR #{n} cerrado"],
  ['Couldn\'t continue "{name}"', "No se pudo continuar «{name}»"],
  ['"{name}" continues in a new agent', "«{name}» sigue en un agente nuevo"],
  ["{name} runs out early", "{name} se agotará antes de tiempo"],
  ["{name} passed {n} turns", "{name} superó {n} turnos"],
  ["{name} ran out of quota", "{name} se quedó sin cuota"],
  ["{name} has a question", "{name} tiene una pregunta"],
  ["{name} wants to run something that can't be undone", "{name} quiere ejecutar algo que no se puede deshacer"],
  ["{name} could leak data", "{name} podría filtrar datos"],
  ["{name} may have leaked data", "{name} puede haber filtrado datos"],
  ["{name} is back", "{name} vuelve"],
  ["{name} wants plan approval", "{name} pide aprobar un plan"],
  ["{name} needs permission", "{name} necesita permiso"],
  ["{name} asks", "{name} pregunta"],
  ["{name} is off the plan", "{name} se salió del plan"],
  ["{name} failed", "{name} falló"],
]);

/** Whole phrases Faro writes on a line of their own, or after "who: " in a roll-up. */
const PHRASES: Readonly<Record<string, string>> = {
  "Not verified.": "Sin verificar.",
  "Finished.": "Terminado.",
  "The turn ended with an error.": "El turno terminó con un error.",
  "Open it to answer.": "Ábrelo para responder.",
  "Back from snooze. It still waits on you.": "Vuelve de la pausa. Sigue esperándote.",
  "Open it to decide.": "Ábrelo para decidir.",
  "Nothing waits on you.": "Nada te espera.",
  "The agent fixing it is gone.": "El agente que lo arreglaba ya no está.",
  "Worth a look: a restart fresh or a narrower brief usually costs less than more turns.":
    "Merece un vistazo: reiniciar en limpio o acotar el encargo suele costar menos que más turnos.",
  "Both agents edited these in the last half hour, in the same folder. One may overwrite the other.":
    "Los dos agentes editaron estos ficheros en la última media hora, en la misma carpeta. Uno puede pisar al otro.",
  "A risk in the plan is still open.": "Sigue abierto un riesgo del plan.",
  "Auto-Run waits on the critic.": "Auto-Run espera al crítico.",
  "Every step passed its check and is merged in the build's worktree. Split it into PRs when you are ready.":
    "Cada paso pasó su check y está fusionado en el worktree de la construcción. Divídelo en PRs cuando quieras.",
  failed: "falló",
  "wants permission": "pide permiso",
  "asks you to choose": "te pide que elijas",
  finished: "terminó",
};

/** Body lines with Faro's words around an agent's or a tool's. */
const LINES = compile([
  ["{who}: Next: {text}", "{who}: Siguiente: {text}"],
  ["Next: {text}", "Siguiente: {text}"],
  ["Your call: {text}", "Tú decides: {text}"],
  ["{n} of {total} confirmed, {a} not confirmed, {b} for you.", "{n} de {total} confirmados, {a} sin confirmar, {b} para ti."],
  ["{n} of {total} confirmed, {a} not confirmed.", "{n} de {total} confirmados, {a} sin confirmar."],
  ["{n} of {total} confirmed, {a} for you.", "{n} de {total} confirmados, {a} para ti."],
  ["{n} of {total} confirmed.", "{n} de {total} confirmados."],
  ["+{n} more", "+{n} más"],
  ["Nothing waits on you. {n} working.", "Nada te espera. {n} trabajando."],
  ["{n} of {total} finished. The judge is comparing them.", "{n} de {total} terminaron. El juez los está comparando."],
  ["{n} of {total} finished. Open it to compare.", "{n} de {total} terminaron. Ábrelo para comparar."],
  ["{n} of {total} finished. Only one passes the check: Faro picked it, no judge needed.", "{n} de {total} terminaron. Solo una pasa el check: Faro la eligió, sin juez."],
  ["{n} of {total} finished. None passes the check: Faro picked the closest.", "{n} de {total} terminaron. Ninguna pasa el check: Faro eligió la más cercana."],
  ["{n} of {total} finished. The ones that pass made the same change: Faro picked one.", "{n} de {total} terminaron. Las que pasan hicieron el mismo cambio: Faro eligió una."],
  ["The first judge wasn't sure. A stronger one is comparing them.", "El primer juez no estaba seguro. Uno más fuerte los está comparando."],
  ["Continued on {lane} on its own.", "Siguió en {lane} por su cuenta."],
  ["Resumes on its own when the quota resets. Or continue now on {lane}.", "Se reanuda sola cuando se renueve la cuota. O sigue ahora en {lane}."],
  ["Resumes on its own when the quota resets.", "Se reanuda sola cuando se renueve la cuota."],
  ["{who} resumes it when the quota resets. Or continue now on {lane}.", "{who} la reanuda cuando se renueve la cuota. O sigue ahora en {lane}."],
  ["{who} resumes it when the quota resets.", "{who} la reanuda cuando se renueve la cuota."],
  ["Continue on {lane}.", "Sigue en {lane}."],
  ["{n} tasks done in {folder}.", "{n} tareas hechas en {folder}."],
  ["{task}: the check still fails.", "{task}: el check sigue fallando."],
  ["{task}: the agent stopped with an error.", "{task}: el agente se detuvo con un error."],
  ["{n} fixes tried; {checks} still failing. It needs you.", "{n} arreglos probados; {checks} sigue fallando. Te necesita."],
  ["{title} · after 1 fix", "{title} · tras 1 arreglo"],
  ["{title} · after {n} fixes", "{title} · tras {n} arreglos"],
  ["Fix CI couldn't reach the agent {n} times: {error}", "Fix CI no pudo contactar con el agente {n} veces: {error}"],
  ["From {file}, clean context.", "Desde {file}, con contexto limpio."],
  ["No {file}; it starts from the last message.", "Sin {file}; empieza desde el último mensaje."],
  ["{why}. Progress is in {file}.", "{why}. El progreso está en {file}."],
  [
    "{window}: {pct}% left, empty in {a} at this pace; it resets in {b}. Auto routing leans on other models meanwhile.",
    "{window}: queda un {pct} %, se vacía en {a} a este ritmo; se renueva en {b}. Mientras, el enrutado automático tira de otros modelos.",
  ],
  ["{who}: {work} on its branch, check passes", "{who}: {work} en su rama, el check pasa"],
  ["{who}: {work} on its branch, check fails", "{who}: {work} en su rama, el check falla"],
  ["{who}: {work} on its branch, no check", "{who}: {work} en su rama, sin check"],
  ["{who}: {work} on its branch, not checked", "{who}: {work} en su rama, sin comprobar"],
]);

/** A scheduled run's work: "2 commits, 3 uncommitted". */
const workEs = (text: string) => text.replace(/\buncommitted\b/g, "sin commit").replace(/^changes$/, "cambios");

function apply(rules: readonly Rule[], text: string): string | null {
  for (const rule of rules) {
    const m = rule.re.exec(text);
    if (!m) continue;
    const vars = Object.fromEntries(rule.names.map((name, i) => [name, name === "work" ? workEs(m[i + 1]!) : m[i + 1]!]));
    return rule.to.replace(/\{(\w+)\}/g, (all, name: string) => vars[name] ?? all);
  }
  return null;
}

/** A title: segments joined by " · " are translated one by one ("2 need you · 1 working"). */
export function pushTitle(lang: PushLang, title: string): string {
  if (lang !== "es") return title;
  const whole = apply(TITLES, title);
  if (whole !== null) return whole;
  return title
    .split(" · ")
    .map((part) => apply(TITLES, part) ?? part)
    .join(" · ");
}

function line(text: string): string {
  if (PHRASES[text]) return PHRASES[text]!;
  const templated = apply(LINES, text);
  if (templated !== null) return templated;
  // "Agent · repo: finished" in a roll-up: only a whole known phrase after the colon changes.
  const cut = text.lastIndexOf(": ");
  if (cut > 0) {
    const tail = PHRASES[text.slice(cut + 2)];
    if (tail) return `${text.slice(0, cut + 2)}${tail}`;
  }
  return text;
}

/** A body, line by line. */
export function pushBody(lang: PushLang, body: string): string {
  if (lang !== "es") return body;
  return body.split("\n").map(line).join("\n");
}
