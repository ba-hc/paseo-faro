/** Spanish for Faro 1.13 and 1.14 (lab), keyed by the English text exactly as written in the code. */
export const ES_LAB: Readonly<Record<string, string>> = {
  // The Checks tab: the three rows
  "Proof lab": "Laboratorio de pruebas",
  "Prove the tests": "Demostrar los tests",
  "Which turn broke it": "Qué turno lo rompió",
  "Flaky here": "Inestable aquí",
  "Runs the check on a throwaway copy of the old code, twice: with only the new tests (they should fail), then with the whole change (it should pass). Your files and git index aren't touched.":
    "Ejecuta la comprobación en una copia desechable del código anterior, dos veces: solo con los tests nuevos (deberían fallar) y luego con todo el cambio (debería pasar). Tus archivos y el índice de git no se tocan.",
  "Compare with": "Comparar con",
  "Compared with before turn {n}": "Comparado con antes del turno {n}",
  "Compared with where the branch forked": "Comparado con donde se bifurcó la rama",
  "Compared with where the branch forked. Once the agent has worked a turn, Faro can compare with what that turn changed.":
    "Comparado con donde se bifurcó la rama. Cuando el agente haya trabajado un turno, Faro podrá comparar con lo que cambió ese turno.",
  Prove: "Demostrar",
  "Prove the tests: run {command} twice in throwaway copies; nothing in your folder changes": "Demostrar los tests: ejecuta {command} dos veces en copias desechables; nada de tu carpeta cambia",
  Find: "Buscar",
  "Find which turn broke the check": "Buscar qué turno rompió la comprobación",
  "Runs the check before each of the last {n} turns the agent made, and halves the range to find the first one after which it fails: at most {runs} runs, each in a throwaway copy.":
    "Ejecuta la comprobación antes de cada uno de los últimos {n} turnos del agente y va partiendo el rango por la mitad hasta hallar el primero tras el cual falla: como mucho {runs} ejecuciones, cada una en una copia desechable.",
  "Faro keeps the last ten turns of a thread. None here yet.": "Faro guarda los últimos diez turnos de un hilo. Aún no hay ninguno aquí.",
  "No flaky runs seen. Faro notes each check it runs ({n} so far) and says when the same files pass and fail.":
    "No se ha visto ninguna ejecución inestable. Faro anota cada comprobación que ejecuta ({n} hasta ahora) y avisa cuando los mismos archivos pasan y fallan.",
  "Faro notes each check it runs, and says when the same files both pass and fail.": "Faro anota cada comprobación que ejecuta y avisa cuando los mismos archivos pasan y fallan.",
  "Flaky here: it passed and failed on the same files ({times})": "Inestable aquí: pasó y falló con los mismos archivos ({times})",
  "Flaky in a copy: it passed and failed on the same files ({times})": "Inestable en una copia: pasó y falló con los mismos archivos ({times})",
  "{time} pass": "{time} pasó",
  "{time} fail": "{time} falló",
  Flaky: "Inestable",

  // A job under way
  "Making a copy of the repo": "Haciendo una copia del repositorio",
  "Running the check with only the new tests": "Ejecutando la comprobación solo con los tests nuevos",
  "Running the check with the whole change": "Ejecutando la comprobación con todo el cambio",
  "Running it again to be sure": "Ejecutándola otra vez para estar seguros",
  "Running the check on the files as they are now": "Ejecutando la comprobación con los archivos como están ahora",
  "Running the check before turn {n} of {of}": "Ejecutando la comprobación antes del turno {n} de {of}",
  "Running one state again to be sure": "Ejecutando un estado otra vez para estar seguros",
  "Stopping…": "Deteniendo…",
  "Stop now; the copy is removed": "Detener ahora; la copia se borra",

  // The result of a proof
  "Tests:": "Tests:",
  "and {n} more": "y {n} más",
  "Without the change: passed in {s} s": "Sin el cambio: pasó en {s} s",
  "Without the change: failed in {s} s": "Sin el cambio: falló en {s} s",
  "With the change: passed in {s} s": "Con el cambio: pasó en {s} s",
  "With the change: failed in {s} s": "Con el cambio: falló en {s} s",
  "The last lines of the run on the old code": "Las últimas líneas de la ejecución con el código anterior",
  "What failed with the change": "Qué falló con el cambio",
  "This check has passed and failed on these same files before.": "Esta comprobación ya pasó y falló antes con estos mismos archivos.",
  "Tell the agent": "Avisar al agente",
  Told: "Avisado",
  "Tell the agent: send it the lines that failed": "Avisar al agente: enviarle las líneas que fallaron",
  "Tell the agent: ask for a test that fails before the change and passes after it": "Avisar al agente: pedirle un test que falle antes del cambio y pase después",
  "Tell the agent: which turn broke it, what changed and what failed": "Avisar al agente: qué turno lo rompió, qué cambió y qué falló",
  "Sends the lines that failed. It goes in at the end of the turn if the agent is working.": "Envía las líneas que fallaron. Entra al final del turno si el agente está trabajando.",
  "Asks for a test that fails before the change and passes after it. It goes in at the end of the turn if the agent is working.":
    "Pide un test que falle antes del cambio y pase después. Entra al final del turno si el agente está trabajando.",

  // The verdicts
  Proven: "Demostrado",
  "Not proven": "No demostrado",
  Broken: "Roto",
  Inconclusive: "No concluyente",
  "No tests changed": "No cambió ningún test",
  "Only tests changed": "Solo cambiaron tests",
  "No check to run": "No hay comprobación que ejecutar",
  "The tests fail on the old code and pass with the change.": "Los tests fallan con el código anterior y pasan con el cambio.",
  "The tests pass without the change, so they don't show it works.": "Los tests pasan sin el cambio, así que no demuestran que funcione.",
  "The tests pass on their own, but the check fails once the change is applied.": "Los tests pasan solos, pero la comprobación falla al aplicar el cambio.",
  "The check ran past its time limit in the copy, so it proves nothing.": "La comprobación superó su límite de tiempo en la copia, así que no demuestra nada.",
  "The check gave different answers on two runs of the same files, so what it says about the change can't be trusted.":
    "La comprobación dio respuestas distintas en dos ejecuciones con los mismos archivos, así que no se puede fiar de lo que dice sobre el cambio.",
  "The check fails with the whole change too. Faro can't tell a bad test from a copy that lacks something your folder has (ignored files, secrets, services).":
    "La comprobación también falla con todo el cambio. Faro no distingue un test malo de una copia a la que le falta algo que tu carpeta tiene (archivos ignorados, secretos, servicios).",
  "The check doesn't start in the copy: a script or tool it needs isn't there (the change may be what adds it), so there is nothing to compare.": "La comprobación no arranca en la copia: le falta un script o una herramienta que necesita (puede que el cambio sea lo que lo añade), así que no hay nada que comparar.",
  "There is no check to run here.": "Aquí no hay ninguna comprobación que ejecutar.",
  "Nothing changed since that point, so there are no tests to prove.": "No cambió nada desde ese punto, así que no hay tests que demostrar.",
  "No test file changed, so there is nothing to prove.": "No cambió ningún archivo de tests, así que no hay nada que demostrar.",
  "Tests were only removed, so there is nothing to prove.": "Solo se quitaron tests, así que no hay nada que demostrar.",
  "Only tests changed: there is no change for them to prove.": "Solo cambiaron tests: no hay un cambio que ellos demuestren.",
  "Faro has no kept turn for this folder. Choose Branch to compare with where the branch forked.": "Faro no guarda ningún turno de esta carpeta. Elige Rama para comparar con donde se bifurcó la rama.",
  "There is no main branch to compare with here.": "Aquí no hay una rama principal con la que comparar.",

  // The result of a search
  "Turn {n}": "Turno {n}",
  "Turn {n} broke it": "El turno {n} lo rompió",
  "It passes now": "Ahora pasa",
  "Passes now": "Ahora pasa",
  "No culprit": "Sin culpable",
  "It already failed before the last {n} turns": "Ya fallaba antes de los últimos {n} turnos",
  "What failed right after it": "Qué falló justo después",
  "What changed between the two (git diff --stat)": "Qué cambió entre los dos (git diff --stat)",
  "{n} runs in throwaway copies.": "{n} ejecuciones en copias desechables.",
  "1 file git doesn't track yet is in no copy but the one for now.": "1 archivo que git aún no sigue está solo en la copia de ahora.",
  "{n} files git doesn't track yet are in no copy but the one for now.": "{n} archivos que git aún no sigue están solo en la copia de ahora.",
  "Restore before turn {n}": "Restaurar antes del turno {n}",
  "Restore files to before turn {n}; an undo waits for a few seconds": "Restaurar los archivos a antes del turno {n}; queda un deshacer unos segundos",
  "That turn is no longer kept.": "Ese turno ya no se guarda.",
  "The check passes on the files as they are now, in a clean copy.": "La comprobación pasa con los archivos como están ahora, en una copia limpia.",
  "The check fails on the files from before the oldest turn Faro kept.": "La comprobación falla con los archivos de antes del turno más antiguo que Faro guardó.",
  "It passes just before that turn and fails right after it.": "Pasa justo antes de ese turno y falla justo después.",
  "The check gave different answers on two runs of the same files, so the search can't tell.": "La comprobación dio respuestas distintas en dos ejecuciones con los mismos archivos, así que la búsqueda no puede decidir.",
  "The check ran past its time limit in a copy.": "La comprobación superó su límite de tiempo en una copia.",
  "The check doesn't start on the oldest state Faro kept: a script or tool it needs isn't there yet.": "La comprobación no arranca en el estado más antiguo que Faro guardó: le falta un script o una herramienta que necesita.",
  "There are no turns to look through.": "No hay turnos entre los que buscar.",

  // What the daemon answers to a tap
  "Running the check in throwaway copies. Your files aren't touched.": "Ejecutando la comprobación en copias desechables. Tus archivos no se tocan.",
  "Running the check on the turns Faro kept, in throwaway copies. Your files aren't touched.": "Ejecutando la comprobación en los turnos que Faro guardó, en copias desechables. Tus archivos no se tocan.",
  "Stopping.": "Deteniendo.",
  "Nothing is running here.": "Aquí no se está ejecutando nada.",
  "The lab is already running here.": "El laboratorio ya se está ejecutando aquí.",
  "The lab is already running in this repository. It takes one job at a time.": "El laboratorio ya se está ejecutando en este repositorio. Hace un trabajo a la vez.",
  "The lab is busy with 2 jobs in other repositories. Try again when one finishes.": "El laboratorio está ocupado con 2 trabajos en otros repositorios. Inténtalo cuando acabe uno.",
  "This folder isn't in a git repository, so there is nothing to copy.": "Esta carpeta no está en un repositorio git, así que no hay nada que copiar.",
  "Faro has no kept turn for this folder to look through.": "Faro no guarda ningún turno de esta carpeta entre los que buscar.",
  "That agent is gone.": "Ese agente ya no está.",
  "There is no result to send.": "No hay ningún resultado que enviar.",
  "This result has nothing to tell the agent.": "Este resultado no tiene nada que decirle al agente.",
  "Sent to the agent.": "Enviado al agente.",
  "Queued for when the turn ends.": "En cola para cuando acabe el turno.",
  "That is already queued for the agent.": "Eso ya está en la cola del agente.",
  "The folder must be an absolute path.": "La carpeta debe ser una ruta absoluta.",
  "Faro is restarting.": "Faro se está reiniciando.",

  // Do the tests bite?
  "Do the tests bite?": "¿Tienen dientes los tests?",
  "Breaks your change in a few small ways and runs the check; tests that still pass missed it.":
    "Rompe tu cambio de unas pocas formas pequeñas y ejecuta la comprobación; los tests que aun así pasan no lo notaron.",
  "It breaks lines the last turn added. Change that under Prove the tests.": "Rompe líneas que añadió el último turno. Cámbialo en Demostrar los tests.",
  "It breaks lines the branch added since it forked. Change that under Prove the tests.": "Rompe líneas que añadió la rama desde que se bifurcó. Cámbialo en Demostrar los tests.",
  Probe: "Sondear",
  "Probe the tests: break your change in a few small ways and run {command} after each; nothing in your folder changes":
    "Sondear los tests: rompe tu cambio de unas pocas formas pequeñas y ejecuta {command} tras cada una; nada de tu carpeta cambia",
  "One run of the check per change, in a throwaway copy: 15 minutes at most. Nothing is pushed or sent, and your files aren't touched.":
    "Una ejecución de la comprobación por cambio, en una copia desechable: 15 minutos como mucho. No se sube ni se envía nada y tus archivos no se tocan.",
  "Running the check on your files as they are": "Ejecutando la comprobación con tus archivos como están",
  "Running the check with small change {n} of {of}": "Ejecutando la comprobación con el cambio pequeño {n} de {of}",
  "Caught {c} of {n}": "Detectados {c} de {n}",
  "{s} s a run": "{s} s por ejecución",
  "Slipped through": "Se colaron",
  "1 change stopped the code compiling, so it isn't counted.": "1 cambio impidió que el código compilara, así que no se cuenta.",
  "{n} changes stopped the code compiling, so they aren't counted.": "{n} cambios impidieron que el código compilara, así que no se cuentan.",
  "Not tried: {n}": "Sin probar: {n}",
  "Tell the agent: ask for tests that would fail on these changes": "Avisar al agente: pedirle tests que fallen con estos cambios",
  "Asks for tests that would fail on exactly these changes, without changing the code under test. It goes in at the end of the turn if the agent is working.":
    "Pide tests que fallen justo con estos cambios, sin tocar el código que se prueba. Entra al final del turno si el agente está trabajando.",
  // The kinds of change
  Comparison: "Comparación",
  Equality: "Igualdad",
  "And / or": "Y / o",
  "True / false": "Verdadero / falso",
  Not: "Negación",
  Condition: "Condición",
  "Plus / minus": "Más / menos",
  Number: "Número",
  // The verdicts of a probe
  "The tests bite": "Los tests tienen dientes",
  "Some slipped through": "Algunos se colaron",
  "The tests don't bite": "Los tests no tienen dientes",
  "Nothing to probe": "Nada que sondear",
  "Nothing to break": "Nada que romper",
  "Every change Faro made broke the check.": "Todos los cambios que hizo Faro rompieron la comprobación.",
  "The check still passed with some of the changes: no test notices them.": "La comprobación siguió pasando con algunos de los cambios: ningún test los nota.",
  "The check still passed with every change, so these tests wouldn't notice the code going wrong.":
    "La comprobación siguió pasando con todos los cambios, así que estos tests no notarían que el código falla.",
  "The check fails before any change, so there's nothing to probe.": "La comprobación falla antes de cualquier cambio, así que no hay nada que sondear.",
  "Nothing changed since that point, so there is nothing to break.": "No cambió nada desde ese punto, así que no hay nada que romper.",
  "Nothing in what changed is a line Faro can break safely. It only breaks code that was added, never tests, comments or strings.":
    "Nada de lo que cambió es una línea que Faro pueda romper con seguridad. Solo rompe código añadido, nunca tests, comentarios ni cadenas de texto.",
  "The check passed on the files as they are, then failed on those same files, so what it caught can't be trusted.":
    "La comprobación pasó con los archivos tal como están y luego falló con esos mismos archivos, así que no se puede fiar de lo que detectó.",
  "The check ran past its time limit on the files as they are, so it can't be probed.": "La comprobación superó su límite de tiempo con los archivos tal como están, así que no se puede sondear.",
  "Every change Faro tried stopped the code compiling, so none of them tested the tests.": "Todos los cambios que Faro probó impidieron que el código compilara, así que ninguno puso a prueba los tests.",
  "Faro ran out of time before it could try any change.": "A Faro se le acabó el tiempo antes de poder probar ningún cambio.",
  "Breaking your change in a few small ways and running the check in throwaway copies. Your files aren't touched.":
    "Rompiendo tu cambio de unas pocas formas pequeñas y ejecutando la comprobación en copias desechables. Tus archivos no se tocan.",

  // Settings
  "Changes to try when probing the tests": "Cambios que probar al sondear los tests",
  "How many lines of your change it breaks, one small change each, running the check in a throwaway copy after every one. More is slower: each run takes as long as your check does, and the whole probe stops after about 15 minutes. It runs only when you tap Probe; your files aren't touched and nothing is sent.":
    "Cuántas líneas de tu cambio rompe, un cambio pequeño en cada una, ejecutando la comprobación en una copia desechable tras cada uno. Más es más lento: cada ejecución tarda lo que tarda tu comprobación y todo el sondeo se detiene tras unos 15 minutos. Solo se ejecuta cuando pulsas Sondear; tus archivos no se tocan y no se envía nada.",
  "Prove the tests after a turn": "Demostrar los tests tras un turno",
  "After turns that change tests and code": "Tras turnos que cambian tests y código",
  "After a turn that changed both tests and code, in a repo whose check Faro may run on its own, it runs that check twice in throwaway copies: with only the new tests (they should fail) and with the whole change. A new turn meanwhile drops the result. Nothing is pushed or sent, and your files aren't touched. Off by default: it uses your machine's time.":
    "Tras un turno que cambió tests y código, en un repo cuya comprobación Faro puede ejecutar por su cuenta, la ejecuta dos veces en copias desechables: solo con los tests nuevos (deberían fallar) y con todo el cambio. Si empieza un turno nuevo mientras tanto, el resultado se descarta. No se sube ni se envía nada y tus archivos no se tocan. Desactivado por defecto: usa tiempo de tu equipo.",
};
