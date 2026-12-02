/** Spanish for Faro 1.17 (data at risk), keyed by the English text exactly as written in the code. */
export const ES_DATA: Readonly<Record<string, string>> = {
  // The merge, held
  "1 data risk": "1 riesgo para los datos",
  "{n} data risks": "{n} riesgos para los datos",
  // Settings
  "Hold the merge on data at risk": "Frenar la fusión por datos en riesgo",
  "A migration or schema change that drops a table or column, empties a table, deletes or updates every row, changes a type, or a command that resets a database in a CI or deploy file holds Merge when ready until you remove it or keep it with a reason. They are listed either way. Read from the diff, with no model.":
    "Una migración o un cambio de esquema que borra una tabla o columna, vacía una tabla, borra o actualiza todas las filas, cambia un tipo, o un comando que reinicia una base de datos en un archivo de CI o de despliegue frena Fusionar cuando esté listo hasta que lo quites o lo dejes con un motivo. Se listan en cualquier caso. Se lee del diff, sin modelo.",
  // Hard checks
  "Data at risk": "Datos en riesgo",
  "No data at risk in the added changes": "Ningún dato en riesgo en los cambios añadidos",
  "No data at risk without a decision": "Ningún dato en riesgo sin decidir",
  "A data risk kept, on purpose": "Un riesgo para los datos que se deja a propósito",
  // What each kind of finding says: these are DATA_WORDS in shared/data.ts, with {target} filled in
  "Drops the table {target}: all its rows are gone once this runs": "Borra la tabla {target}: todas sus filas desaparecen cuando esto se ejecuta",
  "Drops the database or schema {target}: everything in it is gone once this runs": "Borra la base de datos o el esquema {target}: todo lo que contiene desaparece cuando esto se ejecuta",
  "Drops the column {target}: its data is gone once this runs": "Borra la columna {target}: sus datos desaparecen cuando esto se ejecuta",
  "Empties the table {target}: every row is gone once this runs": "Vacía la tabla {target}: todas sus filas desaparecen cuando esto se ejecuta",
  "Deletes every row of {target}: nothing limits it": "Borra todas las filas de {target}: nada lo limita",
  "Rewrites every row of {target}: nothing limits it": "Reescribe todas las filas de {target}: nada lo limita",
  "Changes the type of {target}: values that do not fit are cut, or the change fails": "Cambia el tipo de {target}: los valores que no caben se recortan, o el cambio falla",
  "Makes {target} required with no default or backfill: it fails if any row is empty": "Hace obligatorio {target} sin valor por defecto ni relleno: falla si alguna fila está vacía",
  "Renames {target}: code that uses the old name breaks while this deploys": "Renombra {target}: el código que usa el nombre antiguo falla mientras esto se despliega",
  "Drops the index {target}: queries may slow down, no rows are lost": "Borra el índice {target}: las consultas pueden ir más lentas, no se pierde ninguna fila",
  "Drops the constraint {target}: the rule it kept is gone": "Borra la restricción {target}: la regla que cumplía desaparece",
  "Adds a unique rule on {target}: it fails if rows already hold duplicates": "Añade una regla de unicidad en {target}: falla si ya hay filas duplicadas",
  "Runs {target}: it wipes what it runs against, data included": "Ejecuta {target}: borra aquello contra lo que se ejecuta, datos incluidos",
  // RESET_WHERE
  "It is in a CI or deploy file, so it runs without anyone choosing to.": "Está en un archivo de CI o de despliegue, así que se ejecuta sin que nadie lo decida.",
  "It is in a script: it only runs when someone runs it.": "Está en un script: solo se ejecuta cuando alguien lo lanza.",
  "Something in this change holds the merge. Tap to merge anyway.": "Algo en este cambio frena la fusión. Toca para fusionar igual.",
  "{what} holds the merge until you decide: fix it, or keep it with a reason.": "{what} frena la fusión hasta que decidas: arréglalo o mantenlo con un motivo.",
};
