/** Spanish for Faro 1.15 (callers not updated), keyed by the English text exactly as written in the code. */
export const ES_RIPPLE: Readonly<Record<string, string>> = {
  // The card
  "Callers not updated": "Llamadas sin actualizar",
  "Public functions this change renamed, removed or gave other parameters, still used the old way elsewhere.":
    "Funciones públicas que este cambio renombró, quitó o cambió de parámetros y que se siguen usando como antes en otros sitios.",
  "Found by name with git, so a different function with the same name can show up. This never holds a merge.":
    "Se buscan por nombre con git, así que puede salir otra función con el mismo nombre. Esto nunca frena una fusión.",
  "{n} more functions changed and were not searched.": "Otras {n} funciones cambiaron y no se buscaron.",

  // Settings
  "Give agents faro_ripple": "Dar faro_ripple a los agentes",
  "After a change that renames or removes a public function, or changes what it takes, an agent can ask faro_ripple which uses elsewhere in the project still have the old shape. Read from git by name on this computer; no model reads it and nothing is sent. The Changes tab shows the same list and doesn't depend on this. Off gives new agents no faro_ripple.":
    "Tras un cambio que renombra o quita una función pública, o cambia lo que recibe, un agente puede preguntar a faro_ripple qué usos del resto del proyecto siguen con la forma antigua. Se lee de git por nombre en este equipo; ningún modelo lo lee y no se envía nada. La pestaña Cambios muestra la misma lista y no depende de esto. Apagado, los agentes nuevos no tienen faro_ripple.",

  // What happened to a function
  removed: "eliminada",
  "renamed to {name}": "renombrada a {name}",
  "one more required parameter": "un parámetro obligatorio más",
  "{n} more required parameters": "{n} parámetros obligatorios más",
  "one parameter fewer": "un parámetro menos",
  "{n} parameters fewer": "{n} parámetros menos",
  "its parameters changed": "sus parámetros cambiaron",

  // Where it is still used
  "1 use in 1 file": "1 uso en 1 archivo",
  "{n} uses in 1 file": "{n} usos en 1 archivo",
  "{n} uses in {files} files": "{n} usos en {files} archivos",
  "and {n} more not listed": "y {n} más sin listar",
  "Show fewer": "Mostrar menos",
  "Show all {n}": "Mostrar los {n}",

  // Tell the agent
  "Tell the agent": "Avisar al agente",
  Told: "Avisado",
  "Tell the agent: ask it to update these uses or say why they are fine": "Avisar al agente: pedirle que actualice estos usos o diga por qué están bien",
  "Asks it to update those uses or say why they are fine. It goes in at the end of the turn if the agent is working.":
    "Le pide que actualice esos usos o diga por qué están bien. Entra al final del turno si el agente está trabajando.",
  "That agent is gone.": "Ese agente ya no está.",
  "Nothing to send: every use is already updated.": "Nada que enviar: todos los usos ya están actualizados.",
  "Sent to the agent.": "Enviado al agente.",
  "Queued for when the turn ends.": "En cola para cuando acabe el turno.",
  "That is already queued for the agent.": "Eso ya está en la cola del agente.",
  "Couldn't reach the agent.": "No se pudo contactar con el agente.",
};
