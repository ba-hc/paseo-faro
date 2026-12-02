/** Spanish for Faro 1.16 (affected tests), keyed by the English text exactly as written in the code. */
export const ES_AFFECTED: Readonly<Record<string, string>> = {
  // The card
  "Tests for this change": "Tests para este cambio",
  "Which test files import the code that changed, read from the repo's imports on this computer. No model, and nothing runs until you tap.":
    "Qué archivos de test importan el código que cambió, leído de los imports del repositorio en este equipo. Sin modelo, y no se ejecuta nada hasta que toques.",
  "Compare with": "Comparar con",
  "Last turn": "Último turno",
  Branch: "Rama",
  Loading: "Cargando",

  // The tag
  "Too big to map": "Demasiado grande para mapear",
  "Run everything": "Ejecuta todo",
  "No test file reaches it": "Ningún test lo alcanza",
  "1 test file": "1 archivo de test",
  "{n} test files": "{n} archivos de test",

  // The list
  "1 test file reaches this change": "1 archivo de test alcanza este cambio",
  "{n} test files reach this change": "{n} archivos de test alcanzan este cambio",
  "1 file changed": "1 archivo cambiado",
  "{n} files changed": "{n} archivos cambiados",
  "{path}: show how it reaches the change": "{path}: ver cómo llega al cambio",
  "This test file changed itself.": "Este archivo de test cambió él mismo.",
  "and {n} more": "y {n} más",
  "Show fewer": "Mostrar menos",
  "Show all ({n})": "Mostrar todos ({n})",
  "Run the project check above rather than a subset.": "Ejecuta la comprobación del proyecto de arriba en vez de un subconjunto.",

  // The command and its buttons
  "Runs:": "Ejecuta:",
  "Run these": "Ejecutar estos",
  "Run these: run the command once in a throwaway copy; nothing in your folder changes": "Ejecutar estos: ejecuta el comando una vez en una copia desechable; nada de tu carpeta cambia",
  Told: "Avisado",
  "Tell the agent": "Avisar al agente",
  "Tell the agent: run the project check rather than a subset": "Avisar al agente: ejecutar la comprobación del proyecto en vez de un subconjunto",
  "Tell the agent: run these test files while it works and the project check at the end": "Avisar al agente: ejecutar estos archivos de test mientras trabaja y la comprobación del proyecto al final",
  "One run, in a throwaway copy: 5 minutes at most. Nothing is pushed or sent, and your files aren't touched. Tell the agent goes in at the end of the turn if it is working.":
    "Una ejecución, en una copia desechable: 5 minutos como máximo. No se envía nada a ningún sitio y tus archivos no se tocan. Avisar al agente entra al final del turno si está trabajando.",
  "Found through imports. A test that runs your code as a program, or reads a file when it runs, isn't linked to it this way.":
    "Encontrados por los imports. Un test que ejecuta tu código como programa, o lee un archivo al ejecutarse, no queda enlazado así.",

  // A run
  "Making a copy of the repo": "Haciendo una copia del repositorio",
  "Running the tests that reach your change": "Ejecutando los tests que alcanzan tu cambio",
  "Stopping…": "Deteniendo…",
  Stop: "Detener",
  "Stop now; the copy is removed": "Detener ahora; la copia se borra",
  "Passed in {s} s": "Superada en {s} s",
  "Failed in {s} s": "Falló en {s} s",
  "Timed out after 5 min": "Se agotó el tiempo tras 5 min",
  "1 test file ran, in a copy of your files": "Se ejecutó 1 archivo de test, en una copia de tus archivos",
  "{n} test files ran, in a copy of your files": "Se ejecutaron {n} archivos de test, en una copia de tus archivos",
  "What the command printed": "Qué imprimió el comando",
  "A copy has no ignored files such as .env, so a failure can come from that.": "Una copia no tiene los archivos ignorados, como .env, así que un fallo puede venir de eso.",

  // Settings
  "Give agents faro_affected": "Dar faro_affected a los agentes",
  "An agent in a git project can ask faro_affected which test files import the code it changed, with the command that runs just those, so it runs those while it works and the project check once at the end. Read from the repository's imports on this computer; no model reads it and nothing is sent. The Checks tab shows the same list and doesn't depend on this. Off gives new agents no faro_affected.":
    "Un agente en un proyecto git puede preguntar a faro_affected qué archivos de test importan el código que cambió, con el comando que ejecuta solo esos, para ejecutarlos mientras trabaja y la comprobación del proyecto una sola vez al final. Se lee de los imports del repositorio en este equipo; ningún modelo lo lee y no se envía nada. La pestaña Comprobaciones muestra la misma lista y no depende de esto. Apagado, los agentes nuevos no tienen faro_affected.",

  // Why "run everything" (shared/affected.ts)
  "{file} changed, and every test depends on it": "{file} cambió y todos los tests dependen de él",
  "{file} changed, so every test may run on other dependencies": "{file} cambió, así que todos los tests pueden ejecutarse con otras dependencias",
  "{file} is a test helper no test imports (a setup file, perhaps), so any test may depend on it":
    "{file} es un auxiliar de tests que ningún test importa (quizá un archivo de preparación), así que cualquier test puede depender de él",
  "{n} test files reach this change, more than one command takes": "{n} archivos de test alcanzan este cambio, más de los que cabe en un comando",
  "{file} is Rust, whose unit tests live in the same file, so Faro can't tell which ones it reaches": "{file} es Rust, cuyos tests unitarios viven en el mismo archivo, así que Faro no sabe cuáles alcanza",
  "{file} changed, and it applies to every test": "{file} cambió y se aplica a todos los tests",

  // Why there is nothing, or no command (shared/affected.ts)
  "Nothing changed here, so there are no tests to pick.": "No cambió nada aquí, así que no hay tests que elegir.",
  "No test file imports the code that changed. A test that runs it as a program, or reads a file when it runs, isn't found this way.":
    "Ningún archivo de test importa el código que cambió. Un test que lo ejecuta como programa, o lee un archivo al ejecutarse, no se encuentra así.",
  "Faro found no test runner here, so it can only list the files.": "Faro no encontró ningún ejecutor de tests aquí, así que solo puede listar los archivos.",
  "Some of these files aren't run by a runner Faro found, so they are listed without a command.": "Algunos de estos archivos no los ejecuta ningún ejecutor que Faro haya encontrado, así que se listan sin comando.",
  "A test path has characters Faro won't put in a command line, so it names no command.": "Una ruta de test tiene caracteres que Faro no pone en una línea de comandos, así que no propone ningún comando.",
  "Faro has no kept turn for this folder. Choose Branch to compare with where the branch forked.": "Faro no guarda ningún turno de esta carpeta. Elige Rama para comparar con donde se bifurcó la rama.",
  "There is no main branch to compare with here, so this is only what isn't committed yet.": "No hay rama principal con la que comparar aquí, así que esto es solo lo que aún no está confirmado.",
  "This repository has no commit yet.": "Este repositorio aún no tiene ningún commit.",
  "This repo's .faro files aren't trusted yet. Trust them on the repo's card first.": "Los archivos .faro de este repositorio aún no son de confianza. Confía en ellos primero en la tarjeta del repositorio.",
  "This folder isn't in a git repository, so there is nothing to compare.": "Esta carpeta no está en un repositorio git, así que no hay nada que comparar.",
  "Too big to map: this folder has more than {n} source files.": "Demasiado grande para mapear: esta carpeta tiene más de {n} archivos de código.",
  "Too big to map: reading the imports took too long.": "Demasiado grande para mapear: leer los imports tardó demasiado.",
  "Too big to map: git lists too many files here.": "Demasiado grande para mapear: git lista demasiados archivos aquí.",

  // What the daemon says after a tap
  "Running the tests that reach your change in a throwaway copy. Your files aren't touched.": "Ejecutando los tests que alcanzan tu cambio en una copia desechable. Tus archivos no se tocan.",
  "Faro is already running tests here.": "Faro ya está ejecutando tests aquí.",
  "There are no test files to run for this change.": "No hay archivos de test que ejecutar para este cambio.",
  "There is nothing to send: no test file reaches this change.": "No hay nada que enviar: ningún archivo de test alcanza este cambio.",
  "Faro is restarting.": "Faro se está reiniciando.",
  "The folder must be an absolute path.": "La carpeta debe ser una ruta absoluta.",
  "This folder isn't in a git repository, so there is nothing to copy.": "Esta carpeta no está en un repositorio git, así que no hay nada que copiar.",
  "Nothing is running here.": "Aquí no se está ejecutando nada.",
  "Stopping.": "Deteniendo.",
  "That agent is gone.": "Ese agente ya no está.",
  "Sent to the agent.": "Enviado al agente.",
  "Queued for when the turn ends.": "En cola para cuando acabe el turno.",
  "That is already queued for the agent.": "Eso ya está en la cola del agente.",
  "Couldn't reach the agent.": "No se pudo contactar con el agente.",
};
