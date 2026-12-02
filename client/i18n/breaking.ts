import { DEPRECATED_TAIL, PHRASES } from "../../shared/breaking-words";

/**
 * Spanish for Faro 1.17 (breaking for clients), keyed by the English text exactly as written in the code. The sentences
 * a change is said in are in `PHRASES` (shared/breaking-words.ts), one for each kind of change; their Spanish is here by
 * kind, and the keys are taken from `PHRASES` so the two can't drift apart in spelling. A `where` phrase ("query parameter",
 * "{code} response") is said first and then put in its sentence: the parameter ones take an article in the sentence
 * ("el {where}"), the body and response ones carry it.
 */
const BY_KIND: Readonly<Record<string, string>> = {
  // OpenAPI and Swagger: breaking
  "op-removed": "Quita {p}: los clientes que la llaman reciben un 404.",
  "path-param-renamed": "Cambia {from} por {to} en la ruta {path}: la URL es la misma, pero los clientes generados desde la especificación pierden el nombre anterior.",
  "param-required-added": "Añade a {op} el {where} {name} como obligatorio: los clientes que no lo envían son rechazados.",
  "param-now-required": "Hace obligatorio el {where} {name} de {op}: los clientes que no lo envían son rechazados.",
  "param-type-changed": "Cambia el {where} {name} de {op} de {from} a {to}: los clientes que envían el tipo anterior son rechazados.",
  "param-enum-removed": "Deja de aceptar {values} para el {where} {name} de {op}: los clientes que los envían son rechazados.",
  "body-required-added": "Añade a {op} un cuerpo de petición obligatorio: los clientes que no envían ninguno son rechazados.",
  "body-now-required": "Hace obligatorio el cuerpo de la petición de {op}: los clientes que no envían ninguno son rechazados.",
  "prop-required-added": "Añade la propiedad obligatoria {prop} al cuerpo de la petición de {op}: los clientes que no la envían son rechazados.",
  "prop-now-required": "Hace obligatoria la propiedad {prop} del cuerpo de la petición de {op}: los clientes que no la envían son rechazados.",
  "prop-type-changed": "Cambia {prop} en {where} de {op} de {from} a {to}: los clientes que leen o envían el tipo anterior fallan.",
  "prop-null-rejected": "Deja de aceptar null para {prop} en el cuerpo de la petición de {op}: los clientes que envían null son rechazados.",
  "prop-null-returned": "Permite que {prop} en {where} de {op} sea null: los clientes que no esperan null fallan.",
  "prop-enum-removed": "Deja de aceptar {values} para la propiedad {prop} en el cuerpo de la petición de {op}: los clientes que los envían son rechazados.",
  "prop-enum-added-response": "Añade {values} a la propiedad {prop} en {where} de {op}: los clientes que tratan cada valor por separado pueden no manejarlos.",
  "response-prop-removed": "Quita {prop} de {where} de {op}: los clientes que la leen no reciben nada.",
  "response-body-removed": "Deja de devolver un cuerpo en {where} de {op}: los clientes que lo leen no reciben nada.",
  "response-removed": "Quita la respuesta {code} de {op}: los clientes que la esperan reciben otro estado.",
  "security-added": "Exige autenticación en {op}, que no la tenía: los clientes que no envían credenciales son rechazados.",
  "security-added-all": "Exige autenticación por defecto en {n} operaciones que no la tenían: los clientes que no envían credenciales son rechazados.",
  // OpenAPI and Swagger: safe
  "op-added": "Añade {p}.",
  "param-optional-added": "Añade a {op} el {where} {name}, opcional.",
  "param-relaxed": "Hace opcional el {where} {name} de {op}.",
  "param-removed": "Quita el {where} {name} de {op}: los clientes que aún lo envían pueden ser ignorados.",
  "param-enum-added": "Acepta {values} para el {where} {name} de {op}.",
  "prop-optional-added": "Añade la propiedad opcional {prop} al cuerpo de la petición de {op}.",
  "prop-added-response": "Añade la propiedad {prop} a {where} de {op}.",
  "request-prop-removed": "Ya no acepta la propiedad {prop} en el cuerpo de la petición de {op}.",
  "prop-enum-added-request": "Acepta {values} para la propiedad {prop} en el cuerpo de la petición de {op}.",
  "prop-enum-removed-response": "Ya no devuelve {values} para la propiedad {prop} en {where} de {op}.",
  "description-changed": "Cambia la descripción de {p}.",
  "description-changed-api": "Cambia la descripción de la API.",
  "op-deprecated": "Marca {p} como obsoleta.",

  // GraphQL: breaking
  "gql-type-removed": "Quita el tipo {p}: las consultas y variables que lo nombran fallan.",
  "gql-type-kind-changed": "Convierte {p} de {from} en {to}: los clientes que lo usan como antes fallan.",
  "gql-field-removed": "Quita {p}: las consultas que lo piden fallan.",
  "gql-input-field-removed": "Quita {p}: los clientes que lo envían son rechazados.",
  "gql-field-type-changed": "Cambia el tipo de {p} de {from} a {to}: los clientes que dependen del tipo anterior fallan.",
  "gql-input-now-required": "Hace obligatorio {p} (era {from}, ahora {to}): los clientes que no lo envían son rechazados.",
  "gql-input-required-added": "Añade el campo de entrada obligatorio {p}: los clientes que no lo envían son rechazados.",
  "gql-arg-required-added": "Añade el argumento obligatorio {arg} a {field}: las consultas que no lo pasan fallan.",
  "gql-arg-now-required": "Hace obligatorio el argumento {arg} de {field} (era {from}, ahora {to}): las consultas que no lo pasan fallan.",
  "gql-arg-removed": "Quita el argumento {arg} de {field}: las consultas que lo pasan fallan.",
  "gql-arg-type-changed": "Cambia el argumento {arg} de {field} de {from} a {to}: las consultas que pasan el tipo anterior fallan.",
  "gql-enum-value-removed": "Quita {value} del enum {type}: los clientes que lo envían o lo esperan fallan.",
  "gql-union-member-removed": "Quita {member} de la unión {type}: los clientes que lo leen como uno de los resultados fallan.",
  "gql-interface-removed": "{type} ya no implementa {interface}: las consultas que lo leen como {interface} fallan.",
  // GraphQL: safe
  "gql-type-added": "Añade el tipo {p}.",
  "gql-field-added": "Añade {p}.",
  "gql-arg-optional-added": "Añade el argumento opcional {arg} a {field}.",
  "gql-input-optional-added": "Añade el campo de entrada opcional {p}.",
  "gql-enum-value-added": "Añade {value} al enum {type}: los clientes que tratan cada valor por separado pueden no manejarlo.",
  "gql-union-member-added": "Añade {member} a la unión {type}: los clientes que tratan cada miembro pueden no contemplarlo.",
  "gql-field-type-safe": "Cambia el tipo de {p} de {from} a {to}: los clientes actuales siguen funcionando.",
  "gql-arg-type-safe": "Cambia el argumento {arg} de {field} de {from} a {to}: los clientes actuales siguen funcionando.",
  "gql-arg-default-changed": "Cambia el valor por defecto del argumento {arg} de {field} de {from} a {to}.",
  "gql-deprecated": "Marca {p} como obsoleto.",

  // Protobuf: breaking
  "proto-field-removed": "Quita {p} sin reservar el número {n}: el número puede reutilizarse y los clientes antiguos leerían el campo nuevo como este.",
  "proto-field-retyped": "Cambia {p} de {from} a {to}: los clientes hechos con el tipo anterior leen un valor erróneo o fallan.",
  "proto-field-retyped-compat": "Cambia {p} de {from} a {to}: el formato en el cable aún se decodifica, pero los valores grandes pueden cortarse o leerse distinto.",
  "proto-number-reused": "Reutiliza el número {n} de {msg} para {to} ({totype}); era {from} ({fromtype}): los clientes antiguos leen el campo nuevo como el anterior.",
  "proto-field-renamed": "Renombra el campo {n} de {msg} de {from} a {to}: el formato en el cable es el mismo, pero el código generado y los clientes JSON que usan el nombre fallan.",
  "proto-field-renumbered": "Cambia el número de {msg}.{name} de {from} a {to}: los clientes antiguos y nuevos no coinciden en dónde está.",
  "proto-field-cardinality": "Cambia {p} entre un valor único y uno repetido: los clientes lo decodifican mal.",
  "proto-field-oneof": "Mueve {p} dentro o fuera de un oneof: los clientes que lo asignan como antes fallan.",
  "proto-required-added": "Añade el campo obligatorio {p}: los clientes hechos antes no lo envían, así que son rechazados.",
  "proto-enum-value-removed": "Quita {p} sin reservar el número {n}: el número puede reutilizarse.",
  "proto-enum-number-changed": "Cambia {p} del número {from} al {to}: los clientes lo decodifican como otro valor.",
  "proto-enum-value-renamed": "Renombra {p} a {to}: el formato binario es el mismo, pero el código generado y los clientes JSON que usan el nombre fallan.",
  "proto-rpc-removed": "Quita el rpc {p}: los clientes que lo llaman reciben UNIMPLEMENTED.",
  "proto-rpc-request-changed": "Cambia la petición de {p} de {from} a {to}: los clientes envían el mensaje anterior.",
  "proto-rpc-response-changed": "Cambia la respuesta de {p} de {from} a {to}: los clientes esperan el mensaje anterior.",
  "proto-rpc-stream-request": "Cambia si la petición de {p} es un flujo: los clientes hechos para la llamada anterior no pueden hablar con él.",
  "proto-rpc-stream-response": "Cambia si la respuesta de {p} es un flujo: los clientes hechos para la llamada anterior no pueden hablar con él.",
  "proto-message-removed-used": "Quita {p}, pero aún se nombra en {where}: no compilará ni se decodificará.",
  "proto-package-changed": "Cambia el paquete de {file} de {from} a {to}: cambian todas las rutas de rpc y los nombres de tipo para los clientes.",
  // Protobuf: safe
  "proto-added": "Añade {p}.",
  "proto-removed-reserved": "Quita {p}; el número {n} queda reservado.",
  "proto-message-removed": "Quita {p}: nada en los archivos comparados lo nombra.",

  // What is said about a file as a whole
  "status-added": "Un archivo de contrato nuevo: no hay nada anterior con qué compararlo.",
  "status-removed": "Se borró el archivo: Faro no puede saber qué pierden los clientes.",
  "status-not-spec": "{file} no es un documento OpenAPI.",
  "status-not-schema": "{file} no tiene ningún esquema, solo consultas.",
  "unreadable-new": "No se pudo comparar {file}: {reason}.",
  "unreadable-old": "No se pudo comparar {file}: la versión anterior a esta rama: {reason}.",
  "external-refs": "No se siguieron {n} referencias a otros archivos.",
  "bundle-partial": "No se pudieron leer otros {n} archivos de esquema, así que un tipo que se haya movido allí aparecería como quitado.",
  "skipped-big": "{file} pesa más de {mb} MB, así que no se comparó.",
  "skipped-limit": "Solo se compararon los primeros {n} archivos de contrato; {file} no.",
  "skipped-time": "A Faro se le acabó el tiempo antes de llegar a {file}.",
  "skipped-unreadable": "No se pudo leer {file}.",
};

/** The `where` phrases: what a change happened to, said before it goes into its sentence. */
const WHERE: Readonly<Record<string, string>> = {
  "query parameter": "parámetro de consulta",
  "path parameter": "parámetro de ruta",
  "request header": "encabezado de la petición",
  "cookie parameter": "parámetro de cookie",
  "form field": "campo de formulario",
  "request body": "el cuerpo de la petición",
  "{code} response": "la respuesta {code}",
};

export const ES_BREAKING: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.entries(PHRASES).map(([kind, en]) => [en, BY_KIND[kind] ?? en] as const)),
  ...WHERE,
  [DEPRECATED_TAIL]: "Antes se había marcado como obsoleto.",

  // The card
  "Breaking for clients": "Rompe a los clientes",
  "Breaking for clients: 1 change in {file}": "Rompe a los clientes: 1 cambio en {file}",
  "Breaking for clients: {n} changes in {file}": "Rompe a los clientes: {n} cambios en {file}",
  "Breaking for clients: {n} changes in {files} files": "Rompe a los clientes: {n} cambios en {files} archivos",
  "Couldn't compare every contract file": "No se pudieron comparar todos los archivos de contrato",
  "API contract changed: nothing breaks clients": "Cambió el contrato de la API: nada rompe a los clientes",
  "Clients outside this repository (an app, partners, other services) were built for the old contract and can't be found by searching the code.":
    "Los clientes fuera de este repositorio (una app, socios, otros servicios) se hicieron para el contrato anterior y no se encuentran buscando en el código.",
  "(old file)": "(archivo anterior)",
  "Not breaking": "No rompen nada",
  "Safe for clients": "Seguro para los clientes",
  "Hide the safe changes": "Ocultar los cambios seguros",
  "Show 1 safe change": "Mostrar 1 cambio seguro",
  "Show {n} safe changes": "Mostrar {n} cambios seguros",
  "Each contract file compared with where this branch forked, read from git; nothing leaves your machine. This never holds a merge.":
    "Cada archivo de contrato se compara con donde la rama se separó, leído de git; nada sale de tu equipo. Esto nunca retiene una fusión.",

  // Tell the agent (the other strings of this button are in ripple.ts and lab.ts)
  "Tell the agent: ask it to keep the old shape working or say who has to update": "Avisar al agente: pedirle que mantenga funcionando la forma anterior o que diga quién tiene que actualizar",
  "Asks it to keep the old shape working (a new version, a deprecation first, an optional field) or to say who has to update. It goes in at the end of the turn if the agent is working.":
    "Le pide que mantenga funcionando la forma anterior (una versión nueva, una baja gradual primero, un campo opcional) o que diga quién tiene que actualizar. Entra al final del turno si el agente está trabajando.",
  "Nothing to send: no change breaks a client.": "Nada que enviar: ningún cambio rompe a un cliente.",

  // Settings
  "Give agents faro_contract_changes": "Dar a los agentes faro_contract_changes",
  "After a change to an OpenAPI or Swagger spec, a GraphQL schema or a .proto file, an agent can ask faro_contract_changes which changes break clients built for the old contract: an operation, type, field or rpc removed, a required parameter or field added, a type changed, an enum value removed. Each file is compared with its version where the branch forked, read from git on this computer; no model reads it and nothing is sent. The Changes tab shows the same list and doesn't depend on this. Off gives new agents no faro_contract_changes.":
    "Tras un cambio en una especificación OpenAPI o Swagger, un esquema GraphQL o un archivo .proto, un agente puede preguntar a faro_contract_changes qué cambios rompen a los clientes hechos para el contrato anterior: una operación, tipo, campo o rpc quitado, un parámetro o campo obligatorio añadido, un tipo cambiado, un valor de enum quitado. Cada archivo se compara con su versión de donde la rama se separó, leída de git en este equipo; ningún modelo la lee y no se envía nada. La pestaña Cambios muestra la misma lista y no depende de esto. Desactivado, los agentes nuevos no reciben faro_contract_changes.",
};
