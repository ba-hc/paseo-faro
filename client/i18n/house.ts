/** Spanish for Faro 1.17 (house checks), keyed by the English text exactly as written in the code. */
export const ES_HOUSE: Readonly<Record<string, string>> = {
  // The findings card
  "House checks": "Reglas de la casa",
  "House checks: 1 added line breaks a rule": "Reglas de la casa: 1 línea añadida incumple una regla",
  "House checks: {n} added lines break a rule": "Reglas de la casa: {n} líneas añadidas incumplen una regla",
  "Your team's own rules, checked on the lines this branch adds.": "Las reglas de tu equipo, comprobadas en las líneas que añade esta rama.",
  "1 line": "1 línea",
  "{n} lines": "{n} líneas",
  "and {n} more not listed": "y {n} más sin listar",
  "Show fewer": "Mostrar menos",
  "Show all {n}": "Mostrar las {n}",
  "To keep a line that is fine, write faro-allow: and the check's name in a comment on it or on the line above. From your diff, with git; nothing leaves your machine.":
    "Para conservar una línea que está bien, escribe faro-allow: y el nombre de la comprobación en un comentario en ella o en la línea de arriba. Sale de tu diff, con git; nada sale de tu equipo.",

  // Quiet lines
  "House checks: 1 rule, nothing found": "Reglas de la casa: 1 regla, nada encontrado",
  "House checks: {n} rules, nothing found": "Reglas de la casa: {n} reglas, nada encontrado",
  "Not used from .faro/config.json: {list}. A check needs a name, a pattern that can't run away on a long line, and plain globs.":
    "Sin usar de .faro/config.json: {list}. Una comprobación necesita un nombre, un patrón que no se dispare en una línea larga y globs sencillos.",

  // Tell the agent
  "Tell the agent": "Avisar al agente",
  Told: "Avisado",
  "Tell the agent: ask it to change the lines that break a house rule": "Avisar al agente: pedirle que cambie las líneas que incumplen una regla de la casa",
  "Asks it to change these lines, or to mark one that has to stay and say why. It goes in at the end of the turn if the agent is working.":
    "Le pide que cambie estas líneas, o que marque la que deba quedarse y diga por qué. Entra al final del turno si el agente está trabajando.",
  "Nothing to send: no added line breaks a house rule.": "Nada que enviar: ninguna línea añadida incumple una regla de la casa.",
  "The agent already has this list.": "El agente ya tiene esta lista.",
  "That agent is gone.": "Ese agente ya no está.",
  "Sent to the agent.": "Enviado al agente.",
  "Queued for when the turn ends.": "En cola para cuando acabe el turno.",
  "That is already queued for the agent.": "Eso ya está en la cola del agente.",
  "Couldn't reach the agent.": "No se pudo contactar con el agente.",
  "House checks are turned off in Faro's settings.": "Las reglas de la casa están desactivadas en los ajustes de Faro.",

  // The suggestion
  "You've written this {n} times: '{rule}'. Make it a rule for agents here?": "Has escrito esto {n} veces: '{rule}'. ¿La convertimos en regla para los agentes de aquí?",
  "For example {where}": "Por ejemplo en {where}",
  "The check would look for": "La comprobación buscaría",
  "In these files": "En estos archivos",
  "In every file": "En todos los archivos",
  "Add as a rule": "Añadir como regla",
  "Add as a rule: write it into .faro/config.json for agents here": "Añadir como regla: escribirla en .faro/config.json para los agentes de aquí",
  "Add rule and check": "Añadir regla y comprobación",
  "Add rule and check: also check added lines for the pattern": "Añadir regla y comprobación: comprobar también el patrón en las líneas añadidas",
  "Not now": "Ahora no",
  "Adding writes .faro/config.json and trusts it again. Nothing is pushed or sent. Not now never asks about this one again.":
    "Al añadir se escribe .faro/config.json y se vuelve a confiar en él. No se sube ni se envía nada. Con Ahora no, no se vuelve a preguntar por esta.",

  // Adding it to the config
  "That suggestion has changed. Look at the card again.": "Esa sugerencia ha cambiado. Mira la tarjeta otra vez.",
  "Couldn't write .faro/config.json.": "No se pudo escribir .faro/config.json.",
  "The folder must be an absolute path.": "La carpeta debe ser una ruta absoluta.",
  "That folder doesn't exist.": "Esa carpeta no existe.",
  "A .faro file is over 64 KB; Faro won't trust it. Shorten it first.": "Un archivo .faro pesa más de 64 KB; Faro no confiará en él. Acórtalo primero.",
  "This folder uses the .faro files of its main checkout. Add the rule there.": "Esta carpeta usa los archivos .faro de su copia principal. Añade la regla allí.",
  "This repo has a .faro/check you haven't trusted. Inspect and trust it first.": "Este repositorio tiene un .faro/check en el que no has confiado. Revísalo y confía en él primero.",
  "The .faro files in this repo changed since you trusted them. Review them in Overview and trust them again first.":
    "Los archivos .faro de este repositorio han cambiado desde que confiaste en ellos. Revísalos en Resumen y vuelve a confiar en ellos primero.",
  "The .faro files in this repo aren't trusted yet. Trust them in Overview first.": "Aún no confías en los archivos .faro de este repositorio. Confía en ellos en Resumen primero.",
  "The file would be over 64 KB; Faro won't trust it.": "El archivo pasaría de 64 KB; Faro no confiaría en él.",
  "The file changed while Faro was working. Look at it and try again.": "El archivo cambió mientras Faro trabajaba. Míralo e inténtalo de nuevo.",
  "That is already in .faro/config.json.": "Eso ya está en .faro/config.json.",
  "Added to .faro/config.json and trusted it.": "Añadido a .faro/config.json y se confió en él.",
  "Added to .faro/config.json, but Faro couldn't trust the file because it changed again. Review it in Overview.":
    "Añadido a .faro/config.json, pero Faro no pudo confiar en el archivo porque cambió otra vez. Revísalo en Resumen.",
  "That file isn't valid JSON; Faro won't write over it.": "Ese archivo no es JSON válido; Faro no escribirá sobre él.",
  "That file isn't a JSON object; Faro won't write over it.": "Ese archivo no es un objeto JSON; Faro no escribirá sobre él.",
  "\"rules\" in that file isn't a list; Faro won't change it.": "\"rules\" en ese archivo no es una lista; Faro no lo cambiará.",
  "There is no rule to add.": "No hay ninguna regla que añadir.",
  "That file already has 20 rules, the most Faro reads.": "Ese archivo ya tiene 20 reglas, las máximas que Faro lee.",
  "\"checks\" in that file isn't a list; Faro won't change it.": "\"checks\" en ese archivo no es una lista; Faro no lo cambiará.",
  "That file already has 20 checks, the most Faro runs.": "Ese archivo ya tiene 20 comprobaciones, las máximas que Faro ejecuta.",
  "The check isn't one Faro can run, so it wasn't added.": "La comprobación no es una que Faro pueda ejecutar, así que no se añadió.",

  // Settings
  "Check the lines a branch adds against your team's rules": "Comprobar las líneas que añade una rama con las reglas de tu equipo",
  "Patterns you list as checks in .faro/config.json (once you trust the file) are looked for in the lines a branch adds, with git on this computer, and shown in the Changes tab. Agents that open in a git project get one line naming them. When you leave the same review note several times, Faro offers to make it a rule; the notes you send are kept on this computer, with secrets masked, only to notice that. No model reads anything and nothing is sent. Off: no checks, no line for new agents, no suggestions, and no notes kept.":
    "Los patrones que enumeras como comprobaciones en .faro/config.json (cuando confías en el archivo) se buscan en las líneas que añade una rama, con git en este equipo, y se muestran en la pestaña Cambios. Los agentes que se abren en un proyecto git reciben una línea que los nombra. Cuando dejas la misma nota de revisión varias veces, Faro te ofrece convertirla en regla; las notas que envías se guardan en este equipo, con los secretos ocultos, solo para notarlo. Ningún modelo lee nada y no se envía nada. Apagado: sin comprobaciones, sin línea para los agentes nuevos, sin sugerencias y sin guardar notas.",
};
