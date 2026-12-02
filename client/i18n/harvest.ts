/** Spanish for Faro 1.13 (harvest), keyed by the English text exactly as written in the code. */
export const ES_HARVEST: Readonly<Record<string, string>> = {
  // The list
  Someday: "Algún día",
  "Uses quota that would expire": "Usa la cuota que se perdería",
  "Runs only when you tap": "Solo se ejecuta cuando tú lo pides",
  "Small tasks for when there's spare capacity. When a plan's quota is about to reset unused, Faro can start the oldest one in its own worktree. It never pushes.":
    "Tareas pequeñas para cuando sobre capacidad. Cuando la cuota de un plan está a punto de reiniciarse sin usar, Faro puede empezar la más antigua en su propio worktree. Nunca hace push.",
  "Nothing waits. Add something small you'd like done some day.": "No hay nada en espera. Añade algo pequeño que te gustaría tener hecho algún día.",
  "Something to do when there's spare capacity": "Algo que hacer cuando sobre capacidad",
  "Folder {name}": "Carpeta {name}",
  "Open a project in Paseo first: a task needs a folder to work in.": "Abre antes un proyecto en Paseo: una tarea necesita una carpeta donde trabajar.",
  "Added to Someday.": "Añadida a Algún día.",
  "Started on {lane}.": "Empezada en {lane}.",
  "Starts it now in its own worktree, on the best model your plan includes. It never pushes.": "La empieza ya en su propio worktree, con el mejor modelo que incluye tu plan. Nunca hace push.",
  "Someday: {n} waiting": "Algún día: {n} en espera",
  // What a run came to
  "Changed nothing": "No cambió nada",
  "Changed files, the check passes": "Cambió archivos y el check pasa",
  "Changed files, the check fails": "Cambió archivos y el check falla",
  "Changed files, no check ran": "Cambió archivos; no se ejecutó ningún check",
  "The run failed": "La ejecución falló",
  // The quota, in a line
  "{h} h {m} min": "{h} h {m} min",
  "{n}-hour window": "ventana de {n} horas",
  "weekly window": "ventana semanal",
  "daily window": "ventana diaria",
  "monthly window": "ventana mensual",
  "the {n}-hour window": "la ventana de {n} horas",
  "the week": "la semana",
  "the day": "el día",
  "the month": "el mes",
  "{plan}: the {name} resets in {time} with {left} % left": "{plan}: la {name} se reinicia en {time} y le queda un {left} %",
  "{short} would keep {n} %": "{short} se quedaría con un {n} %",
  "{head}; {keeps}": "{head}; {keeps}",
  "{line} — would harvest": "{line} — se aprovecharía",
  "{line} — could harvest once it is on": "{line} — se podría aprovechar al activarlo",
  "how much is left of {short} isn't reported": "no se informa de cuánto queda en {short}",
  "{short} has only {n} % left to run in": "{short} solo tiene un {n} % para trabajar",
  "{short} would drop to {n} %; Faro keeps at least {need} %": "{short} bajaría a un {n} %; Faro deja al menos un {need} %",
  "{head}, but {why}": "{head}, pero {why}",
  // Settings
  "Use quota that would expire": "Usar la cuota que se perdería",
  "When a plan's window (the 5-hour one, say) is about to reset with plenty left, and its longer windows can spare it, Faro starts the oldest task of your Someday list in its own worktree, unattended, on that plan. It starts a model on its own, so it is off by default. Only models your plan already includes, never per-use or extra credits, never a push. What it changes waits on its branch and shows in the morning digest.":
    "Cuando una ventana de un plan (la de 5 horas, por ejemplo) está a punto de reiniciarse con mucho por usar, y sus ventanas más largas pueden permitírselo, Faro empieza la tarea más antigua de tu lista Algún día en su propio worktree, sin supervisión, con ese plan. Arranca un modelo por su cuenta, así que viene desactivado. Solo modelos que tu plan ya incluye, nunca de pago por uso ni con créditos extra, nunca un push. Lo que cambie espera en su rama y sale en el resumen de la mañana.",
  "Least left in the window": "Mínimo que debe quedar en la ventana",
  "A window is used only with at least this share left. The longer windows, the week for one, must also keep a margin after the run.":
    "Una ventana se usa solo si le queda al menos esta parte. Las ventanas más largas, la semana por ejemplo, también deben conservar un margen después de la ejecución.",
  "Minutes before it resets": "Minutos antes del reinicio",
  "A window is used only when it resets within this time.": "Una ventana se usa solo cuando se reinicia dentro de este tiempo.",
  "Runs a day, at most": "Ejecuciones al día, como máximo",
  "How many tasks Faro starts on its own in 24 hours, two at a time at most and one per plan. Run now isn't counted.":
    "Cuántas tareas empieza Faro por su cuenta en 24 horas, dos a la vez como máximo y una por plan. Ejecutar ahora no cuenta.",
  "Quota right now": "Cuota ahora mismo",
  "Nothing to harvest now": "Nada que aprovechar ahora",
  "{waiting} waiting in Someday · {used} of {daily} runs today": "{waiting} en espera en Algún día · {used} de {daily} ejecuciones hoy",
};
