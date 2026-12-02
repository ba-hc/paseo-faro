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

  // Breaks together (1.14): a merge that is clean and whose check fails
  "Breaks together": "Rompen juntas",
  Breaks: "Rompen",
  "{n} clean merges fail the check together": "{n} fusiones limpias fallan la comprobación juntas",
  "Breaks together with {name}": "Rompen juntas con {name}",
  "The merge is clean, but the check fails on the merged files.": "La fusión es limpia, pero la comprobación falla con los archivos fusionados.",
  "Checked before the last changes": "Comprobado antes de los últimos cambios",
  "Show the failing output": "Ver la salida que falla",
  "Hide the failing output": "Ocultar la salida que falla",
  "Each agent gets a note naming the other branch, saying the merge is clean but the check fails together, with the end of the failing output. Nothing is sent until you tap.":
    "Cada agente recibe una nota con la otra rama, que dice que la fusión es limpia pero la comprobación falla con las dos juntas, y el final de la salida que falla. No se envía nada hasta que toques.",

  // Check together
  "Check together": "Comprobar juntas",
  "Check again": "Comprobar de nuevo",
  "Clean merges": "Fusiones limpias",
  "Merges cleanly": "Se fusionan sin conflicto",
  "Merges cleanly with {name}": "Se fusiona sin conflicto con {name}",
  "Checking the merge…": "Comprobando la fusión…",
  "Checking the merge with {name}…": "Comprobando la fusión con {name}…",
  "Passes together": "Pasan la comprobación juntas",
  "Passes together with {name}": "Pasa la comprobación junto con {name}",
  "{name} fails the check on its own": "La comprobación falla solo con {name}",
  "Both fail the check on their own": "La comprobación falla con cada una por separado",
  "Not checked: {why}": "Sin comprobar: {why}",
  "Not checked with {name}: {why}": "Sin comprobar con {name}: {why}",
  "The check couldn't be run.": "No se pudo ejecutar la comprobación.",
  "Runs {command} on the merge in a throwaway copy. Your files and branches aren't touched.": "Ejecuta {command} sobre la fusión en una copia desechable. Tus archivos y ramas no se tocan.",
  // "There is no check to run here." is in lab.ts.

  // Why a pair was not checked (shared/together.ts)
  "Needs git 2.38 or newer.": "Necesita git 2.38 o más reciente.",
  "The check ran past its time limit.": "La comprobación superó su límite de tiempo.",
  "The lab is busy right now. Try again when it finishes.": "El laboratorio está ocupado ahora mismo. Inténtalo de nuevo cuando termine.",
  "The check gave different answers on two runs of the same files, so it can't say.": "La comprobación dio respuestas distintas en dos ejecuciones con los mismos archivos, así que no puede afirmar nada.",
  "The check doesn't start in a copy: a script or tool it needs isn't there.": "La comprobación no arranca en una copia: falta un script o una herramienta que necesita.",
  "The check doesn't start on “{name}” alone, so it can't say who breaks it.": "La comprobación no arranca solo con “{name}”, así que no puede decir quién la rompe.",
  "The check ran past its time limit on “{name}” alone.": "La comprobación superó su límite de tiempo solo con “{name}”.",
  "The check gave different answers on “{name}” alone, so it can't say.": "La comprobación dio respuestas distintas solo con “{name}”, así que no puede afirmar nada.",
  "Couldn't make a copy to run the check in.": "No se pudo hacer una copia donde ejecutar la comprobación.",
  "git couldn't build the merge.": "git no pudo construir la fusión.",
  "The two don't merge cleanly any more.": "Las dos ya no se fusionan sin conflicto.",

  // What the daemon answers to a tap (shown as written when a sentence is missing here)
  "Checking the merge in a throwaway copy. Your files and branches aren't touched.": "Comprobando la fusión en una copia desechable. Tus archivos y ramas no se tocan.",
  "Already checking.": "Ya se está comprobando.",
  "They were checked on these files already.": "Ya se comprobaron con estos archivos.",
  "The collision radar is off.": "El radar de colisiones está desactivado.",
  "Those two don't merge cleanly any more.": "Esas dos ya no se fusionan sin conflicto.",
  "Those two don't conflict any more.": "Esas dos ya no chocan.",
  "This workspace has no branch that merges cleanly with it.": "Este espacio de trabajo no tiene ninguna rama que se fusione sin conflicto con él.",
  "There is no check to run here. Add one line with the command to .faro/check, then trust it.": "Aquí no hay ninguna comprobación que ejecutar. Añade una línea con el comando a .faro/check y confía en ella.",
  "One of them changed since the check. Check them together again first.": "Una de ellas cambió desde la comprobación. Vuelve a comprobarlas juntas primero.",
  "That merge doesn't break any more.": "Esa fusión ya no se rompe.",
  "There was nobody to tell.": "No había a quién avisar.",

  // Settings
  "Check clean merges together after turns": "Comprobar juntas las fusiones limpias tras los turnos",
  "After a turn, builds the merge of two branches that git merges cleanly and runs the project's check on it in a throwaway copy, one pair at a time. Only in a repository whose check Faro may run by itself. It uses your computer, not a model. Off by default.":
    "Tras un turno, construye la fusión de dos ramas que git fusiona sin conflicto y ejecuta en ella la comprobación del proyecto, en una copia desechable y de un par en un par. Solo en un repositorio cuya comprobación Faro puede ejecutar por su cuenta. Usa tu equipo, no un modelo. Desactivado por defecto.",
};
