/** Spanish for Faro 1.16 (fragile files), keyed by the English text exactly as written in the code. */
export const ES_FRAGILE: Readonly<Record<string, string>> = {
  // The card
  "Handle with care": "Con cuidado",
  "Handle with care: 1 file that broke often": "Con cuidado: 1 archivo que falló a menudo",
  "Handle with care: {n} files that broke often": "Con cuidado: {n} archivos que fallaron a menudo",
  "This change touches files that were fixed again and again, or soon after a change.": "Este cambio toca archivos que se arreglaron una y otra vez, o poco después de un cambio.",
  "From this repo's history; nothing leaves your machine.": "Del historial de este repositorio; nada sale de tu equipo.",
  Fragile: "Frágil",
  Watch: "Vigilar",
  "Why, and the last fixes": "Por qué, y los últimos arreglos",
  "{n} more files not shown.": "Otros {n} archivos sin mostrar.",

  // Tell the agent (the other strings of this button are in ripple.ts and lab.ts)
  "Tell the agent: ask for a test that covers what changed in these files": "Avisar al agente: pedirle una prueba que cubra lo que cambió en estos archivos",
  "Asks it to add or point to a test that covers what it changed in these files, and to re-read their last fixes. It goes in at the end of the turn if the agent is working.":
    "Le pide que añada o señale una prueba que cubra lo que cambió en estos archivos, y que relea sus últimos arreglos. Entra al final del turno si el agente está trabajando.",
  "Nothing to send: no changed file is known to break often.": "Nada que enviar: ningún archivo cambiado tiene fama de fallar.",
  "The agent already has this list.": "El agente ya tiene esta lista.",

  // Settings
  "Tell agents which files break often": "Decir a los agentes qué archivos fallan a menudo",
  "An agent that opens in a git project gets one short note naming the files that broke most often after changes: fix commits, reverts and fixes within a week of a change, read from the repository's own history with git on this computer. No model reads it and nothing is sent. The Changes tab shows the same files and doesn't depend on this. Off adds no note for new agents.":
    "Un agente que se abre en un proyecto git recibe una nota corta con los archivos que más fallaron tras cambios: commits de arreglo, reversiones y arreglos en la semana siguiente a un cambio, leídos del propio historial del repositorio con git en este equipo. Ningún modelo lo lee y no se envía nada. La pestaña Cambios muestra los mismos archivos y no depende de esto. Apagado, los agentes nuevos no reciben la nota.",

  // What the history says about a file
  "Fixed once this year": "Arreglado una vez este año",
  "Fixed once this year, within a week of a change": "Arreglado una vez este año, en la semana siguiente a un cambio",
  "Fixed {n} times this year": "Arreglado {n} veces este año",
  "Fixed {n} times this year, {soon} of them within a week of a change": "Arreglado {n} veces este año, {soon} de ellas en la semana siguiente a un cambio",
  "{fixes} of its {commits} commits this year were fixes ({pct}%).": "{fixes} de sus {commits} commits de este año fueron arreglos ({pct}%).",
  "{soon} of those fixes came within a week of a change.": "{soon} de esos arreglos llegaron en la semana siguiente a un cambio.",
  "{reverts} of them undid an earlier change.": "{reverts} de ellos deshicieron un cambio anterior.",
  "Fragile means 4 or more fixes making up 30% or more of a file's commits, or 2 or more fixes within a week of a change.":
    "Frágil significa 4 o más arreglos que suman el 30% o más de los commits de un archivo, o 2 o más arreglos en la semana siguiente a un cambio.",
  "Watch means 2 or more fixes along with a fifth of its commits, a fix within a week of a change, or a revert.":
    "Vigilar significa 2 o más arreglos junto con una quinta parte de sus commits, un arreglo en la semana siguiente a un cambio, o una reversión.",
  "Calm means no pattern of fixes.": "Tranquilo significa que no hay un patrón de arreglos.",
};
