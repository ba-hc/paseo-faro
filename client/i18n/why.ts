/** Spanish for Faro 1.14 (provenance), keyed by the English text exactly as written in the code. */
export const ES_WHY: Readonly<Record<string, string>> = {
  // The line under a commit
  "by {who}": "de {who}",
  "maybe by {who}": "quizá de {who}",
  // The Why screen
  Why: "Por qué",
  "Which thread made a line, and what it was asked": "Qué hilo hizo una línea y qué se le pidió",
  "A file, or a file and a line: src/app.ts:42": "Un archivo, o un archivo y una línea: src/app.ts:42",
  "Provenance is off, so new commits aren't recorded. Turn it on in Settings.": "La procedencia está apagada, así que los commits nuevos no se registran. Enciéndela en Ajustes.",
  "Open Why from a project": "Abre Por qué desde un proyecto",
  "Type /why in a project's workspace, so it knows which repository to read.": "Escribe /why en el espacio de trabajo de un proyecto, para que sepa qué repositorio leer.",
  "Name a file": "Nombra un archivo",
  "Add a line after a colon to ask about one line: src/app.ts:42. Without one you get the file's last five commits.": "Añade una línea tras dos puntos para preguntar por una sola línea: src/app.ts:42. Sin ella ves los últimos cinco commits del archivo.",
  "Couldn't read the answer": "No se pudo leer la respuesta",
  "The daemon didn't answer. Try again in a moment.": "El daemon no respondió. Inténtalo de nuevo en un momento.",
  "Open the thread": "Abrir el hilo",
  "Read from git and from what Faro kept on this machine. No model is asked and nothing is sent.": "Se lee de git y de lo que Faro guardó en esta máquina. No se consulta ningún modelo y no se envía nada.",
  // Settings
  Provenance: "Procedencia",
  "Record which thread made each commit": "Registrar qué hilo hizo cada commit",
  "When a turn ends, the commits it made are noted on this machine (~/.paseo/faro-provenance.jsonl, the newest 20,000): which thread and model, and what it was asked. Agents of the project can ask faro_why about a line, you can with /why, and the Overview's commits show their thread. Nothing in your repository changes and nothing is sent anywhere; no model reads it. Off records nothing more and gives new agents no faro_why; what is stored stays.":
    "Cuando termina un turno, los commits que hizo se anotan en esta máquina (~/.paseo/faro-provenance.jsonl, los 20.000 más recientes): qué hilo y qué modelo, y qué se le pidió. Los agentes del proyecto pueden preguntar a faro_why por una línea, tú puedes con /why, y los commits del Resumen muestran su hilo. Nada de tu repositorio cambia y nada se envía a ningún sitio; ningún modelo lo lee. Apagado, no registra nada más y los agentes nuevos no tienen faro_why; lo guardado se queda.",
  "Write a git note on each commit": "Escribir una nota de git en cada commit",
  "Adds a short note under refs/notes/faro on each commit a thread made, so git log --notes=faro shows it. This changes your repository (a new ref). The notes stay local: Faro never pushes them, and git doesn't either unless you push refs/notes/faro yourself.":
    "Añade una nota corta bajo refs/notes/faro en cada commit que hizo un hilo, y git log --notes=faro la muestra. Esto cambia tu repositorio (una referencia nueva). Las notas se quedan en local: Faro nunca las sube, y git tampoco salvo que subas refs/notes/faro tú.",
};
