/** Spanish for Faro 1.18 (written twice), keyed by the English text exactly as written in the code. */
export const ES_TWICE: Readonly<Record<string, string>> = {
  // The card
  "Written twice": "Escrito dos veces",
  "1 new block repeats code already here": "1 bloque nuevo repite código que ya estaba aquí",
  "{n} new blocks repeat code already here": "{n} bloques nuevos repiten código que ya estaba aquí",
  "1 new block is written twice in this branch": "1 bloque nuevo está escrito dos veces en esta rama",
  "{n} new blocks are written twice in this branch": "{n} bloques nuevos están escritos dos veces en esta rama",
  "Only tests repeat each other": "Solo hay pruebas que se repiten entre sí",
  "Same code": "El mismo código",
  "Same shape": "La misma forma",
  "{p}% alike": "{p}% parecido",
  "also in 1 other place": "también en otro sitio",
  "also in {n} other places": "también en otros {n} sitios",
  "New code": "Código nuevo",
  "Already here": "Ya estaba aquí",
  "Also new in this branch": "También nuevo en esta rama",
  "{path}: show both places": "{path}: mostrar los dos sitios",
  "Between tests": "Entre pruebas",
  "Hide the tests": "Ocultar las pruebas",
  "Show {n} between tests": "Mostrar {n} entre pruebas",
  "Tell the agent: ask it to reuse the code that is already here or say why both are needed": "Avisar al agente: le pide que reutilice el código que ya existe o que diga por qué hacen falta los dos",
  "Asks it to reuse the code that is already here, or to say why both are needed. It goes in at the end of the turn if the agent is working.": "Le pide que reutilice el código que ya existe, o que diga por qué hacen falta los dos. Si el agente está trabajando, entra al terminar el turno.",
  "Partial: repo too large, so only part of its code was compared.": "Parcial: el repositorio es demasiado grande, así que solo se comparó una parte de su código.",
  "Partial: the branch is large or reading took too long, so some repeats may not be shown.": "Parcial: la rama es grande o la lectura tardó demasiado, así que puede que falten algunas repeticiones.",
  "The lines this branch adds, compared with the code where it forked, read from git on this computer; nothing leaves your machine. This never holds a merge.": "Las líneas que añade esta rama, comparadas con el código del punto donde se bifurcó, leídas de git en este equipo; nada sale de tu máquina. Esto nunca retiene una fusión.",
  // Settings
  "Give agents faro_similar_code": "Dar a los agentes faro_similar_code",
  "Before writing a helper, an agent can give faro_similar_code some code, or a range of lines, and get up to five places in this repository with code like it: the same code, or the same shape with names or values changed. It compares with the code where the branch forked and with the branch's new code, read from git on this computer; no model reads it and nothing is sent. The Changes tab shows the repeats in the new code and doesn't depend on this. Off gives new agents no faro_similar_code.":
    "Antes de escribir una función auxiliar, un agente puede darle a faro_similar_code algo de código, o un rango de líneas, y recibir hasta cinco sitios de este repositorio con código parecido: el mismo código, o la misma forma con nombres o valores cambiados. Compara con el código del punto donde se bifurcó la rama y con el código nuevo de la rama, leído de git en este equipo; ningún modelo lo lee y no se envía nada. La pestaña Cambios muestra las repeticiones del código nuevo y no depende de esto. Desactivado, los agentes nuevos no reciben faro_similar_code.",
};
