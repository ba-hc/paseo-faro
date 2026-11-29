/**
 * Small client helpers for 1.7.0: the DOM bridge bookmarklet (pick an element in your running app,
 * copy its selector, React component and a note for the composer), turning a pasted element into
 * a prompt, and dictation turned into a structured prompt.
 */

export const ELEMENT_TAG = "FARO-ELEMENT ";

/**
 * The bookmarklet. Click it on your dev page, hover, click an element, type a note: a
 * `FARO-ELEMENT {...}` line goes to the clipboard. Esc cancels. Nothing leaves the page.
 */
export function bookmarklet(): string {
  const src = `(function(){
if(window.__faroPick)return;window.__faroPick=1;
var box=document.createElement('div');
box.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #7c5cff;background:rgba(124,92,255,.12);border-radius:3px;transition:all .05s';
document.body.appendChild(box);
function sel(el){var parts=[];while(el&&el.nodeType===1&&parts.length<6){var s=el.tagName.toLowerCase();if(el.id){parts.unshift(s+'#'+el.id);break;}var t=el.getAttribute('data-testid');if(t){parts.unshift(s+'[data-testid="'+t+'"]');break;}var cls=(el.className&&typeof el.className==='string')?el.className.trim().split(/\\s+/).filter(function(c){return c&&c.length<30;}).slice(0,2):[];if(cls.length)s+='.'+cls.join('.');var p=el.parentElement;if(p){var same=[].filter.call(p.children,function(x){return x.tagName===el.tagName;});if(same.length>1)s+=':nth-of-type('+(same.indexOf(el)+1)+')';}parts.unshift(s);el=p;}return parts.join(' > ');}
function comp(el){for(var k in el){if(k.indexOf('__reactFiber$')===0||k.indexOf('__reactInternalInstance$')===0){var f=el[k],names=[];while(f&&names.length<3){var ty=f.type;if(ty&&typeof ty!=='string'){var n=ty.displayName||ty.name;if(n&&names.indexOf(n)<0)names.push(n);}f=f.return;}return names.join(' < ');}}return '';}
function move(e){var r=e.target.getBoundingClientRect();box.style.left=r.left+'px';box.style.top=r.top+'px';box.style.width=r.width+'px';box.style.height=r.height+'px';}
function done(){document.removeEventListener('mousemove',move,true);document.removeEventListener('click',pick,true);document.removeEventListener('keydown',key,true);box.remove();window.__faroPick=0;}
function key(e){if(e.key==='Escape'){e.preventDefault();done();}}
function pick(e){e.preventDefault();e.stopPropagation();var el=e.target;done();var note=prompt('Faro: what should change here?','')||'';var data={url:location.href,selector:sel(el),component:comp(el),text:(el.innerText||'').trim().slice(0,160),size:Math.round(el.getBoundingClientRect().width)+'x'+Math.round(el.getBoundingClientRect().height),note:note};var line='${ELEMENT_TAG}'+JSON.stringify(data);if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(line).then(function(){},function(){prompt('Copy this into Faro:',line);});}else prompt('Copy this into Faro:',line);}
document.addEventListener('mousemove',move,true);document.addEventListener('click',pick,true);document.addEventListener('keydown',key,true);
})();`;
  return `javascript:${encodeURIComponent(src.replace(/\n/g, ""))}`;
}

export type PickedElement = { url: string; selector: string; component: string; text: string; size: string; note: string };

/** A pasted bookmarklet line, or null. */
export function parseElement(text: string): PickedElement | null {
  const at = text.indexOf(ELEMENT_TAG);
  if (at < 0) return null;
  try {
    const d = JSON.parse(text.slice(at + ELEMENT_TAG.length).trim()) as Partial<PickedElement>;
    if (typeof d.selector !== "string") return null;
    const s = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
    return { url: s(d.url, 300), selector: s(d.selector, 400), component: s(d.component, 200), text: s(d.text, 200), size: s(d.size, 20), note: s(d.note, 1000) };
  } catch {
    return null;
  }
}

/** The element as a brief for the agent. */
export function elementPrompt(e: PickedElement): string {
  return [
    e.note.trim() || "Change this element:",
    "",
    "## Element",
    `- Page: ${e.url}`,
    `- Selector: \`${e.selector}\``,
    ...(e.component ? [`- React: ${e.component}`] : []),
    ...(e.text ? [`- Text: "${e.text}"`] : []),
    ...(e.size ? [`- Size: ${e.size}`] : []),
    "",
    "Find the component that renders it before editing, and check the page after.",
  ].join("\n");
}

/** Spanish verbs a dictated rule starts with after "no": "no toques", "no cambie" (tú and usted). */
const ES_DONT =
  /^no (?:toque|cambie|modifique|use|añada|agregue|borre|elimine|quite|rompa|haga|ponga|meta|instale|suba|cree|edite|mueva|renombre|duplique|introduzca|deje|olvide|reescriba|refactorice|actualice|empuje|publique|ejecute|dependa)s?(?![a-záéíóúñ])/i;

/**
 * A spoken limit: "don't…", "never…", "avoid…", "without…", "no new deps"; in Spanish "no toques…",
 * "nunca…", "sin…". A plain "No spinner shows" or "No files changed" describes the bug and stays in
 * the goal: "no" counts only before words that make it a rule. Exported for tests.
 */
export function isLimit(sentence: string): boolean {
  const s = sentence.trim();
  if (/^(?:don'?t|do not|never|avoid|without|nunca|jamás|sin)(?:\s|,|$)/i.test(s)) return true;
  if (/^no (?:new|more|extra|other|further|changes|edits|breaking|external|additional)\b/i.test(s)) return true;
  return ES_DONT.test(s);
}

/**
 * Dictation into a prompt: sentences that forbid go under Limits, sentences about checking under
 * Done when, the rest is the task. A short dictation stays as it was said.
 */
export function structureDictation(raw: string): string {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text) return "";
  const sentences = text
    .split(/(?<=[.!?])\s+|\s+(?:and then|then|also|además|luego|después)\s+/i)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1));
  const limits: string[] = [];
  const done: string[] = [];
  const task: string[] = [];
  for (const s of sentences) {
    if (isLimit(s)) limits.push(s);
    else if (/\b(make sure|check|verify|test|tests pass|should pass|asegúrate|comprueba|verifica|que pasen)\b/i.test(s)) done.push(s);
    else task.push(s);
  }
  if (!limits.length && !done.length) return sentences.join(" ").replace(/([^.!?])$/, "$1.");
  const list = (xs: string[]) => xs.map((x) => `- ${x.replace(/[.]$/, "")}`).join("\n");
  return [
    "## Goal",
    task.join(" ") || "(see below)",
    ...(limits.length ? ["", "## Limits", list(limits)] : []),
    ...(done.length ? ["", "## Done when", list(done)] : []),
  ].join("\n");
}

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  /** Stops without a final result (Chrome, Safari). */
  abort?(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
};

/** The browser's speech recognizer, or null (native app, Firefox). */
export function speechRecognizer(): Recognition | null {
  const g = globalThis as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition; navigator?: { language?: string } };
  const Ctor = g.SpeechRecognition ?? g.webkitSpeechRecognition;
  if (!Ctor) return null;
  try {
    const r = new Ctor();
    r.lang = g.navigator?.language ?? "en-US";
    r.continuous = true;
    // Words show while you speak; only final results are kept.
    r.interimResults = true;
    return r;
  } catch {
    return null;
  }
}
