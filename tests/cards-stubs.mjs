// Stand-ins for the modules Paseo gives a plugin's client (react, react-native, react-query, the plugin SDK), so the
// cards in client/ can be rendered once under Node by tests/cards.test.mjs. Rendering here means: call every component
// with its props, all the way down, and look at what comes out. Effects never run and state never changes; `state.open`
// starts every piece of boolean state that starts false at true instead, to reach folded rows and other paths.

/** What the test sets before a render. */
export const state = {
  /** Start boolean state that starts false at true. */
  open: false,
  /** The answer an RPC gives: called with its contract. */
  answer: (_contract) => undefined,
  /** The RPCs asked during the last render. */
  asked: new Set(),
};

// ── react ────────────────────────────────────────────────────────────────────────────────────────
const ELEMENT = Symbol.for("react.element");
const FRAGMENT = Symbol.for("react.fragment");
/** Marks the children array of an element written with several children, which needs no keys. */
export const STATIC = Symbol("static children");

const element = (type, props, key) => ({ $$typeof: ELEMENT, type, props: props ?? {}, key: key ?? null });
function createElement(type, props, ...children) {
  const p = { ...(props ?? {}) };
  const key = p.key ?? null;
  delete p.key;
  if (children.length === 1) p.children = children[0];
  else if (children.length > 1) {
    children[STATIC] = true;
    p.children = children;
  }
  return element(type, p, key);
}
function createContext(value) {
  const ctx = { value };
  ctx.Provider = { provides: ctx };
  ctx.Consumer = (p) => p.children(ctx.value);
  return ctx;
}
const list = (c) => (Array.isArray(c) ? c.flat(Infinity) : c == null ? [] : [c]);

export const react = {
  createElement,
  Fragment: FRAGMENT,
  memo: (C) => C,
  forwardRef: (render) => (props) => render(props, null),
  createContext,
  useContext: (ctx) => ctx.value,
  useState(init) {
    let v = typeof init === "function" ? init() : init;
    if (state.open && v === false) v = true;
    return [v, () => {}];
  },
  useReducer: (_r, init, f) => [f ? f(init) : init, () => {}],
  useEffect: () => {},
  useLayoutEffect: () => {},
  useRef: (current) => ({ current }),
  useMemo: (f) => f(),
  useCallback: (f) => f,
  useId: () => "id-1",
  useSyncExternalStore: (_subscribe, get) => get(),
  isValidElement: (x) => !!x && x.$$typeof === ELEMENT,
  Children: { toArray: list, map: (c, f) => list(c).map(f), count: (c) => list(c).length, only: (c) => c, forEach: (c, f) => list(c).forEach(f) },
  cloneElement: (e, p) => element(e.type, { ...e.props, ...p }, e.key),
  Component: class {},
};

export const jsxRuntime = {
  jsx: element,
  jsxs(type, props, key) {
    if (Array.isArray(props?.children)) props.children[STATIC] = true;
    return element(type, props, key);
  },
  Fragment: FRAGMENT,
};

// ── react-native ─────────────────────────────────────────────────────────────────────────────────
class AnimatedValue {
  constructor(v) {
    this.v = v;
  }
  setValue(v) {
    this.v = v;
  }
  interpolate() {
    return this;
  }
  addListener() {
    return "listener";
  }
  removeListener() {}
  removeAllListeners() {}
  stopAnimation() {}
}
const animation = () => ({ start: (done) => done?.({ finished: true }), stop() {}, reset() {} });
const gone = () => ({ remove() {} });

export const rn = {
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  TextInput: "TextInput",
  Image: "Image",
  Modal: "Modal",
  Platform: { OS: "web", select: (o) => ("web" in o ? o.web : o.default), Version: 1 },
  StyleSheet: { create: (x) => x, hairlineWidth: 1, flatten: (x) => (Array.isArray(x) ? Object.assign({}, ...x.flat(Infinity).filter(Boolean)) : x), absoluteFill: {}, absoluteFillObject: {} },
  Animated: {
    View: "Animated.View",
    Text: "Animated.Text",
    Image: "Animated.Image",
    ScrollView: "Animated.ScrollView",
    Value: AnimatedValue,
    timing: animation,
    spring: animation,
    loop: animation,
    sequence: animation,
    parallel: animation,
    stagger: animation,
    delay: animation,
    event: () => () => {},
    createAnimatedComponent: (C) => C,
  },
  Easing: new Proxy({}, { get: () => () => (x) => x }),
  AccessibilityInfo: { isReduceMotionEnabled: async () => false, addEventListener: gone, announceForAccessibility() {} },
  LayoutAnimation: { configureNext() {}, create: () => ({}), Presets: {}, Types: {}, Properties: {} },
  PanResponder: { create: () => ({ panHandlers: {} }) },
  Linking: { openURL: async () => undefined },
  useWindowDimensions: () => ({ width: 1200, height: 800, scale: 1, fontScale: 1 }),
  Dimensions: { get: () => ({ width: 1200, height: 800, scale: 1, fontScale: 1 }), addEventListener: gone },
};

// ── @tanstack/react-query ────────────────────────────────────────────────────────────────────────
const nothing = () => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : nothing()), apply: () => undefined });
export const rq = {
  keepPreviousData: (x) => x,
  useQuery(opts) {
    const idle = { data: undefined, isLoading: false, isPending: true, isFetching: false, isSuccess: false, isError: false, error: null, status: "pending", refetch: async () => undefined };
    if (opts.enabled === false) return idle;
    let data = opts.queryFn({ queryKey: opts.queryKey, signal: new AbortController().signal });
    // The RPC stand-ins answer at once; an answer that is a promise is "still loading".
    if (data && typeof data.then === "function") {
      data.catch(() => undefined);
      return { ...idle, isLoading: true };
    }
    if (data !== undefined && opts.select) data = opts.select(data);
    return { ...idle, data, isLoading: false, isPending: false, isSuccess: true, status: "success", dataUpdatedAt: Date.now() };
  },
  useQueryClient: nothing,
};

// ── @getpaseo/plugin/client and its ui ───────────────────────────────────────────────────────────
export const client = {
  useRpc: (contract) => (_input) => {
    state.asked.add(contract?.name ?? "?");
    return state.answer(contract);
  },
  useSettings: () => ({ status: "ready", values: {}, revision: "1", update: async () => undefined }),
  useSubscription: () => undefined,
  useAgent: () => null,
  useAgents: () => [],
  useComposer: () => null,
  useComposers: () => [],
  useHosts: () => [],
  useProject: () => null,
  useProjects: () => [],
  useTerminal: () => null,
  useTerminals: () => [],
  useWorkspace: () => null,
  useWorkspaces: () => [],
  usePaseo: nothing,
  // The Review panel's (tests/v2-0-3.test.mjs loads it for its trust strip).
  useTabState: (_tab, _schema, init) => [init, () => undefined],
  openExternalUrl: () => undefined,
};

export const ui = {
  Action: "ui.Action",
  Icon: "ui.Icon",
  Markdown: "ui.Markdown",
  Modal: "ui.Modal",
  ScrollView: "ui.ScrollView",
  SettingsAction: "ui.SettingsAction",
  SettingsCard: "ui.SettingsCard",
  SettingsInput: "ui.SettingsInput",
  SettingsRow: "ui.SettingsRow",
  SettingsSection: "ui.SettingsSection",
  SettingsSelect: "ui.SettingsSelect",
  SettingsSwitch: "ui.SettingsSwitch",
  SidebarRow: "ui.SidebarRow",
  TextInput: "ui.TextInput",
  copyText: async () => undefined,
  useToast: nothing,
};

// ── Rendering ────────────────────────────────────────────────────────────────────────────────────
const TEXT_HOSTS = new Set(["Text", "Animated.Text", "TextInput", "ui.TextInput", "ui.Markdown"]);

/**
 * Renders an element tree all the way down. Returns the text it shows, how many views and buttons it has, and what
 * React Native would complain about: text outside a <Text>, a list made with map whose items have no key or repeat
 * one, something that isn't an element. A component that throws is rethrown with where it was.
 */
export function render(root) {
  const texts = [];
  const problems = [];
  let views = 0;
  let buttons = 0;
  const at = (path) => path.slice(-3).join(" > ") || "the top";
  const walk = (n, inText, path) => {
    if (n == null || n === false || n === true || n === "") return;
    if (typeof n === "string" || typeof n === "number") {
      if (!inText && String(n).trim()) problems.push(`text "${String(n).slice(0, 60)}" outside a <Text>, under ${at(path)}`);
      texts.push(String(n));
      return;
    }
    if (Array.isArray(n)) {
      const items = n.filter((x) => x && x.$$typeof === ELEMENT);
      if (!n[STATIC] && items.length > 1) {
        const seen = new Set();
        for (const { key } of items) {
          if (key == null) problems.push(`a list without keys, under ${at(path)}`);
          else if (seen.has(key)) problems.push(`the key "${key}" twice in one list, under ${at(path)}`);
          seen.add(key);
        }
      }
      for (const x of n) walk(x, inText, path);
      return;
    }
    if (n.$$typeof !== ELEMENT) {
      problems.push(`something that isn't an element (${typeof n}), under ${at(path)}`);
      return;
    }
    const { type, props } = n;
    if (type === FRAGMENT) return walk(props.children, inText, path);
    if (typeof type === "string") {
      views++;
      if (props.onPress) buttons++;
      const children = typeof props.children === "function" ? props.children({ pressed: false, hovered: false, focused: false }) : props.children;
      return walk(children, inText || TEXT_HOSTS.has(type), [...path, type]);
    }
    if (type && type.provides) {
      const ctx = type.provides;
      const before = ctx.value;
      ctx.value = props.value;
      try {
        return walk(props.children, inText, path);
      } finally {
        ctx.value = before;
      }
    }
    if (typeof type === "function") {
      const name = type.displayName || type.name || "a component";
      let out;
      try {
        out = type(props);
      } catch (error) {
        if (error && error.where) throw error;
        throw Object.assign(new Error(`${name} threw: ${error?.message ?? error}`), { where: [...path, name].slice(-6).join(" > "), cause: error });
      }
      return walk(out, inText, [...path, name]);
    }
    problems.push(`an element of an unknown type, under ${at(path)}`);
  };
  walk(root, false, []);
  return { text: texts.join(" ").replace(/\s+/g, " ").trim(), views, buttons, problems: [...new Set(problems)] };
}

export const h = (type, props) => element(type, props, null);

// ── Made-up answers ──────────────────────────────────────────────────────────────────────────────
/**
 * An answer that fills every field a zod schema has. Variant 0 takes the first choice of every enum and union, fills
 * every nullable field and sets booleans true; variant 1 takes the last choices, leaves nullables null and sets
 * booleans false. Lists get two items, which differ (their strings, numbers and enum choices), so keys stay unique.
 */
export function madeUp(schema, variant, key = "", nth = 0, count = { n: 0 }) {
  const def = schema?._zod?.def;
  if (!def) return null;
  const next = () => ++count.n;
  switch (def.type) {
    case "object": {
      const o = {};
      for (const [k, s] of Object.entries(def.shape)) o[k] = madeUp(s, variant, k, nth, count);
      return o;
    }
    case "array": {
      let n = 2;
      for (const ch of def.checks ?? []) {
        const d = ch._zod?.def;
        if (d?.check === "max_length") n = Math.min(n, d.maximum);
        if (d?.check === "min_length") n = Math.max(n, d.minimum);
        if (d?.check === "length_equals") n = d.length;
      }
      return Array.from({ length: n }, (_x, i) => madeUp(def.element, variant, key, i, count));
    }
    case "string": {
      let s;
      if (def.format === "datetime" || /(^at$|At$|since|when|date|time|started|finished|ended)/i.test(key)) s = new Date(Date.UTC(2026, 11, 2, 10, 0, next() % 60)).toISOString();
      else if (/sha|^base|commit|tree|^head/i.test(key)) s = (String(next()).padStart(4, "0") + "abcdef0123456789abcdef0123456789abcdef01").slice(0, 40);
      else if (/path|file|where|^cwd|dir/i.test(key)) s = `src/${key || "thing"}${next()}.ts`;
      else s = `${key || "words"} ${next()}`;
      for (const ch of def.checks ?? []) {
        const d = ch._zod?.def;
        if (d?.check === "max_length" && s.length > d.maximum) s = s.slice(0, d.maximum);
        if (d?.check === "min_length" && s.length < d.minimum) s = s.padEnd(d.minimum, "x");
      }
      return s;
    }
    case "number": {
      let lo = -Infinity;
      let hi = Infinity;
      for (const ch of def.checks ?? []) {
        const d = ch._zod?.def;
        if (d?.check === "greater_than") lo = d.value + (d.inclusive ? 0 : 1);
        if (d?.check === "less_than") hi = d.value - (d.inclusive ? 0 : 1);
      }
      let n = (variant ? 7 : 3) + next();
      if (/percent|ratio|share|similarity|score|confidence/i.test(key)) n = variant ? 0.93 : 0.4;
      if (/ms$|Ms$|duration|elapsed/i.test(key)) n = variant ? 125_000 : 840;
      if (/bytes|size/i.test(key)) n = variant ? 2_500_000 : 4096;
      return Math.min(Math.max(n, lo), hi);
    }
    case "boolean":
      return variant === 0;
    case "literal":
      return def.values[0];
    case "enum": {
      const vals = Object.values(def.entries);
      return vals[(variant ? vals.length - 1 - nth : nth) % vals.length];
    }
    case "union":
      return madeUp(def.options[variant ? def.options.length - 1 : 0], variant, key, nth, count);
    case "nullable":
      return variant ? null : madeUp(def.innerType, variant, key, nth, count);
    case "optional":
    case "default":
    case "prefault":
    case "readonly":
    case "catch":
    case "nonoptional":
      return madeUp(def.innerType, variant, key, nth, count);
    case "pipe":
      return madeUp(def.in, variant, key, nth, count);
    case "lazy":
      return madeUp(def.getter(), variant, key, nth, count);
    case "record":
      return { [`${key}-${next()}`]: madeUp(def.valueType, variant, key, 0, count), [`${key}-${next()}`]: madeUp(def.valueType, variant, key, 1, count) };
    case "tuple":
      return def.items.map((s, i) => madeUp(s, variant, key, i, count));
    case "date":
      return new Date(Date.UTC(2026, 11, 2));
    default:
      return null;
  }
}
