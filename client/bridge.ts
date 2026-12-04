/**
 * Small client helpers for 1.7.0: the DOM bridge bookmarklet (pick an element in your running app,
 * copy its selector, React component and a note for the composer), turning a pasted element into
 * a prompt, and dictation turned into a structured prompt.
 */

export const ELEMENT_TAG = "FARO-ELEMENT ";

/**
 * The bookmarklet. Click it on your dev page, hover, click an element, type a note: a
 * `FARO-ELEMENT {...}` line goes to the clipboard. A label by the box names the React component
 * and the tag; the wheel or ArrowUp/ArrowDown moves to the parent or back to the child (off an
 * inner SVG path, say), Enter picks with the keyboard, Esc cancels. Nothing leaves the page.
 * The injected code is plain ES5: every line ends in `;` or `}` because the newlines are dropped.
 */
export function bookmarklet(): string {
  const src = `(function(){
if(window.__faroPick)return;window.__faroPick=1;
var box=document.createElement('div');
box.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #7c5cff;background:rgba(124,92,255,.12);border-radius:3px;transition:all .05s';
var lab=document.createElement('div');
lab.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;max-width:60vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding:2px 7px;border-radius:5px;background:#7c5cff;color:#fff;font:600 11px/16px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;box-shadow:0 2px 8px rgba(0,0,0,.25)';
document.body.appendChild(box);document.body.appendChild(lab);
var cur=null,hover=null,trail=[],raf=0,next=null,spin=0;
function css(s){s=String(s);return(window.CSS&&window.CSS.escape)?window.CSS.escape(s):s.replace(/[^a-zA-Z0-9_-]/g,function(c){return '\\\\'+c;});}
function attr(s){return String(s).replace(/["\\\\]/g,'\\\\$&');}
function sel(el){var parts=[];while(el&&el.nodeType===1&&parts.length<6){var s=el.tagName.toLowerCase();if(el.id){parts.unshift(s+'#'+css(el.id));break;}var t=el.getAttribute('data-testid');if(t){parts.unshift(s+'[data-testid="'+attr(t)+'"]');break;}var cls=(el.className&&typeof el.className==='string')?el.className.trim().split(/\\s+/).filter(function(c){return c&&c.length<30;}).slice(0,2):[];if(cls.length)s+='.'+cls.map(css).join('.');var p=el.parentElement;if(p){var same=[].filter.call(p.children,function(x){return x.tagName===el.tagName;});if(same.length>1)s+=':nth-of-type('+(same.indexOf(el)+1)+')';}parts.unshift(s);el=p;}return parts.join(' > ');}
function comp(el){for(var k in el){if(k.indexOf('__reactFiber$')===0||k.indexOf('__reactInternalInstance$')===0){var f=el[k],names=[];while(f&&names.length<3){var ty=f.type;if(ty&&typeof ty!=='string'){var n=ty.displayName||ty.name;if(n&&names.indexOf(n)<0)names.push(n);}f=f.return;}return names.join(' < ');}}return '';}
function draw(){if(!cur)return;var r=cur.getBoundingClientRect();box.style.left=r.left+'px';box.style.top=r.top+'px';box.style.width=r.width+'px';box.style.height=r.height+'px';var c=comp(cur).split(' < ')[0];lab.textContent=(c?c+' \\u00b7 ':'')+cur.tagName.toLowerCase()+'   \\u2191\\u2193';var w=lab.offsetWidth,h=lab.offsetHeight,top=r.top-h-4;if(top<2)top=Math.min(r.bottom+4,window.innerHeight-h-2);lab.style.left=Math.max(2,Math.min(r.left,window.innerWidth-w-2))+'px';lab.style.top=Math.max(2,top)+'px';}
function set(el){if(!el||el===document.documentElement)return;cur=el;draw();}
function frame(){raf=0;if(next&&next!==hover&&next!==document.documentElement){hover=next;trail=[];spin=0;cur=next;}draw();}
function move(e){next=e.target;if(!raf)raf=requestAnimationFrame(frame);}
function up(){if(cur&&cur.parentElement&&cur.parentElement!==document.documentElement){trail.push(cur);set(cur.parentElement);}}
function down(){var k=trail.pop();if(k)set(k);else if(cur&&cur.firstElementChild)set(cur.firstElementChild);}
function wheel(e){e.preventDefault();e.stopPropagation();spin+=e.deltaMode===1?e.deltaY*40:e.deltaY;if(spin<=-40){spin=0;up();}else if(spin>=40){spin=0;down();}}
function scroll(){if(!raf)raf=requestAnimationFrame(frame);}
function done(){document.removeEventListener('mousemove',move,true);document.removeEventListener('click',pick,true);document.removeEventListener('keydown',key,true);document.removeEventListener('wheel',wheel,true);window.removeEventListener('scroll',scroll,true);if(raf)cancelAnimationFrame(raf);box.remove();lab.remove();window.__faroPick=0;}
function key(e){if(e.key==='Escape'){e.preventDefault();done();}else if(e.key==='ArrowUp'){e.preventDefault();up();}else if(e.key==='ArrowDown'){e.preventDefault();down();}else if(e.key==='Enter'&&cur){e.preventDefault();take(cur);}}
function pick(e){e.preventDefault();e.stopPropagation();take(hover&&cur&&e.target===hover?cur:e.target);}
function take(el){done();var note=prompt('Faro: what should change here?','')||'';var data={url:location.href,selector:sel(el),component:comp(el),text:(el.innerText||'').trim().slice(0,160),size:Math.round(el.getBoundingClientRect().width)+'x'+Math.round(el.getBoundingClientRect().height),note:note};var line='${ELEMENT_TAG}'+JSON.stringify(data);if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(line).then(function(){},function(){prompt('Copy this into Faro:',line);});}else prompt('Copy this into Faro:',line);}
document.addEventListener('mousemove',move,true);document.addEventListener('click',pick,true);document.addEventListener('keydown',key,true);document.addEventListener('wheel',wheel,{capture:true,passive:false});window.addEventListener('scroll',scroll,true);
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
    // No regex lookbehind: Hermes and Safari before 16.4 throw on it at parse time. The marker keeps
    // the sentence's punctuation while splitting on it as the lookbehind did.
    .replace(/([.!?])\s+/g, "$1\u0000")
    .split(/\u0000|\s+(?:and then|then|also|además|luego|después)\s+/i)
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
