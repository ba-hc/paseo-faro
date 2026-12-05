/**
 * Interface language. Strings are keyed by their English text; Spanish is the only other language, kept
 * inline (a few hundred short strings). The language follows the device, or `faro.lang` in localStorage.
 */
export type Vars = Readonly<Record<string, string | number>>;

const ES: Record<string, string> = {
  // Shell
  "New thread": "Nuevo hilo",
  Home: "Inicio",
  "More projects": "Más proyectos",
  "Needs you": "Te necesita",
  // Home
  "Good morning": "Buenos días",
  "Good afternoon": "Buenas tardes",
  "Good evening": "Buenas noches",
  "{count} need you": "{count} te necesitan",
  "{count} working": "{count} trabajando",
  "Main agent": "Agente principal",
  "Main agent started.": "Agente principal en marcha.",
  "Waiting for you": "Te espera",
  "Runs in {name}": "Trabaja en {name}",
  "New main agent": "Nuevo agente principal",
  Cancel: "Cancelar",
  Idle: "En espera",
  "Your main agent plans, hands work to routed workers across your plans, and reports back here.":
    "Tu agente principal planifica, reparte el trabajo entre workers enrutados por todas tus suscripciones y te informa aquí.",
  "Message your main agent…": "Escribe a tu agente principal…",
  "Ask your main agent…": "Pídele algo a tu agente principal…",
  "Turns today": "Turnos hoy",
  "Tokens today": "Tokens hoy",
  "Working now": "Trabajando ahora",
  "Covered by your plans": "Cubierto por tus planes",
  "{count} this week": "{count} esta semana",
  "Nothing waits on you": "Nada te espera",
  "{usd} paid per token": "{usd} pagados por token",
  "API value, 7 days": "Valor en API, 7 días",
  Activity: "Actividad",
  "last 24 hours": "últimas 24 horas",
  "last 14 days": "últimos 14 días",
  today: "hoy",
  turns: "turnos",
  "{turns} turns and {time} of agent time today": "{turns} turnos y {time} de agentes hoy",
  "{count} failed": "{count} fallidos",
  "Numbers start now: every finished turn adds to them.": "Las cifras empiezan ahora: cada turno terminado suma.",
  Models: "Modelos",
  "7 days": "7 días",
  "No turns yet. The models that do the work show up here, with their share.": "Aún no hay turnos. Aquí verás los modelos que hacen el trabajo y su parte.",
  Now: "Ahora",
  "All quiet.": "Todo en calma.",
  "Nothing running. Ask your main agent, or start a thread.": "Nada en marcha. Pídeselo a tu agente principal o abre un hilo.",
  "Show all": "Ver todo",
  Plans: "Planes",
  "quota left": "cuota restante",
  "resets in {time}": "se renueva en {time}",
  "No plan reports its quota yet.": "Ningún plan informa aún de su cuota.",
  Modes: "Modos",
  Workers: "Workers",
  "Agent graph": "Grafo de agentes",
  "Nothing in the last day. Threads and the workers they start show up here.": "Nada en el último día. Aquí aparecen los hilos y los workers que lanzan.",
  Project: "Proyecto",
  "+{count} more": "+{count} más",
  Working: "Trabajando",
  Done: "Terminado",
  Projects: "Proyectos",
  Chats: "Chats",
  "Add project": "Añadir proyecto",
  "Show {count} more": "Ver {count} más",
  "Show less": "Ver menos",
  "No threads yet": "Aún no hay hilos",
  "New thread in {name}": "Nuevo hilo en {name}",
  Settings: "Ajustes",
  // Compose
  "What should we build?": "¿Qué construimos?",
  "Ask anything": "Pregunta lo que quieras",
  "Describe the task for the swarm": "Describe la tarea para el enjambre",
  "Same task, several models": "La misma tarea, varios modelos",
  "The decision to debate": "La decisión a debatir",
  Send: "Enviar",
  "Enter to send · Shift+Enter for a new line": "Enter para enviar · Shift+Enter nueva línea",
  "No project": "Sin proyecto",
  "Pick a project": "Elige un proyecto",
  Worktree: "Worktree",
  "Own worktree": "Worktree propio",
  "Same folder": "Misma carpeta",
  Auto: "Auto",
  "Picks the model per task from your quota": "Elige el modelo por tarea según tu cuota",
  "Search models": "Buscar modelos",
  "No match": "Sin resultados",
  Recent: "Recientes",
  "{pct}% left": "{pct}% libre",
  "Pick a model.": "Elige un modelo.",
  "No provider available.": "No hay proveedor disponible.",
  "Starting…": "Iniciando…",
  "Start": "Empezar",
  // Modes
  Single: "Agente",
  "One agent, no extras. Fastest.": "Un agente, sin extras. Lo más rápido.",
  Orchestrator: "Orquestador",
  "A lead plans; cheap workers build; checks and a review gate it.": "Un líder planifica; workers baratos construyen; checks y revisión lo validan.",
  Swarm: "Enjambre",
  "Cheap models split the task and build the parts at once.": "Modelos baratos dividen la tarea y construyen las partes a la vez.",
  Arena: "Arena",
  "The same task on several models, each in its worktree; a judge compares.": "La misma tarea en varios modelos, cada uno en su worktree; un juez compara.",
  Council: "Consejo",
  "Models from several vendors debate a decision.": "Modelos de varios proveedores debaten una decisión.",
  Chat: "Chat",
  "A quick question, outside any project.": "Una pregunta rápida, fuera de cualquier proyecto.",
  "Swarm started: the planner is splitting the task.": "Enjambre iniciado: el planificador está dividiendo la tarea.",
  "Arena started: {count} models.": "Arena iniciada: {count} modelos.",
  "Council started with {count} members.": "Consejo iniciado con {count} miembros.",
  "Arena needs at least two models.": "La arena necesita al menos dos modelos.",
  "Pick a git project for this mode.": "Elige un proyecto git para este modo.",
  // Add project
  "Folder, git URL or owner/repo": "Carpeta, URL git u owner/repo",
  "Open a folder on this host, clone a repository, or start an empty project.": "Abre una carpeta de este host, clona un repositorio o empieza un proyecto vacío.",
  Open: "Abrir",
  Clone: "Clonar",
  Create: "Crear",
  "Opening…": "Abriendo…",
  "Cloning…": "Clonando…",
  "Creating…": "Creando…",
  "New empty project": "Proyecto vacío nuevo",
  "Name": "Nombre",
  "Recent repositories": "Repositorios recientes",
  "Opened {path}": "Abierto {path}",
  "Cloned into {path}": "Clonado en {path}",
  "Created {path}": "Creado {path}",
  // Mission
  "Nothing needs you.": "Nada te necesita.",
  "Nothing running.": "Nada en marcha.",
  "Nothing finished yet.": "Nada terminado aún.",
  Allow: "Permitir",
  Deny: "Denegar",
  Reply: "Responder",
  Archive: "Archivar",
  "Archive read": "Archivar leídos",
  "Archived {count}.": "{count} archivados.",
  Undo: "Deshacer",
  Stop: "Detener",
  Question: "Pregunta",
  Permission: "Permiso",
  "Plan approval": "Aprobar plan",
  Failed: "Falló",
  Finished: "Terminó",
  "Quota": "Cuota",
  "Subscriptions": "Suscripciones",
  "{done}/{total} tasks": "{done}/{total} tareas",
  "Refresh": "Actualizar",
  "Swarms": "Enjambres",
  "planning": "planificando",
  "building": "construyendo",
  "merging": "integrando",
  "done": "listo",
  "failed": "falló",
  "stopped": "detenido",
  // Settings
  Routing: "Routing",
  "Routing preset": "Preset de routing",
  Behaviour: "Comportamiento",
  Notifications: "Notificaciones",
  Advanced: "Avanzado",
  "Spend on OpenCode": "Gasto en OpenCode",
  "Free models only": "Solo modelos gratis",
  "Free and cheap": "Gratis y baratos",
  "Run without asking (bypass permissions)": "Ejecutar sin preguntar (sin permisos)",
  "Archive finished threads automatically": "Archivar hilos terminados automáticamente",
  "Resume after a quota limit resets": "Reanudar cuando se renueve la cuota",
  "Push when an agent needs you": "Avisar cuando un agente te necesita",
  "Push when an agent finishes": "Avisar cuando un agente termina",
  "Checkpoint every turn (rewind)": "Checkpoint en cada turno (rebobinar)",
  "Safety holds on risky commands": "Retener comandos riesgosos",
  "Projects folder": "Carpeta de proyectos",
  "Where new and cloned projects go. Empty: ~/Work.": "Dónde van los proyectos nuevos y clonados. Vacío: ~/Work.",
  "Language": "Idioma",
  "Follow the app": "Igual que la app",
  "Your subscriptions": "Tus suscripciones",
  "Faro routes across every subscription you have, free models first for small work.": "Faro reparte el trabajo entre todas tus suscripciones, con modelos gratis primero para tareas pequeñas.",
  // pstack
  Interrogate: "Interrogar",
  "Blast radius": "Radio de impacto",
  "Verify setup": "Preparar verificación",
  "Run again": "Repetir",
  "Running…": "Ejecutando…",
  "No folder": "Sin carpeta",
  "Two vendors are reading the diff; findings are re-run before they count.": "Dos proveedores revisan el diff; cada hallazgo se vuelve a ejecutar antes de contar.",
  "Proof level": "Nivel de prueba",
  Risks: "Riesgos",
  Cleared: "Descartado",
  Dropped: "Descartados",
  // Cards
  "Handed on": "Traspasado",
  "The provider is back.": "El proveedor ha vuelto.",
  "The provider is down; Faro retries or hands on.": "El proveedor está caído; Faro reintenta o traspasa.",
  "Delegated to {who}": "Delegado a {who}",
  "Rule of Two: this turn read untrusted content, touched a secret and sent data out, without asking. Look at what it did.":
    "Rule of Two: este turno leyó contenido no fiable, tocó un secreto y envió datos fuera, sin preguntar. Revisa lo que hizo.",
  "Untrusted content": "Contenido no fiable",
  Secrets: "Secretos",
  "Sends data out": "Envía datos fuera",
  "Switched to {who}": "Cambiado a {who}",
  "Quota limit": "Límite de cuota",
  "now": "ahora",
  // Composer quota
  "resets {time}": "se renueva a las {time}",
  "resets {day} {time}": "se renueva el {day} a las {time}",
  // Sidebar lifecycle and accounts
  "Archived": "Archivado",
  "Unread": "Sin leer",
  "Accounts": "Cuentas",
  "The logins Faro can hand a thread to when a plan runs out.": "Las cuentas a las que Faro puede pasar un hilo cuando se agota un plan.",
  "Not on this host": "No está en este equipo",
  "Not named yet": "Sin nombrar aún",
  "No other accounts named": "No has nombrado otras cuentas",
  "Faro routes to each provider on this host.": "Faro reparte el trabajo entre los proveedores de este equipo.",
  // Checkpoints and the keyboard queue
  "Checkpoints": "Puntos de control",
  "Restore": "Restaurar",
  "Restore files?": "¿Restaurar archivos?",
  "Restore anyway?": "¿Restaurar igualmente?",
  "Branch from here": "Ramificar desde aquí",
  "Restored": "Restaurado",
  "Loading…": "Cargando…",
  "(no text)": "(sin texto)",
  "1 file": "1 archivo",
  "{n} files": "{n} archivos",
  "no file changes": "sin cambios en archivos",
  "It also moves the branch back over 1 commit.": "También mueve la rama atrás sobre 1 commit.",
  "It also moves the branch back over {n} commits.": "También mueve la rama atrás sobre {n} commits.",
  "It began on another branch than the one checked out now.": "Empezó en otra rama distinta de la actual.",
  "Turns show up here as the agent works. Faro keeps the last ten, to put a turn's files back or branch from it.": "Los turnos aparecen aquí mientras el agente trabaja. Faro guarda los últimos diez, para devolver los archivos de un turno o ramificar desde él.",
  "It's working. Restore waits for the turn to end.": "Está trabajando. Restaurar espera a que termine el turno.",
  "Your prompt is back in the composer.": "Tu mensaje está de vuelta en el cuadro de mensaje.",
  "j k move · a allow · d deny · 1–9 answer · ↵ open": "j k mover · a permitir · d denegar · 1–9 responder · ↵ abrir",
  // Review panel
  "Review": "Revisión",
  "Sends to {agent}": "Se envía a {agent}",
  "No agent in this workspace to send to.": "No hay un agente en este espacio de trabajo al que enviar.",
  "Nothing to review yet. A pull request, pstack findings and changed files show up here.": "Aún no hay nada que revisar. Aquí aparecen la pull request, los hallazgos de pstack y los archivos cambiados.",
  "Pull request status isn't available here.": "El estado de la pull request no está disponible aquí.",
  "Draft": "Borrador",
  "Merged": "Fusionada",
  "Closed": "Cerrada",
  "Approved": "Aprobada",
  "Changes requested": "Cambios solicitados",
  "Review required": "Revisión pendiente",
  "Conflicts": "Conflictos",
  "No checks": "Sin comprobaciones",
  "{count} passing": "{count} correctas",
  "{count} failing": "{count} fallando",
  "{count} running": "{count} en curso",
  "1 open comment": "1 comentario abierto",
  "{count} open comments": "{count} comentarios abiertos",
  "Fix": "Arreglar",
  "Fix what fails and answer the open comments": "Arregla lo que falla y responde a los comentarios abiertos",
  "Merge": "Fusionar",
  "Merge anyway": "Fusionar igualmente",
  "Auto-fix": "Autoarreglo",
  "Wake the agent when CI fails or a review comment lands": "Despierta al agente cuando falla la CI o llega un comentario de revisión",
  "Merge when ready": "Fusionar al estar lista",
  "Merge by itself once the checks pass and nothing is open": "Se fusiona sola cuando pasan las comprobaciones y no queda nada abierto",
  "Merge when ready is waiting: {why}": "Fusionar al estar lista espera: {why}",
  "Findings": "Hallazgos",
  "Send all": "Enviar todo",
  "Sent to {agent}": "Enviado a {agent}",
  "Changes": "Cambios",
  "Uncommitted": "Sin confirmar",
  "Last turn": "Último turno",
  "Tap a line to comment. The comments go to the agent together.": "Toca una línea para comentar. Los comentarios van juntos al agente.",
  "Couldn't read the changes: {error}": "No se pudieron leer los cambios: {error}",
  "Show the diff of {path}": "Mostrar el diff de {path}",
  "Hide the diff of {path}": "Ocultar el diff de {path}",
  "Loading the diff…": "Cargando el diff…",
  "Couldn't read the diff: {error}": "No se pudo leer el diff: {error}",
  "Try again": "Reintentar",
  "No textual changes.": "Sin cambios de texto.",
  "Show {count} more lines": "Mostrar {count} líneas más",
  "Show {count} more files": "Mostrar {count} archivos más",
  "The diff is cut here. Open the file in Paseo's Changes tab for the rest.": "El diff se corta aquí. Abre el archivo en la pestaña Cambios de Paseo para ver el resto.",
  "Comment on line {line}": "Comentar la línea {line}",
  "Comment on this line…": "Comenta esta línea…",
  "Add": "Añadir",
  "Remove comment": "Quitar comentario",
  "Dismiss": "Descartar",
  "1 comment": "1 comentario",
  "{count} comments": "{count} comentarios",
  "Send 1 comment": "Enviar 1 comentario",
  "Send {count} comments": "Enviar {count} comentarios",
  "Put in composer": "Pasar al compositor",
  "Put the comments in the composer to add words before sending": "Pasa los comentarios al compositor para añadir palabras antes de enviar",
  "Added to the composer of {agent}": "Añadido al compositor de {agent}",
  "The composer isn't available.": "El compositor no está disponible.",
  "A batch holds up to {count} comments. Send these, then add more.": "Un lote admite hasta {count} comentarios. Envía estos y luego añade más.",
  // Arena card
  "Judge anyway": "Juzgar igualmente",
  "Only this one passes the check, so Faro picked it.": "Solo este pasa la comprobación, así que Faro lo eligió.",
  "None passes the check; this one came closest.": "Ninguno pasa la comprobación; este fue el más cercano.",
  "The ones that pass made the same change; Faro kept this one.": "Los que pasan hicieron el mismo cambio; Faro se quedó con este.",
  "A judge is already comparing them.": "Un juez ya los está comparando.",
  "This arena's candidates are gone.": "Los candidatos de esta arena ya no están.",
  "No candidate is left to compare.": "No queda ningún candidato que comparar.",
  "The judge is comparing them.": "El juez los está comparando.",
  // Suggested rules
  "Suggested rules": "Reglas sugeridas",
  "Add to rules": "Añadir a las reglas",
  "Write this rule into .faro/config.json": "Escribe esta regla en .faro/config.json",
  "seen in 1 thread": "visto en 1 hilo",
  "seen in {count} threads": "visto en {count} hilos",
  // Daily path fixes
  "Project not on this host": "Proyecto no está en este equipo",
  "Project not on this host.": "El proyecto no está en este equipo.",
  "Your prompt is in the new thread's box.": "Tu mensaje está en el cuadro del hilo nuevo.",
  "Your prompt is in history: press ↑ in a new thread.": "Tu mensaje está en el historial: pulsa ↑ en un hilo nuevo.",
  "Couldn't save: {error}": "No se pudo guardar: {error}",
  "Handoff to {lane}.": "Traspaso a {lane}.",
  "Resumed.": "Reanudado.",
  "Auto-resume off.": "Reanudación automática desactivada.",
  "Nothing pending.": "Nada pendiente.",
  "That model bills extra credits. It needs your tap first.": "Ese modelo cobra créditos extra. Necesita tu confirmación antes.",
  "Spend credits: {who}": "Gastar créditos: {who}",
  "That model bills extra credits, and paid credits are off in Settings.": "Ese modelo cobra créditos extra, y los créditos de pago están desactivados en Ajustes.",
  "partial": "parcial",
  "Opus plans and debugs, GPT-6.2 Astra reviews, Gemini designs UI; Codex Sol, Sonnet, DeepSeek Flash and its free twin build; free models explore. When one plan runs low the next takes over.": "Opus planifica y depura, GPT-6.2 Astra revisa, Gemini diseña la interfaz; Codex Sol, Sonnet, DeepSeek Flash y su gemelo gratuito construyen; los modelos gratuitos exploran. Cuando un plan se queda corto, toma el relevo el siguiente.",
  "Spreads builds between DeepSeek Flash (and its free twin), Gemini Hydrogen and Sonnet, on free or cheap OpenCode models only, while keeping Opus/Sol for plans and hard bugs.": "Reparte las construcciones entre DeepSeek Flash (y su gemelo gratuito), Gemini Hydrogen y Sonnet, solo con modelos de OpenCode gratuitos o baratos, y reserva Opus/Sol para planes y errores difíciles.",
  "Gemini Neon (Antigravity) plans and designs, Fable reviews, Opus at xhigh takes hard bugs; Opus, Sonnet, DeepSeek Flash and free swarms build.": "Gemini Neon (Antigravity) planifica y diseña, Fable revisa, Opus en xhigh se encarga de los errores difíciles; Opus, Sonnet, DeepSeek Flash y enjambres gratuitos construyen.",
  "Moves builds and quick work to DeepSeek Flash first, raises reserve to 20%, and hands off across vendors.": "Lleva las construcciones y el trabajo rápido primero a DeepSeek Flash, sube la reserva al 20 % y traspasa entre proveedores.",
  "Blocks delegated Claude threads (`claude*`) so Codex and OpenCode Go run checks, builds, and reviews.": "Bloquea los hilos delegados de Claude (`claude*`) para que Codex y OpenCode Go hagan las comprobaciones, las construcciones y las revisiones.",
  "Prioritizes highest capability tiers (`quality` strategy, 5% reserve) across all active subscriptions.": "Prioriza los niveles de mayor capacidad (estrategia `quality`, reserva del 5 %) en todas las suscripciones activas.",
  "Maximizes fast Go/DeepSeek lanes (`saver` strategy) with minimal Claude spend across delegated tasks.": "Maximiza los carriles rápidos de Go/DeepSeek (estrategia `saver`) con el mínimo gasto de Claude en las tareas delegadas.",
  // Outage card
  "The provider is down.": "El proveedor está caído.",
  "Retry now": "Reintentar ahora",
  "Another model": "Otro modelo",
  "Continued on {lane}.": "Continúa en {lane}.",
  "Retrying now.": "Reintentando ahora.",
  "Retrying.": "Reintentando.",
  "It is working.": "Está trabajando.",
  "That agent is gone.": "Ese agente ya no existe.",
  "There is no outage here.": "Aquí no hay ninguna caída.",
  // 2.0: Home decisions, main agent, routing hint
  "PR #{number}": "PR #{number}",
  "PR #{number} ready to merge": "PR #{number} lista para fusionar",
  "PR #{number} merge held": "PR #{number} con la fusión retenida",
  "Those findings are gone: the report changed.": "Esos hallazgos ya no están: el informe cambió.",
  "Send to the agent": "Enviar al agente",
  "Plans, hands the work to routed workers in {name} and reports back here.": "Planifica, reparte el trabajo entre ayudantes enrutados en {name} y te informa aquí.",
  "Plans and hands work to routed workers. Pick a project to let them change code.": "Planifica y reparte el trabajo entre ayudantes enrutados. Elige un proyecto para que puedan cambiar código.",
  "Failed today": "Fallidos hoy",
  "of {count} turns": "de {count} turnos",
  "1 turn and {time} of agent time today": "1 turno y {time} de agente hoy",
  "j k move · a allow or merge · f fix · d deny · 1–9 answer · ↵ open": "j k mover · a permitir o fusionar · f arreglar · d denegar · 1–9 responder · ↵ abrir",
  "j k move · ↵ open": "j k mover · ↵ abrir",
  "quota used": "cuota usada",
  "Search projects": "Buscar proyectos",
  plans: "planifica",
  builds: "construye",
  debugs: "depura",
  reviews: "revisa",
  UI: "interfaz",
  explores: "explora",
  quick: "rápido",
  // 2.0: Review
  "Click a line to comment.": "Haz clic en una línea para comentar.",
  "Tap a line to comment.": "Toca una línea para comentar.",
  "Sent to a new agent on {model}": "Enviado a un agente nuevo con {model}",
  "Started an agent on {model}.": "Agente iniciado con {model}.",
  "Two vendors are trying to break the diff…": "Dos proveedores intentan romper el diff…",
  "No agent in this workspace yet.": "Aún no hay ningún agente en este espacio.",
  "Send to a new agent": "Enviar a un agente nuevo",
  "Start an agent": "Iniciar un agente",
  "Interrogating…": "Interrogando…",
  "Two vendors try to break the diff; only findings that fail in your repo are kept": "Dos proveedores intentan romper el diff; solo se quedan los hallazgos que fallan en tu repositorio",
  // 2.0: Settings
  "Any model (billed per use)": "Cualquier modelo (se cobra por uso)",
  "When a plan runs out": "Cuando se acaba un plan",
  "Hand off to another vendor": "Traspasar a otro proveedor",
  "Without waiting for a click or the reset.": "Sin esperar a un clic ni al reinicio.",
  "Never on its own": "Nunca por su cuenta",
  "Only threads Faro delegated": "Solo los hilos que delegó Faro",
  "Every thread": "Todos los hilos",
  "When a vendor is down": "Cuando un proveedor está caído",
  "A retry sends \"continue\" to the agent.": "Cada reintento envía \"continue\" al agente.",
  "Show a card": "Mostrar una tarjeta",
  "Wait and retry": "Esperar y reintentar",
  "Hand off at once": "Traspasar enseguida",
  "Paid credits": "Créditos de pago",
  "Ask on the card first": "Preguntar antes en la tarjeta",
  "Never offer them": "No ofrecerlos nunca",
  "Allowed as a last resort": "Permitidos como último recurso",
  // 2.0: Sidebar
  "Unpin {name}": "Desfijar {name}",
  "Pin {name}": "Fijar {name}",
  "No threads yet. Start one": "Aún no hay hilos. Empieza uno",
  // 2.0: Checkpoints, files the turn created
  "Restoring puts tracked files back and saves what is there as a stash. Files the turn created stay, unless you tick the box to move them to the trash; Undo brings them back.": "Restaurar devuelve los archivos con seguimiento y guarda lo que hay en un stash. Los archivos que creó el turno se quedan, salvo que marques la casilla para moverlos a la papelera; Deshacer los devuelve.",
  "Also move the 1 new file to the trash": "Mover también a la papelera el archivo nuevo",
  "Also move the {n} new files to the trash": "Mover también a la papelera los {n} archivos nuevos",
  "{n} more": "{n} más",
};

let lang: "en" | "es" | null = null;
/** The app's own language (Paseo's client.i18n.locale), when the host says. */
let appLocale: (() => string | undefined) | null = null;

/** main.tsx hands over the app's locale; Faro follows it unless you picked a language in its settings. */
export function followAppLocale(read: (() => string | undefined) | null): void {
  appLocale = read;
  lang = null;
}

function detect(): "en" | "es" {
  try {
    const forced = (globalThis as { localStorage?: Storage }).localStorage?.getItem("faro.lang");
    if (forced === "es" || forced === "en") return forced;
  } catch {
    // Storage blocked: follow the device.
  }
  let app: string | undefined;
  try {
    app = appLocale?.();
  } catch {
    app = undefined;
  }
  const nav = (globalThis as { navigator?: { language?: string } }).navigator;
  return (app ?? nav?.language ?? "").toLowerCase().startsWith("es") ? "es" : "en";
}

export function currentLang(): "en" | "es" {
  return (lang ??= detect());
}

export function setLang(next: "en" | "es" | null): void {
  try {
    const storage = (globalThis as { localStorage?: Storage }).localStorage;
    if (next) storage?.setItem("faro.lang", next);
    else storage?.removeItem("faro.lang");
  } catch {
    // Storage blocked: the choice lasts this session.
  }
  lang = next ?? detect();
}

export function t(en: string, vars?: Vars): string {
  const base = currentLang() === "es" ? (ES[en] ?? en) : en;
  return vars ? base.replace(/\{(\w+)\}/g, (_, k: string) => (k in vars ? String(vars[k]) : `{${k}}`)) : base;
}

/** "3m", "2h", "5d": short relative time from an ISO date. */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "";
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 45) return t("now");
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}
