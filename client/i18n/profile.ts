/** Spanish for Faro 1.15 (turn profile), keyed by the English text exactly as written in the code. */
export const ES_PROFILE: Readonly<Record<string, string>> = {
  // The kinds of work (shared/profile.ts CATEGORY_LABEL).
  "Running checks": "Ejecutando checks",
  "Other commands": "Otros comandos",
  // Reading and Editing are the words the thread cards already use, with the same Spanish.
  Reading: "Leyendo",
  Editing: "Editando",
  Web: "Web",
  Subagents: "Subagentes",
  // The same words and the same Spanish as Mission's "waiting for you".
  "Waiting for you": "Te está esperando",
  "Thinking and writing": "Pensando y escribiendo",

  // What cost the most (shared/profile.ts SINK_WORDS).
  "Ran the tests {n} times ({spent} of {total})": "Ejecutó los tests {n} veces ({spent} de {total})",
  "Ran the checks {n} times ({spent} of {total})": "Ejecutó los checks {n} veces ({spent} de {total})",
  "The same command {n} times: {what}": "El mismo comando {n} veces: {what}",
  "Read {what} {n} times": "Leyó {what} {n} veces",
  "Waited {spent} for your answer": "Esperó {spent} tu respuesta",
  "One command took {spent}: {what}": "Un comando tardó {spent}: {what}",

  // The suggestion (shared/profile.ts ADVICE_WORDS).
  "Agents here spend {share}% of their time running a check that takes {run}, {runs} times a turn. A quicker `check` for agents in .faro/config.json, with this one as `fullCheck`, would save about {saved} a turn.":
    "Los agentes de aquí dedican el {share}% de su tiempo a ejecutar un check que tarda {run}, {runs} veces por turno. Un `check` más rápido para los agentes en .faro/config.json, con este como `fullCheck`, ahorraría unos {saved} por turno.",
  "Agents here spend {share}% of their time running {what}, which takes {run}, {runs} times a turn. A quicker `check` for agents in .faro/config.json, with this one as `fullCheck`, would save about {saved} a turn.":
    "Los agentes de aquí dedican el {share}% de su tiempo a ejecutar {what}, que tarda {run}, {runs} veces por turno. Un `check` más rápido para los agentes en .faro/config.json, con este como `fullCheck`, ahorraría unos {saved} por turno.",

  // The bar, the card and Settings (client/profile.tsx).
  "Where the time went": "Dónde se fue el tiempo",
  "Shows what each colour is": "Muestra qué es cada color",
  "Show where a turn's time went": "Mostrar dónde se fue el tiempo de un turno",
  "After each turn over 30 seconds, Faro splits its time into running checks, other commands, reading, editing, the web, subagents, waiting for you, and thinking, and says what cost the most. It reads the turn's timeline on this computer and keeps the last 200 turns per project; no model is called and nothing is sent. Off records nothing more and hides the card; what is stored stays until you forget it.":
    "Después de cada turno de más de 30 segundos, Faro reparte su tiempo entre ejecutar checks, otros comandos, leer, editar, la web, subagentes, esperarte a ti y pensar, y dice qué costó más. Lee el historial del turno en este equipo y guarda los últimos 200 turnos por proyecto; no se llama a ningún modelo ni se envía nada. Desactivado no registra más y oculta la tarjeta; lo guardado se queda hasta que lo olvides.",
  "Nothing recorded yet": "Aún no hay nada registrado",
  "Each turn over 30 seconds adds a line. Kept on this computer only.": "Cada turno de más de 30 segundos suma una línea. Se guarda solo en este equipo.",
  "{n} turns recorded": "{n} turnos registrados",
  "Forget this project's times": "Olvidar los tiempos de este proyecto",
  "Tap again to forget the times": "Toca otra vez para olvidar los tiempos",
  "Forgot the times of {project}.": "Se olvidaron los tiempos de {project}.",
};
