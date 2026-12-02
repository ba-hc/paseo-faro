/** Spanish for Faro 1.18 (settings the change needs), keyed by the English text exactly as written in the code. */
export const ES_ENVS: Readonly<Record<string, string>> = {
  // The card's title
  "1 new setting": "1 variable nueva",
  "{n} new settings": "{n} variables nuevas",
  "{n} missing from {where}": "{n} sin declarar en {where}",
  "all declared": "todas declaradas",
  "1 no longer read": "1 ya no se lee",
  "{n} no longer read": "{n} ya no se leen",

  // What the card says about the change
  "Nothing in this repository declares its settings (no example .env file, compose file or deploy config), so there is nothing to compare these with.":
    "Nada en este repositorio declara sus variables (ni un archivo .env de ejemplo, ni compose, ni una configuración de despliegue), así que no hay con qué compararlas.",
  "The code now reads settings that aren't declared everywhere this repository declares its settings, so the app can fail only after it is deployed.":
    "El código ahora lee variables que no están declaradas en todos los sitios donde este repositorio declara las suyas, así que la app puede fallar solo después de desplegarla.",
  "Each new setting is declared where this repository declares its settings.": "Cada variable nueva está declarada donde este repositorio declara las suyas.",
  "{n} more names weren't checked.": "No se comprobaron {n} nombres más.",
  "Some files weren't read (too many or too large), so this may be incomplete.": "No se leyeron algunos archivos (son demasiados o demasiado grandes), así que esto puede estar incompleto.",

  // A setting's row
  "No default": "Sin valor por defecto",
  "Has a default": "Con valor por defecto",
  Optional: "Opcional",
  "read in 1 place": "se lee en 1 sitio",
  "read in {n} places": "se lee en {n} sitios",
  "not in {where}": "sin {where}",
  "set in your .env": "definida en tu .env",
  "not set here: the app may fail when it reads it": "no definida aquí: la app puede fallar al leerla",
  "Nothing reads it any more, but it is still in": "Nada la lee ya, pero sigue en",

  // Where a setting can be declared
  compose: "compose",
  Dockerfile: "Dockerfile",
  CI: "CI",
  Kubernetes: "Kubernetes",
  "deploy config": "configuración de despliegue",
  README: "README",

  // Tell the agent (the other strings of this button are in ripple.ts and lab.ts)
  "Tell the agent: ask it to declare the new settings where this repository declares them": "Avisar al agente: pedirle que declare las variables nuevas donde este repositorio declara las suyas",
  "Asks it to add each new setting where this repository declares its settings, say in the README what it is for, and remove what nothing reads. It goes in at the end of the turn if the agent is working.":
    "Le pide que añada cada variable nueva donde este repositorio declara las suyas, que diga en el README para qué sirve y que quite lo que nada lee. Entra al final del turno si el agente está trabajando.",
  "Nothing to send: no setting is missing and none is left over.": "Nada que enviar: no falta ninguna variable y no sobra ninguna.",
  "Read from your code and config with git; nothing leaves your machine. This never holds a merge.":
    "Leído de tu código y tu configuración con git; nada sale de tu equipo. Esto nunca retiene una fusión.",
  "Only the names in your local .env files are read, never the values.": "De tus archivos .env locales solo se leen los nombres, nunca los valores.",

  // Settings
  "Settings the change needs": "Variables que necesita el cambio",
  "Look in your local .env for the names": "Buscar los nombres en tu .env local",
  "When a branch starts to read an environment variable that the code gives no default for, the Changes tab says whether your own .env, .env.local or .env.development(.local) sets it, so a missing one is caught before the app fails. Only the names are read, up to the =: a value is never kept, shown or sent. Everything else the card shows (what is new, and where this repository declares it) is read from git and doesn't depend on this. No model reads anything and nothing is sent. Off reads none of those files.":
    "Cuando una rama empieza a leer una variable de entorno para la que el código no da valor por defecto, la pestaña Cambios dice si tu propio .env, .env.local o .env.development(.local) la define, para detectar una que falte antes de que la app falle. Solo se leen los nombres, hasta el =: un valor nunca se guarda, se muestra ni se envía. Todo lo demás que muestra la tarjeta (qué es nuevo y dónde lo declara este repositorio) se lee de git y no depende de esto. Ningún modelo lee nada y no se envía nada. Desactivado, no se lee ninguno de esos archivos.",
};
