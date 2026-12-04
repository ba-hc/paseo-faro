import { useAgent, useComposer, useRpc, useSettings, type PluginClientContext, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { Action, Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View, type ViewStyle } from "react-native";
import { CWD_META, attachContext, faroSettings, projectTools, steerSend } from "../shared/contracts";
import type { SendMode } from "../shared/steer";
import { guarded } from "./boundary";
import { useT } from "./i18n";
import { Collapse, useTooltip } from "./motion";
import { ChatModel, GlyphTile, Row, SHEET, Search, Section, matches, useArmedKey, useHighlight } from "./picker";
import { R, SANS, alpha, type Colors, type Hover } from "./tokens";
import { Chip, useEase } from "./ui";
import { QueueItem } from "./queue";
import { openSide } from "./btw";
import { addComposerFeatures } from "./composer-wire";
import { useFaroPills } from "./pills";
import { useSelf } from "./self";
import { elementPrompt, parseElement } from "./bridge";

type Snippet = { id: string; label: string; description: string; text: string };

/** A blank line between a message and the notes that ride with it. */
const NL = "\n\n";

/** Work patterns from Superpowers, poteto's pstack and long-running agent harnesses. */
const TEMPLATES: ReadonlyArray<Snippet> = [
  {
    id: "brainstorm",
    label: "Brainstorm",
    description: "Key questions, 2–3 approaches, a pick",
    text: "Before coding, ask me up to 3 questions that would change the design, offer 2–3 approaches with their costs and recommend one.",
  },
  {
    id: "prototypes",
    label: "Prototypes",
    description: "Throwaway options, chosen on evidence",
    text: "Before choosing a design, build 2–3 throwaway prototypes in `.faro/proto/`. Run them and show what you observed, then recommend one.",
  },
  {
    id: "plan",
    label: "Written plan",
    description: "Small tasks, each with its check",
    text: "Write `.faro/plan.md`: goal, limits, then small tasks with exact files, signatures, the test and the check command with expected output. No code bodies. Have a fresh subagent say what it would need to run it, fix the small gaps, then wait for my OK.",
  },
  {
    id: "sdd",
    label: "Run the plan",
    description: "One subagent per task, reviewed",
    text: "Run `.faro/plan.md` with subagents, one task each. Review every result against the spec, then for quality, and log it in `.faro/ledger.md`. Finish by reviewing the whole branch against the base.",
  },
  {
    id: "tdd",
    label: "Strict TDD",
    description: "Red, green, refactor",
    text: "Strict TDD: write the test, show it failing for the right reason, write the least code to pass, rerun, refactor on green.",
  },
  {
    id: "debug",
    label: "Debug",
    description: "Reproduce, isolate, root cause",
    text: "Reproduce the bug with a command, gather evidence before changing anything, test one hypothesis at a time, fix the root cause and add a test that fails without the fix. After 3 failed fixes, stop and tell me what's wrong with the approach.",
  },
  {
    id: "hypotheses",
    label: "Competing hypotheses",
    description: "Parallel subagents, one cause each",
    text: "Launch 3 subagents, each with a different hypothesis about the cause, each trying to prove theirs and refute the others by running things. Keep the one that survives and say why the others fell.",
  },
  {
    id: "verify",
    label: "Verify first",
    description: "No done without output",
    text: "Don't say done, fixed or passing without running the command that proves it now and quoting the output. Tag claims (measured), (inferred) or (guess).",
  },
  {
    id: "cold-review",
    label: "Cold review",
    description: "Another vendor, proven bugs only",
    text: "Get a reviewer from another vendor with `faro_delegate` and kind review. Give it only the goal, the done criterion and the diff. Ask for correctness bugs proven by a test or command, no style. Rerun each finding and keep the ones that reproduce.",
  },
  {
    id: "handoff",
    label: "Progress file",
    description: "State for the next session",
    text: "Update `.faro/progress.md` so a fresh session can resume: goal, done with evidence, what's left in order, decisions, check command, traps.",
  },
  {
    id: "lesson",
    label: "Lock in the lesson",
    description: "Turn a mistake into a test or rule",
    text: "Make what just broke impossible to repeat: add it to the strongest layer that would have caught it (type, test, lint, script, hook). Show it fails with the bug and passes without it.",
  },
  {
    id: "feature-map",
    label: "Verify script",
    description: "Self-check without me",
    text: "Add a `verify` script that runs tests, typecheck and lint with clear output, and use it to check your work from now on.",
  },
  {
    id: "summary",
    label: "Wrap up",
    description: "Changes, proof, what's left",
    text: "In 5 lines: what changed, how you verified it, risks left, next step.",
  },
];

/** The redirects people type most, written once. Shown on a running agent. */
const STEERS: ReadonlyArray<Snippet> = [
  { id: "prove", label: "Prove it works", description: "Run it and quote the output", text: "Prove it works: run the command that shows it now and quote the output. If you can't, say so." },
  { id: "premise", label: "Attack the premise", description: "Test the shared assumption", text: "Stop fixing. Write the premise your attempts share in one line and test it with the smallest experiment. If it falls, propose another approach first." },
  { id: "reproduce", label: "Reproduce, don't fix", description: "Undo the fix, show the repro", text: "I asked you to reproduce it, not fix it. Undo the fix, give me the command that reproduces it with its output, and wait." },
  { id: "scope", label: "Only what I asked", description: "Revert the extras", text: "Only what I asked: revert anything the task didn't need and show me the remaining diff." },
  { id: "smaller", label: "Smaller", description: "Least change that works", text: "This is growing. Keep the smallest change that does the job and tell me what you left out." },
  { id: "rethink", label: "Stop and rethink", description: "Five-line status", text: "Stop editing. In five lines: what you're trying, what you tried, what you know and don't, and the cheapest next step. Then wait." },
  { id: "candor", label: "Tell me if I'm wrong", description: "No polite agreement", text: "Don't agree to be polite. If what I ask or assume is wrong, say so with evidence and propose the alternative." },
];

/** poteto's /sharpen: a deeper version of the task, not a bigger one. */
export const SHARPEN_HEAD = "I want a deeper version of this task, not a bigger one.";

export function sharpened(prompt: string): string {
  return [
    `${SHARPEN_HEAD} Before rewriting it:`,
    "1. Say what a top professional in this field would do here that I'm not asking for.",
    "2. Name the rawest material they'd start from.",
    "3. Name their specific methods and tools.",
    "4. Say what, other than you or me, would show the result is right.",
    "",
    "Then rewrite my task to ask for exactly that. It should prototype any choice an experiment can settle and recommend from what it observed, and leave taste calls to me. Show me only the rewritten task and wait.",
    "",
    "## My task",
    prompt,
  ].join("\n");
}

export const structured = (prompt: string) => ["## Goal", prompt, "", "## Context", "- ", "", "## Done when", "- ", "", "## Check", "- "].join("\n");

export type Shape = "structure" | "sharpen";

/**
 * Structure or Sharpen applied to a prompt: the new text, or why not (empty, or already done).
 * Shared by the Tools sheet and Home's wand, so both refine the same way. The reasons are English.
 */
export function shapePrompt(id: Shape, raw: string): { next: string } | { why: string } {
  const prompt = raw.trim();
  if (!prompt) return { why: id === "sharpen" ? "Write the task first, then sharpen it." : "Write the goal first, then structure it." };
  const done = id === "structure" ? prompt.startsWith("## Goal") : prompt.startsWith(SHARPEN_HEAD);
  if (done) return { why: id === "sharpen" ? "Already sharpened." : "Already structured." };
  return { next: id === "structure" ? structured(prompt) : sharpened(prompt) };
}

const ICONS: Record<string, string> = {
  brainstorm: "Lightbulb",
  prototypes: "FlaskConical",
  plan: "ListTodo",
  sdd: "Workflow",
  tdd: "TestTube",
  debug: "Bug",
  hypotheses: "Microscope",
  verify: "BadgeCheck",
  "cold-review": "Eye",
  handoff: "NotebookPen",
  lesson: "GraduationCap",
  "feature-map": "SquareTerminal",
  summary: "Flag",
  prove: "CircleCheck",
  premise: "ShieldQuestion",
  reproduce: "RotateCcw",
  scope: "Crosshair",
  smaller: "Minimize2",
  rethink: "Pause",
  candor: "MessageSquareWarning",
};

/**
 * A small action on a row, an icon or a labelled pill; its press doesn't reach the row. An icon
 * alone gets a tooltip (`tip`, else its label).
 */
function RowAction({ c, icon, label, onPress, tone, text, tip, active }: { c: Colors; icon: string; label: string; onPress: () => void; tone?: string; text?: string; tip?: string; active?: boolean }) {
  const tipProps = useTooltip(c, text ? null : (tip ?? label));
  const ease = useEase("background-color, transform", 120);
  return (
    <Pressable
      {...tipProps}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={active === undefined ? undefined : { expanded: active }} aria-expanded={active}
      hitSlop={6}
      onPress={(e) => {
        e.stopPropagation?.();
        onPress();
      }}
      style={(st) => [{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        height: 24,
        minWidth: 24,
        paddingHorizontal: text ? 8 : 0,
        justifyContent: "center",
        borderRadius: R.chip,
        backgroundColor: text
          ? alpha(tone ?? c.foreground, (st as Hover).hovered ? 0.18 : 0.1)
          : active || (st as Hover).hovered
            ? alpha(c.foreground, 0.08)
            : "transparent",
        transform: [{ scale: (st as Hover).pressed ? 0.94 : 1 }],
      } as ViewStyle, ease]}
    >
      <Icon name={icon} size={13} color={tone ?? c.foregroundMuted} />
      {text ? <Text style={{ color: tone ?? c.foreground, fontSize: 12, fontWeight: "600", fontFamily: SANS }}>{text}</Text> : null}
    </Pressable>
  );
}

/** Inline editor for one of your prompts: its label and its text. */
function SnippetEditor({ c, label, text, onSave, onCancel }: { c: Colors; label: string; text: string; onSave: (label: string, text: string) => void; onCancel: () => void }) {
  const t = useT();
  const [name, setName] = useState(label);
  const [body, setBody] = useState(text);
  const field = { color: c.foreground, fontSize: 13, fontFamily: SANS, outlineWidth: 0, borderWidth: 0, borderRadius: R.control, paddingHorizontal: 10, backgroundColor: alpha(c.foreground, 0.06) };
  const ok = !!name.trim() && !!body.trim();
  return (
    <View style={{ gap: 6, padding: 8, borderRadius: R.control, backgroundColor: alpha(c.accent, 0.06) }}>
      <TextInput value={name} onChangeText={setName} maxLength={60} placeholder={t("Label")} placeholderTextColor={c.foregroundMuted} accessibilityLabel={t("Label")} style={{ ...field, height: 32, fontWeight: "600" }} />
      <TextInput
        value={body}
        onChangeText={setBody}
        multiline
        maxLength={4000}
        placeholder={t("Prompt text")}
        placeholderTextColor={c.foregroundMuted}
        accessibilityLabel={t("Prompt text")}
        style={{ ...field, minHeight: 96, paddingVertical: 8, textAlignVertical: "top" }}
      />
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
        <Chip c={c} flat label={t("Cancel")} onPress={onCancel} />
        <Chip c={c} flat active icon="Check" label={t("Save")} disabled={!ok} onPress={() => onSave(name.trim().slice(0, 60), body.trim().slice(0, 4000))} />
      </View>
    </View>
  );
}

/**
 * One control for everything Faro adds to a prompt: Structure, Sharpen, the templates and, in a
 * running chat, the steers. An icon in the toolbar keeps room for the model picker; Paseo moves
 * plugin controls to its overflow sheet unless all of them fit.
 */
function Tools({ theme }: PluginComposerItemProps) {
  const composer = useComposer();
  // Reads and writes the draft as it is now, not as it was when an async attach/read began.
  const composerRef = useRef(composer);
  composerRef.current = composer;
  const sendingRef = useRef(false);
  const attachingRef = useRef<string | null>(null);
  const toast = useToast();
  const t = useT();
  const c = theme.colors;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const steering = composer.context === "agent";
  const empty = !composer.prompt.trim();
  const settings = useSettings(faroSettings);
  const mine = settings.status === "ready" ? settings.values.snippets : [];
  // The chat this composer belongs to: what the pills above it (a waiting steer, the capsule, the
  // next step) and the rows that act on it (steer, interrupt, the side chat) need.
  const self = useSelf();
  useFaroPills(self);
  const sendWhileRpc = useRpc(steerSend);
  const working = useAgent(self?.agentId ?? "", (a) => a.status === "running") ?? false;
  const holdSeconds = settings.status === "ready" ? settings.values.steerHold : 3;
  const [sending, setSending] = useState<SendMode | null>(null);
  // The prompt before the last Structure or Sharpen, kept while the composer still shows the result.
  const [undo, setUndo] = useState<{ before: string; after: string } | null>(null);
  const canRevert = !!undo && composer.prompt === undo.after;
  // One of your prompts open for editing, the one whose actions are unfolded, and the one whose
  // remove waits for a second tap.
  const [editing, setEditing] = useState<string | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const removing = useArmedKey();
  // The repo this chat works in, stamped on the agent by the daemon (the composer has no cwd).
  const stamped = composer.agent?.metadata?.[CWD_META];
  const cwd = typeof stamped === "string" ? stamped : "";
  const fetchTools = useRpc(projectTools);
  const fetchAttach = useRpc(attachContext);
  // Read when the sheet opens; no query client is assumed in a composer item.
  const [repo, setRepo] = useState<{ data: Awaited<ReturnType<typeof fetchTools>> | null }>({ data: null });
  useEffect(() => {
    // Another repo, or none: the last repo's tools must not linger under "This repo".
    setRepo({ data: null });
    if (!open || !cwd) return;
    let live = true;
    fetchTools({ cwd }).then(
      (data) => live && setRepo({ data }),
      () => live && setRepo({ data: null }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, cwd]);
  const [attaching, setAttaching] = useState<string | null>(null);
  const attach = async (what: "diff" | "failure") => {
    if (attachingRef.current) return;
    attachingRef.current = what;
    setAttaching(what);
    try {
      const result = await fetchAttach({ cwd, what });
      if (!result.text) {
        toast.show(result.message);
        return;
      }
      // The draft may have changed while the daemon read the diff: append to what is there now.
      const latest = composerRef.current;
      const current = latest.prompt.trimEnd();
      latest.setPrompt(current ? `${current}\n\n${result.text}` : result.text);
      close();
      toast.show(result.message);
      void focus();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      attachingRef.current = null;
      setAttaching(null);
    }
  };

  /**
   * Your draft to the agent while it works. A steer waits a few seconds (a pill above the composer
   * offers Send now, Edit and Cancel); an interrupt goes at once. Faro's own attachments (notes)
   * ride in the text, since this goes through the daemon, which carries text only.
   */
  const sendWhile = async (mode: SendMode) => {
    const draft = composer.prompt.trim();
    if (!self || !draft || sendingRef.current) return;
    // A double tap lands twice before React renders the busy state: the ref closes that window.
    sendingRef.current = true;
    const notes = composer.attachments;
    setSending(mode);
    try {
      await sendWhileRpc({ agentId: self.agentId, text: [draft, ...notes.map((a) => a.item.text)].join(NL), mode, hold: mode === "steer" });
      for (const a of notes) composer.removeAttachment({ sourceId: a.sourceId, itemId: a.item.id });
      // Clear only the draft that was sent; text typed while the send was in flight stays.
      const latest = composerRef.current;
      if (latest.prompt.trim() === draft) latest.setPrompt("");
      close();
      if (mode === "interrupt" || holdSeconds === 0) toast.show(t(mode === "interrupt" ? "Sent. It stopped what it was doing." : "Sent. It joins at the next step."));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      sendingRef.current = false;
      setSending(null);
    }
  };
  const side = (mode: "ask" | "check") => {
    if (!self) return;
    close();
    openSide(self, mode);
  };

  const close = () => {
    setOpen(false);
    setQuery("");
    setEditing(null);
    setMenu(null);
    removing.arm(null);
  };
  const focus = () =>
    composer.focus().catch(() => {
      // The sheet may still be closing; the prompt is set either way.
    });
  const shape = (id: Shape) => {
    const out = shapePrompt(id, composer.prompt);
    if ("why" in out) {
      toast.show(t(out.why));
      return;
    }
    setUndo({ before: composer.prompt, after: out.next });
    composer.setPrompt(out.next);
    close();
    toast.show(t(id === "sharpen" ? "Sharpened. Tools → Revert prompt undoes it." : "Structured. Tools → Revert prompt undoes it."));
    void focus();
  };
  const revert = () => {
    if (!undo) return;
    composer.setPrompt(undo.before);
    setUndo(null);
    close();
    void focus();
  };
  const insert = (snippet: { text: string }, steer: boolean) => {
    const current = composer.prompt.trimEnd();
    composer.setPrompt(!current ? snippet.text : steer ? `${snippet.text}\n\n${current}` : `${current}\n\n${snippet.text}`);
    close();
    void focus();
  };
  /** One of your prompts in place of the draft, to adjust before sending; the saved one stays. */
  const load = (snippet: { text: string }) => {
    composer.setPrompt(snippet.text);
    close();
    void focus();
  };
  const saveMine = (next: typeof mine) => {
    if (settings.status !== "ready") return;
    void settings.save({ ...settings.values, snippets: next }, settings.revision).catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)));
  };
  const keep = (steer: boolean) => {
    const text = composer.prompt.trim();
    if (!text) return;
    if (mine.length >= 40) {
      toast.error(t("You have 40 saved prompts. Remove one first."));
      return;
    }
    const first = text.split("\n").find((l) => l.trim())!.replace(/^#+\s*/, "").trim();
    const label = first.length > 48 ? `${first.slice(0, 47)}…` : first;
    saveMine([...mine, { id: `u${Date.now().toString(36)}`, label, text: text.slice(0, 4000), steer }]);
    toast.show(t(steer ? 'Saved "{label}" to your steers.' : 'Saved "{label}" to your templates.', { label }));
    close();
  };

  /** The DOM bridge: the bookmarklet's clipboard line, as a brief about that element. */
  const pasteElement = async () => {
    try {
      const clip = (globalThis as { navigator?: { clipboard?: { readText?: () => Promise<string> } } }).navigator?.clipboard;
      const text = clip?.readText ? await clip.readText() : "";
      const el = parseElement(text);
      if (!el) {
        toast.show(t("No picked element on the clipboard. Use the Faro bookmarklet on your page first (Settings → Faro → DOM bridge)."));
        return;
      }
      // The clipboard read is async too: append to the draft as it is now, not the one at the tap.
      const latest = composerRef.current;
      const current = latest.prompt.trimEnd();
      latest.setPrompt(current ? `${current}\n\n${elementPrompt(el)}` : elementPrompt(el));
      close();
      void focus();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };
  // Labels match in English and in the interface language.
  const found = (...parts: string[]) => matches(q, ...parts, ...parts.map((p) => t(p)));
  const tools = [
    { id: "structure" as const, label: "Structure", description: "Goal, context, done when, check", icon: "ListChecks" },
    { id: "sharpen" as const, label: "Sharpen", description: "A deeper version of the task", icon: "Sparkles" },
    { id: "element" as const, label: "Paste element", description: "From the DOM bridge bookmarklet", icon: "MousePointerClick" },
  ].filter((x) => found(x.label, x.description));
  const steers = steering ? STEERS.filter((x) => found(x.label, x.description)) : [];
  // Only while the agent works: send this draft into the turn. Paseo's own Send does what you set
  // in its settings (steer by default); these two say what they do and always do it.
  const whileRows =
    steering && self && working
      ? [
          { id: "steer" as const, label: "Steer now", icon: "CornerDownRight", description: holdSeconds > 0 ? "Joins at the next step. A few seconds to cancel" : "Joins at the next step" },
          { id: "interrupt" as const, label: "Interrupt and send", icon: "Zap", description: "Stops this turn, then starts on your message" },
        ].filter((x) => found(x.label, x.description))
      : [];
  const sideRows =
    steering && self
      ? [
          { id: "ask" as const, label: "Ask on the side", icon: "MessageCircleDashed", description: "A cheap helper reads this thread; the agent keeps working" },
          { id: "check" as const, label: "Is this right?", icon: "SearchCheck", description: "Another vendor checks a claim from the last answer" },
        ].filter((x) => found(x.label, x.description))
      : [];
  const templates = TEMPLATES.filter((x) => found(x.label, x.description));
  const own = mine.filter((x) => (steering || !x.steer) && matches(q, x.label, x.text));
  const repoSnippets = (cwd ? (repo.data?.snippets ?? []) : []).filter((x) => (steering || !x.steer) && matches(q, x.label, x.text));
  const attachRows = cwd
    ? [
        { id: "diff" as const, label: "Attach git diff", description: repo.data ? t("{count} changed files", { count: repo.data.changed }) : t("The working tree's changes"), icon: "GitCompare", off: repo.data?.changed === 0 },
        { id: "failure" as const, label: "Attach last check failure", description: repo.data?.lastFailure ? t("The lines that matter") : t("No failed check yet"), icon: "CircleX", off: !repo.data?.lastFailure },
      ].filter((x) => found(x.label) || matches(q, x.description))
    : [];
  const saveOptions = !empty && !q ? [{ steer: false }, ...(steering ? [{ steer: true }] : [])] : [];

  // The keyboard's rows in the order the sheet shows them. Typing lands on the first one that can act.
  const nav: Array<{ key: string; run: () => void; ready: boolean }> = [];
  whileRows.forEach((x) => nav.push({ key: `while:${x.id}`, run: () => void sendWhile(x.id === "steer" ? "steer" : "interrupt"), ready: !empty && !sending }));
  const shapeNav = () => {
    if (canRevert) nav.push({ key: "revert", run: revert, ready: false });
    for (const x of tools) nav.push({ key: `tool:${x.id}`, run: () => (x.id === "element" ? void pasteElement() : shape(x.id)), ready: x.id === "element" || !empty });
  };
  const steerNav = () => steers.forEach((x) => nav.push({ key: `steer:${x.id}`, run: () => insert(x, true), ready: true }));
  if (steering && empty) {
    steerNav();
    shapeNav();
  } else {
    shapeNav();
    steerNav();
  }
  sideRows.forEach((x) => nav.push({ key: `side:${x.id}`, run: () => side(x.id), ready: true }));
  attachRows.forEach((x) => nav.push({ key: `attach:${x.id}`, run: () => void attach(x.id), ready: !x.off }));
  repoSnippets.forEach((x, i) => nav.push({ key: `repo:${i}`, run: () => insert(x, x.steer), ready: true }));
  own.forEach((x) => editing !== x.id && nav.push({ key: `own:${x.id}`, run: () => insert(x, x.steer), ready: true }));
  templates.forEach((x) => nav.push({ key: `tpl:${x.id}`, run: () => insert(x, false), ready: true }));
  saveOptions.forEach((x) => nav.push({ key: `keep:${x.steer}`, run: () => keep(x.steer), ready: false }));
  const firstReady = nav.findIndex((x) => x.ready);
  const { hi, move } = useHighlight(nav.length, q, Math.max(0, firstReady));
  const lit = hi === null ? null : (nav[hi]?.key ?? null);

  const repoSection =
    attachRows.length + repoSnippets.length > 0 ? (
      <Section key="repo" c={c} title="This repo">
        {attachRows.map((x) => (
          <Row
            key={x.id}
            c={c}
            check={false}
            dim={x.off || attaching === x.id}
            tile={<GlyphTile c={c} icon={x.icon} />}
            title={t(x.label)}
            detail={attaching === x.id ? t("Reading…") : x.description}
            selected={false}
            highlighted={lit === `attach:${x.id}`}
            label={t(x.label)}
            onPress={() => void attach(x.id)}
          />
        ))}
        {repoSnippets.map((x, i) => (
          <Row
            key={`repo-${i}`}
            c={c}
            check={false}
            tile={<GlyphTile c={c} icon={x.steer ? "CornerUpLeft" : "FileCode"} />}
            title={x.label}
            detail={x.steer ? t("Repo steer") : t("From .faro/config.json")}
            selected={false}
            highlighted={lit === `repo:${i}`}
            label={t(x.steer ? "Repo steer: {label}" : "Repo template: {label}", { label: x.label })}
            onPress={() => insert(x, x.steer)}
          />
        ))}
      </Section>
    ) : null;
  const ownRows = own.map((x) =>
    editing === x.id ? (
      <SnippetEditor
        key={x.id}
        c={c}
        label={x.label}
        text={x.text}
        onCancel={() => setEditing(null)}
        onSave={(label, text) => {
          saveMine(mine.map((m) => (m.id === x.id ? { ...m, label, text } : m)));
          setEditing(null);
          toast.show(t('Saved "{label}".', { label }));
        }}
      />
    ) : (
      <View key={x.id}>
        <Row
          c={c}
          check={false}
          tile={<GlyphTile c={c} icon={x.steer ? "CornerUpLeft" : "Bookmark"} />}
          title={x.label}
          detail={removing.armed === x.id ? t("Tap remove again to delete it") : x.steer ? t("Your steer") : t("Your template")}
          selected={false}
          highlighted={lit === `own:${x.id}`}
          label={t(x.steer ? "Steer: {label}" : "Template: {label}", { label: x.label })}
          onPress={() => insert(x, x.steer)}
          trailing={
            <RowAction
              c={c}
              icon="Ellipsis"
              label={t("More actions for {label}", { label: x.label })}
              tip={t("Replace draft, edit or remove")}
              active={menu === x.id}
              onPress={() => {
                removing.arm(null);
                setMenu((m) => (m === x.id ? null : x.id));
              }}
            />
          }
        />
        {/* The rarer actions, folded under the row with their names spelled out. */}
        <Collapse open={menu === x.id}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingLeft: 47, paddingRight: 8, paddingBottom: 8 }}>
            {!empty ? (
              <RowAction c={c} icon="Replace" text={t("Replace draft")} label={t("Load {label} into the composer, replacing the draft", { label: x.label })} onPress={() => load(x)} />
            ) : null}
            <RowAction
              c={c}
              icon="Pencil"
              text={t("Edit")}
              label={t("Edit {label}", { label: x.label })}
              onPress={() => {
                removing.arm(null);
                setMenu(null);
                setEditing(x.id);
              }}
            />
            {removing.armed === x.id ? (
              <RowAction
                c={c}
                icon="Trash2"
                text={t("Remove")}
                tone={c.statusDanger}
                label={t("Confirm: remove {label}", { label: x.label })}
                onPress={() => {
                  removing.arm(null);
                  setMenu(null);
                  saveMine(mine.filter((m) => m.id !== x.id));
                  toast.show(t('Removed "{label}".', { label: x.label }));
                }}
              />
            ) : (
              <RowAction c={c} icon="X" text={t("Remove")} label={t("Remove {label}", { label: x.label })} onPress={() => removing.arm(x.id)} />
            )}
          </View>
        </Collapse>
      </View>
    ),
  );
  const saveRows = saveOptions.map(({ steer }) => (
    <Row
      key={`save-${steer}`}
      c={c}
      check={false}
      tile={<GlyphTile c={c} icon="BookmarkPlus" />}
      title={t(steer ? "Save prompt as steer" : "Save prompt as template")}
      detail={t(steer ? "Put before a draft, in running chats" : "Added after a draft")}
      selected={false}
      highlighted={lit === `keep:${steer}`}
      label={t(steer ? "Save prompt as steer" : "Save prompt as template")}
      onPress={() => keep(steer)}
    />
  ));
  const shapeSection =
    tools.length > 0 || canRevert ? (
      <Section key="shape" c={c} title="Shape the prompt">
        {canRevert ? (
          <Row
            c={c}
            check={false}
            tile={<GlyphTile c={c} icon="Undo2" />}
            title={t("Revert prompt")}
            detail={t("Back to what you wrote")}
            selected={false}
            highlighted={lit === "revert"}
            label={t("Revert prompt")}
            onPress={revert}
          />
        ) : null}
        {tools.map((x) => (
          <Row
            key={x.id}
            c={c}
            check={false}
            dim={empty && x.id !== "element"}
            tile={<GlyphTile c={c} icon={x.icon} />}
            title={t(x.label)}
            detail={empty && x.id !== "element" ? t("Write the task first") : t(x.description)}
            selected={false}
            highlighted={lit === `tool:${x.id}`}
            label={t(x.label)}
            onPress={() => (x.id === "element" ? void pasteElement() : shape(x.id))}
          />
        ))}
      </Section>
    ) : null;
  const steerSection = steers.length > 0 ? <Section key="steer" c={c} title="Steer">{rows(steers, true)}</Section> : null;
  // Paseo doesn't tell a composer item whether its agent is mid-turn. An empty box in a chat is
  // most often a redirect, so steers lead; once there's a draft, shaping it comes first.
  const ordered = steering && empty ? [steerSection, shapeSection] : [shapeSection, steerSection];
  const whileSection =
    whileRows.length > 0 ? (
      <Section key="while" c={c} title="While it works">
        {whileRows.map((x) => (
          <Row
            key={x.id}
            c={c}
            check={false}
            dim={empty || !!sending}
            tile={<GlyphTile c={c} icon={x.icon} />}
            title={t(x.label)}
            detail={empty ? t("Write the message first") : sending === (x.id === "steer" ? "steer" : "interrupt") ? t("Sending…") : t(x.description)}
            selected={false}
            highlighted={lit === `while:${x.id}`}
            label={t(x.label)}
            onPress={() => void sendWhile(x.id === "steer" ? "steer" : "interrupt")}
          />
        ))}
      </Section>
    ) : null;
  const sideSection =
    sideRows.length > 0 ? (
      <Section key="side" c={c} title="Side chat">
        {sideRows.map((x) => (
          <Row key={x.id} c={c} check={false} tile={<GlyphTile c={c} icon={x.icon} />} title={t(x.label)} detail={t(x.description)} selected={false} highlighted={lit === `side:${x.id}`} label={t(x.label)} onPress={() => side(x.id)} />
        ))}
      </Section>
    ) : null;
  function rows(list: ReadonlyArray<Snippet>, steer: boolean) {
    return list.map((x) => (
      <Row
        key={x.id}
        c={c}
        check={false}
        tile={<GlyphTile c={c} icon={ICONS[x.id] ?? "Wand2"} />}
        title={t(x.label)}
        detail={t(x.description)}
        selected={false}
        highlighted={lit === `${steer ? "steer" : "tpl"}:${x.id}`}
        label={t(steer ? "Steer: {label}" : "Template: {label}", { label: t(x.label) })}
        onPress={() => insert(x, steer)}
      />
    ));
  }

  return (
    <>
      <Action title={t("Tools")} icon="Wand2" onPress={() => setOpen(true)} />
      <Modal title={t("Tools")} open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <Modal.Content contentContainerStyle={SHEET}>
          <Search
            c={c}
            value={query}
            onChange={setQuery}
            placeholder="Search tools"
            onMove={move}
            onSubmit={() => {
              if (hi !== null) nav[hi]?.run();
            }}
          />
          <View style={{ paddingBottom: 2 }}>
            {whileSection}
            {ordered}
            {sideSection}
            {repoSection}
            {own.length > 0 ? <Section c={c} title="Yours">{ownRows}</Section> : null}
            {templates.length > 0 ? <Section c={c} title="Templates">{rows(templates, false)}</Section> : null}
            {saveRows.length > 0 ? <Section c={c} title="Keep">{saveRows}</Section> : null}
            {tools.length + steers.length + templates.length + own.length + attachRows.length + repoSnippets.length + whileRows.length + sideRows.length === 0 && !canRevert ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5, paddingHorizontal: 10, paddingVertical: 10, fontFamily: SANS }}>{t("No match.")}</Text>
            ) : null}
          </View>
        </Modal.Content>
      </Modal>
    </>
  );
}

export function addComposerItems(client: PluginClientContext): Array<() => void> {
  return [
    ...addComposerFeatures(client),
    client.addComposerItem({ id: "model", Component: guarded("model picker", ChatModel) }),
    client.addComposerItem({ id: "tools", Component: guarded("Tools button", Tools) }),
    client.addComposerItem({ id: "queue", Component: guarded("Queue button", QueueItem) }),
  ];
}
