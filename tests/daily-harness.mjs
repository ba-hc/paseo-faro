// Shared by tests/v2-daily-client.test.mjs and tests/v2-daily-touch.test.mjs: loads the client's screens under Node the way
// tests/cards.test.mjs does (tests/cards-loader.mjs + tests/cards-stubs.mjs) and swaps the stubs' stateless hooks for slot
// based ones, so a component can be rendered again after its setState or ref writes, and its effects run when a test says so.
// Import this first: the stubs are read once, when a client file first imports them.
import "./register.mjs";
import { register } from "node:module";

register("./cards-loader.mjs", import.meta.url);
export const stubs = await import("./cards-stubs.mjs");

/** What the plugin SDK's hooks answer; a test sets what it needs before it renders. */
export const world = {
  paseo: null,
  projects: [],
  project: null,
  agent: null,
  settings: { status: "ready", values: {}, revision: "1", saving: false, saveError: null, save: async () => true },
  toasts: [],
};
export const toast = {
  show: (message) => void world.toasts.push({ kind: "show", message }),
  error: (message) => void world.toasts.push({ kind: "error", message }),
};

let cur = null;

/** A component with its own hook slots, rendered as often as a test likes. */
export function component(fn) {
  const inst = { slots: [], i: 0, pending: [], cleanups: [] };
  return {
    inst,
    render(props) {
      const before = cur;
      cur = inst;
      inst.i = 0;
      inst.pending = [];
      try {
        return fn(props);
      } finally {
        cur = before;
      }
    },
    /** Runs the effects the last render asked for (dependencies are not compared: every one runs). */
    runEffects() {
      for (const cleanup of inst.cleanups.splice(0)) cleanup?.();
      for (const effect of inst.pending.splice(0)) inst.cleanups.push(effect());
    },
    /** What React does when the component goes away. */
    unmount() {
      for (const cleanup of inst.cleanups.splice(0)) cleanup?.();
    },
  };
}

const slot = (init) => {
  const k = cur.i++;
  if (!(k in cur.slots)) cur.slots[k] = init();
  return [cur.slots[k], k, cur];
};
stubs.react.useState = (init) => {
  const [value, k, inst] = slot(() => (typeof init === "function" ? init() : init));
  return [value, (v) => void (inst.slots[k] = typeof v === "function" ? v(inst.slots[k]) : v)];
};
stubs.react.useRef = (init) => slot(() => ({ current: init }))[0];
stubs.react.useEffect = (fn) => void cur.pending.push(fn);


stubs.client.useRpc = (contract) => (input) => {
  stubs.state.asked.add(contract?.name ?? "?");
  return stubs.state.answer(contract, input);
};
stubs.client.usePaseo = () => world.paseo;
stubs.client.useProjects = () => world.projects;
stubs.client.useProject = () => world.project;
stubs.client.useSettings = () => world.settings;
stubs.client.useAgent = (_ref, select) => (world.agent ? (select ? select(world.agent) : world.agent) : null);
stubs.ui.useToast = () => toast;

/** The theme colours every screen reads: any name is a colour. */
export const theme = { colors: new Proxy({}, { get: (_t, k) => (typeof k === "string" ? "#888888" : undefined) }) };

/** Every element under a tree: children, and any prop that holds an element (`actions`, `trailing`, a Popover's body). */
export function* walk(n) {
  if (n == null || typeof n !== "object") return;
  if (Array.isArray(n)) {
    for (const x of n) yield* walk(x);
    return;
  }
  if (n.$$typeof) {
    yield n;
    for (const v of Object.values(n.props ?? {})) yield* walk(v);
  }
}
export const findAll = (tree, pred) => [...walk(tree)].filter(pred);
export const find = (tree, pred) => findAll(tree, pred)[0];

/** The text a tree shows, joined with " | ". */
export function texts(tree) {
  const out = [];
  const go = (n) => {
    if (n == null || n === false) return;
    if (typeof n === "string" || typeof n === "number") return void out.push(String(n));
    if (Array.isArray(n)) return void n.forEach(go);
    if (n.$$typeof) {
      go(n.props?.children);
      go(n.props?.label);
    }
  };
  go(tree);
  return out.join(" | ");
}

/** Lets promises that are already resolvable settle. */
export const settle = () => new Promise((resolve) => setImmediate(resolve));
