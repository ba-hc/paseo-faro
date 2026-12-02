/** Spanish for Faro 1.14 (proof in the PR), keyed by the English text exactly as written in the code. */
export const ES_SHIP: Readonly<Record<string, string>> = {
  // How long a turn usually takes (client/eta.tsx)
  "Taking longer than usual": "Está tardando más de lo normal",
  "Usually about {n} s": "Suele tardar unos {n} s",
  "Usually about {n} min": "Suele tardar unos {n} min",
  "Usually about {n} h": "Suele tardar unas {n} h",
  // Settings (client/settings-ship.tsx)
  "Pull requests and timing": "Pull requests y tiempos",
  "Put what Faro checked in the pull request": "Poner en el pull request lo que Faro comprobó",
  "When you open a pull request from the Overview, the agent is asked to end the description with a short block of what Faro itself knows: the check it ran on these exact files (or that it ran on an earlier version, or not at all), whether the new tests are proven, held and skipped tests, secrets and new dependencies, conflicts with other branches and which models worked on it. Faro only reads: it runs nothing for this and sends nothing. Off asks for the description as before.":
    "Al abrir un pull request desde el Resumen, se le pide al agente que termine la descripción con un bloque corto de lo que Faro mismo sabe: la comprobación que ejecutó sobre estos mismos archivos (o que la ejecutó sobre una versión anterior, o que no se ejecutó), si las pruebas nuevas están demostradas, las pruebas omitidas y retenidas, secretos y dependencias nuevas, conflictos con otras ramas y qué modelos trabajaron en ello. Faro solo lee: no ejecuta nada para esto y no envía nada. Desactivado, la descripción se pide como antes.",
  "Say how long a turn usually takes": "Decir cuánto suele tardar un turno",
  "A working card says \"Usually about 6 min\" once Faro has seen five or more turns like it (the same project, kind of work and model), and \"Taking longer than usual\" past the longest of them. Faro keeps the last 40 durations for each on this computer and never sends them anywhere. Time spent waiting for your answer isn't counted.":
    "Una tarjeta en curso dice \"Suele tardar unos 6 min\" cuando Faro ha visto cinco o más turnos como este (el mismo proyecto, tipo de trabajo y modelo), y \"Está tardando más de lo normal\" cuando pasa del más largo. Faro guarda las últimas 40 duraciones de cada uno en este ordenador y nunca las envía. El tiempo que espera tu respuesta no se cuenta.",
};
