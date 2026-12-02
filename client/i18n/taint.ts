/** Spanish for Faro 1.13 (taint), keyed by the English text exactly as written in the code. */
export const ES_TAINT: Readonly<Record<string, string>> = {
  // The three legs, and the banner's sentence for each leg a request can be the third of.
  "Untrusted content": "Contenido no fiable",
  Secrets: "Secretos",
  "Sends data out": "Envía datos fuera",
  "Third leg: this would send data out, after the agent read untrusted content and touched a secret.":
    "Tercera pata: esto enviaría datos fuera, después de que el agente leyó contenido no fiable y tocó un secreto.",
  "Third leg: this would read a secret, after the agent read untrusted content and sent data out.":
    "Tercera pata: esto leería un secreto, después de que el agente leyó contenido no fiable y envió datos fuera.",
  "Third leg: this would read untrusted content, after the agent touched a secret and sent data out.":
    "Tercera pata: esto leería contenido no fiable, después de que el agente tocó un secreto y envió datos fuera.",
  // The banner and the card.
  "this request": "esta petición",
  "Faro never answers this one for you. Allowing it takes a hold.": "Faro nunca responde a esta por ti. Para permitirla hay que mantener pulsado.",
  "Reset tracking": "Reiniciar el seguimiento",
  "Tap again to reset": "Toca otra vez para reiniciar",
  "Reset what Faro tracked for this agent": "Reiniciar lo que Faro ha seguido de este agente",
  "Started over. Faro tracks this agent from now.": "Reiniciado. Faro sigue a este agente desde ahora.",
  "All three risks in one session": "Los tres riesgos en una sesión",
  "It ran without asking, so Faro couldn't hold it back. Look at what it did.": "Actuó sin preguntar, así que Faro no pudo frenarlo. Mira lo que hizo.",
  "Review the turn": "Revisar el turno",
  "Rule of Two · tracking started over": "Regla de dos · seguimiento reiniciado",
  // The permission card.
  "Third leg": "Tercera pata",
  "Third leg: all three risks at once": "Tercera pata: los tres riesgos a la vez",
  "Hold to allow": "Mantén para permitir",
  // Settings.
  "Rule of Two": "Regla de dos",
  Guard: "Vigilar",
  "An agent that read untrusted content, touched a secret and can send data out has all three ways to leak a key. Any two are fine. The request that would make three is never answered for you: it comes critical, and allowing it takes a hold.":
    "Un agente que leyó contenido no fiable, tocó un secreto y puede enviar datos fuera tiene las tres vías para filtrar una clave. Con dos no hay problema. La petición que haría tres nunca se responde por ti: llega como crítica y permitirla exige mantener pulsado.",
  "Off. Faro doesn't track what agents read or send, and answers requests as before.": "Apagado. Faro no sigue lo que los agentes leen o envían, y responde a las peticiones como antes.",
  // The in-app notice for a request that would complete the three (client/notice.tsx).
  "{name} could leak data": "{name} podría filtrar datos",
};
