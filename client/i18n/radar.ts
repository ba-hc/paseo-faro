/** Spanish for Faro 1.13 (radar), keyed by the English text exactly as written in the code. */
export const ES_RADAR: Readonly<Record<string, string>> = {
  // Chip, strip and card
  Conflicts: "Conflictos",
  "No conflicts": "Sin conflictos",
  Radar: "Radar",
  "Collision radar: {n} pairs of branches will conflict": "Radar de colisiones: {n} pares de ramas van a chocar",
  "Collision radar: no conflicts": "Radar de colisiones: sin conflictos",
  "No conflicts between {n} branches": "Sin conflictos entre {n} ramas",
  "Collision radar needs git 2.38 or newer.": "El radar de colisiones necesita git 2.38 o más reciente.",
  "1 workspace has too many changes to read quickly and was left out.": "1 espacio de trabajo tiene demasiados cambios para leerlos rápido y se dejó fuera.",
  "{n} workspaces have too many changes to read quickly and were left out.": "{n} espacios de trabajo tienen demasiados cambios para leerlos rápido y se dejaron fuera.",
  "conflicts with main": "choca con main",
  "will conflict with": "va a chocar con",
  "Open {name}": "Abrir {name}",
  Open: "Abrir",
  Told: "Avisado",

  // What the two did
  "both edit": "los dos editan",
  "one deletes what the other edits": "uno borra lo que el otro edita",
  "both add it": "los dos lo añaden",
  "one renames what the other changes": "uno renombra lo que el otro cambia",
  "they clash in the folder layout": "chocan en la estructura de carpetas",
  "they clash in several ways": "chocan de varias formas",

  // Since, and who merges first
  "just now": "ahora mismo",
  "since {time}": "desde hace {time}",
  "{n} min": "{n} min",
  "{n} h": "{n} h",
  "{n} d": "{n} d",
  "Merge “{name}” first": "Fusiona “{name}” primero",
  "Rebase “{name}” onto main": "Rebasa “{name}” sobre main",
  "Main is never asked to move: the branch adapts.": "A main nunca se le pide que se mueva: la rama se adapta.",
  "It is finished; the other is still working.": "Ya terminó; la otra sigue trabajando.",
  "It changes fewer lines, so it is the easier one to land first.": "Cambia menos líneas, así que es la más fácil de integrar primero.",
  "Neither is ahead: either order works.": "Ninguna va por delante: sirve cualquier orden.",

  // Sentences on the Overview card
  "Will conflict with “{name}” in {file}": "Va a chocar con “{name}” en {file}",
  "Will conflict with “{name}” in {file} and {n} more": "Va a chocar con “{name}” en {file} y {n} más",
  "Conflicts with main in {file}": "Choca con main en {file}",
  "Conflicts with main in {file} and {n} more": "Choca con main en {file} y {n} más",

  // Tell both
  "Tell both": "Avisar a ambos",
  "Tell it": "Avisarle",
  "Each agent gets a note naming the other branch, the files, and what the other changed in them. Nothing is sent until you tap.": "Cada agente recibe una nota con la otra rama, los archivos y lo que la otra cambió en ellos. No se envía nada hasta que toques.",
  "There is no thread here to tell.": "Aquí no hay ningún hilo al que avisar.",
  "Told both.": "Avisaste a ambos.",
  "Told both. {n} will read it when its turn ends.": "Avisaste a ambos. {n} lo leerá cuando termine su turno.",
  "Told it.": "Se lo dijiste.",
  "Told it. It will read it when its turn ends.": "Se lo dijiste. Lo leerá cuando termine su turno.",

  // Settings
  "Collision radar": "Radar de colisiones",
  "Watch for branches that will conflict": "Vigilar ramas que van a chocar",
  "Compares the workspaces of one repository, and the default branch, with git on this computer: no model, no network, nothing in your files or index changes. Shows in Mission Control and in each workspace's Overview.":
    "Compara los espacios de trabajo de un repositorio, y la rama principal, con git en este equipo: sin modelo, sin red, y sin cambiar nada de tus archivos ni de tu índice. Aparece en Mission Control y en el Resumen de cada espacio.",
  "When two branches will conflict": "Cuando dos ramas vayan a chocar",
  "Only show it leaves the Tell both button to you. Tell both agents sends each lead agent a note, once, when the conflict appears; a note wakes an agent, so it uses its model. Off by default.":
    "«Solo mostrarlo» te deja el botón Avisar a ambos. «Avisar a ambos agentes» envía a cada agente principal una nota, una vez, cuando aparece el conflicto; una nota despierta a un agente, así que usa su modelo. Desactivado por defecto.",
  "Only show it": "Solo mostrarlo",
  "Tell both agents": "Avisar a ambos agentes",
};
