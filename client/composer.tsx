import { useComposer, useRpc, useSettings, type PluginClientContext, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { Action, Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { CWD_META, attachContext, faroSettings, projectTools } from "../shared/contracts";
import { guarded } from "./boundary";
import { ChatModel, GlyphTile, Row, SHEET, Search, Section, matches } from "./picker";
import { QueueItem } from "./queue";
import { elementPrompt, parseElement } from "./bridge";

type Snippet = { id: string; label: string; description: string; text: string };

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
const SHARPEN_HEAD = "I want a deeper version of this task, not a bigger one.";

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

const structured = (prompt: string) => ["## Goal", prompt, "", "## Context", "- ", "", "## Done when", "- ", "", "## Check", "- "].join("\n");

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
 * One control for everything Faro adds to a prompt: Structure, Sharpen, the templates and, in a
 * running chat, the steers. An icon in the toolbar keeps room for the model picker; Paseo moves
 * plugin controls to its overflow sheet unless all of them fit.
 */
function Tools({ theme }: PluginComposerItemProps) {
  const composer = useComposer();
  const toast = useToast();
  const c = theme.colors;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const steering = composer.context === "agent";
  const empty = !composer.prompt.trim();
  const settings = useSettings(faroSettings);
  const mine = settings.status === "ready" ? settings.values.snippets : [];
  // The prompt before the last Structure or Sharpen, kept while the composer still shows the result.
  const [undo, setUndo] = useState<{ before: string; after: string } | null>(null);
  const canRevert = !!undo && composer.prompt === undo.after;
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
    if (attaching) return;
    setAttaching(what);
    try {
      const result = await fetchAttach({ cwd, what });
      if (!result.text) {
        toast.show(result.message);
        return;
      }
      const current = composer.prompt.trimEnd();
      composer.setPrompt(current ? `${current}\n\n${result.text}` : result.text);
      close();
      toast.show(result.message);
      void focus();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setAttaching(null);
    }
  };

  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const focus = () =>
    composer.focus().catch(() => {
      // The sheet may still be closing; the prompt is set either way.
    });
  const shape = (id: "structure" | "sharpen") => {
    const prompt = composer.prompt.trim();
    if (!prompt) {
      toast.show(id === "sharpen" ? "Write the task first, then sharpen it." : "Write the goal first, then structure it.");
      return;
    }
    const done = id === "structure" ? prompt.startsWith("## Goal") : prompt.startsWith(SHARPEN_HEAD);
    if (done) {
      toast.show(id === "sharpen" ? "Already sharpened." : "Already structured.");
      return;
    }
    const next = id === "structure" ? structured(prompt) : sharpened(prompt);
    setUndo({ before: composer.prompt, after: next });
    composer.setPrompt(next);
    close();
    toast.show(`${id === "sharpen" ? "Sharpened" : "Structured"}. Tools → Revert prompt undoes it.`);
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
  const saveMine = (next: typeof mine) => {
    if (settings.status !== "ready") return;
    void settings.save({ ...settings.values, snippets: next }, settings.revision).catch((e: unknown) => toast.error(e instanceof Error ? e.message : String(e)));
  };
  const keep = (steer: boolean) => {
    const text = composer.prompt.trim();
    if (!text) return;
    if (mine.length >= 40) {
      toast.error("You have 40 saved prompts. Remove one first.");
      return;
    }
    const first = text.split("\n").find((l) => l.trim())!.replace(/^#+\s*/, "").trim();
    const label = first.length > 48 ? `${first.slice(0, 47)}…` : first;
    saveMine([...mine, { id: `u${Date.now().toString(36)}`, label, text: text.slice(0, 4000), steer }]);
    toast.show(`Saved "${label}" to your ${steer ? "steers" : "templates"}.`);
    close();
  };

  /** The DOM bridge: the bookmarklet's clipboard line, as a brief about that element. */
  const pasteElement = async () => {
    try {
      const clip = (globalThis as { navigator?: { clipboard?: { readText?: () => Promise<string> } } }).navigator?.clipboard;
      const text = clip?.readText ? await clip.readText() : "";
      const el = parseElement(text);
      if (!el) {
        toast.show("No picked element on the clipboard. Use the Faro bookmarklet on your page first (Settings → Faro → DOM bridge).");
        return;
      }
      const current = composer.prompt.trimEnd();
      composer.setPrompt(current ? `${current}\n\n${elementPrompt(el)}` : elementPrompt(el));
      close();
      void focus();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    }
  };
  const tools = [
    { id: "structure" as const, label: "Structure", description: "Goal, context, done when, check", icon: "ListChecks" },
    { id: "sharpen" as const, label: "Sharpen", description: "A deeper version of the task", icon: "Sparkles" },
    { id: "element" as const, label: "Paste element", description: "From the DOM bridge bookmarklet", icon: "MousePointerClick" },
  ].filter((t) => matches(q, t.label, t.description));
  const steers = steering ? STEERS.filter((t) => matches(q, t.label, t.description)) : [];
  const templates = TEMPLATES.filter((t) => matches(q, t.label, t.description));
  const own = mine.filter((t) => (steering || !t.steer) && matches(q, t.label, t.text));
  const repoSnippets = (cwd ? (repo.data?.snippets ?? []) : []).filter((t) => (steering || !t.steer) && matches(q, t.label, t.text));
  const attachRows = cwd
    ? [
        { id: "diff" as const, label: "Attach git diff", description: repo.data ? `${repo.data.changed} changed files` : "The working tree's changes", icon: "GitCompare", off: repo.data?.changed === 0 },
        { id: "failure" as const, label: "Attach last check failure", description: repo.data?.lastFailure ? "The lines that matter" : "No failed check yet", icon: "CircleX", off: !repo.data?.lastFailure },
      ].filter((t) => matches(q, t.label, t.description))
    : [];
  const repoSection =
    attachRows.length + repoSnippets.length > 0 ? (
      <Section key="repo" c={c} title="This repo">
        {attachRows.map((t) => (
          <Row
            key={t.id}
            c={c}
            check={false}
            dim={t.off || attaching === t.id}
            tile={<GlyphTile c={c} icon={t.icon} />}
            title={t.label}
            detail={attaching === t.id ? "Reading…" : t.description}
            selected={false}
            label={t.label}
            onPress={() => void attach(t.id)}
          />
        ))}
        {repoSnippets.map((t, i) => (
          <Row
            key={`repo-${i}`}
            c={c}
            check={false}
            tile={<GlyphTile c={c} icon={t.steer ? "CornerUpLeft" : "FileCode"} />}
            title={t.label}
            detail={t.steer ? "Repo steer" : "From .faro/config.json"}
            selected={false}
            label={`Repo ${t.steer ? "steer" : "template"}: ${t.label}`}
            onPress={() => insert(t, t.steer)}
          />
        ))}
      </Section>
    ) : null;
  const ownRows = own.map((t) => (
    <Row
      key={t.id}
      c={c}
      check={false}
      tile={<GlyphTile c={c} icon={t.steer ? "CornerUpLeft" : "Bookmark"} />}
      title={t.label}
      detail={t.steer ? "Your steer" : "Your template"}
      selected={false}
      label={`${t.steer ? "Steer" : "Template"}: ${t.label}`}
      onPress={() => insert(t, t.steer)}
      trailing={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Remove ${t.label}`}
          hitSlop={8}
          onPress={(e) => {
            e.stopPropagation?.();
            saveMine(mine.filter((x) => x.id !== t.id));
          }}
        >
          <Icon name="X" size={13} color={c.foregroundMuted} />
        </Pressable>
      }
    />
  ));
  const saveRows =
    !empty && !q
      ? [
          <Row
            key="save-template"
            c={c}
            check={false}
            tile={<GlyphTile c={c} icon="BookmarkPlus" />}
            title="Save prompt as template"
            detail="Added after a draft"
            selected={false}
            label="Save prompt as template"
            onPress={() => keep(false)}
          />,
          ...(steering
            ? [
                <Row
                  key="save-steer"
                  c={c}
                  check={false}
                  tile={<GlyphTile c={c} icon="BookmarkPlus" />}
                  title="Save prompt as steer"
                  detail="Put before a draft, in running chats"
                  selected={false}
                  label="Save prompt as steer"
                  onPress={() => keep(true)}
                />,
              ]
            : []),
        ]
      : [];
  const shapeSection =
    tools.length > 0 || canRevert ? (
      <Section key="shape" c={c} title="Shape the prompt">
        {canRevert ? (
          <Row
            c={c}
            check={false}
            tile={<GlyphTile c={c} icon="Undo2" />}
            title="Revert prompt"
            detail="Back to what you wrote"
            selected={false}
            label="Revert prompt"
            onPress={revert}
          />
        ) : null}
        {tools.map((t) => (
          <Row
            key={t.id}
            c={c}
            check={false}
            dim={empty && t.id !== "element"}
            tile={<GlyphTile c={c} icon={t.icon} />}
            title={t.label}
            detail={empty && t.id !== "element" ? "Write the task first" : t.description}
            selected={false}
            label={t.label}
            onPress={() => (t.id === "element" ? void pasteElement() : shape(t.id))}
          />
        ))}
      </Section>
    ) : null;
  const steerSection = steers.length > 0 ? <Section key="steer" c={c} title="Steer">{rows(steers, true)}</Section> : null;
  // Paseo doesn't tell a composer item whether its agent is mid-turn. An empty box in a chat is
  // most often a redirect, so steers lead; once there's a draft, shaping it comes first.
  const ordered = steering && empty ? [steerSection, shapeSection] : [shapeSection, steerSection];
  function rows(list: ReadonlyArray<Snippet>, steer: boolean) {
    return list.map((t) => (
      <Row
        key={t.id}
        c={c}
        check={false}
        tile={<GlyphTile c={c} icon={ICONS[t.id] ?? "Wand2"} />}
        title={t.label}
        detail={t.description}
        selected={false}
        label={`${steer ? "Steer" : "Template"}: ${t.label}`}
        onPress={() => insert(t, steer)}
      />
    ));
  }

  return (
    <>
      <Action title="Tools" icon="Wand2" onPress={() => setOpen(true)} />
      <Modal title="Tools" open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <Modal.Content contentContainerStyle={SHEET}>
          <Search
            c={c}
            value={query}
            onChange={setQuery}
            placeholder="Search tools"
            onSubmit={() => {
              const tool = tools[0];
              if (tool?.id === "element") void pasteElement();
              else if (tool && !empty) shape(tool.id);
              else if (steers[0]) insert(steers[0], true);
              // Then "This repo", in the order its rows show.
              else if (attachRows.find((t) => !t.off)) void attach(attachRows.find((t) => !t.off)!.id);
              else if (repoSnippets[0]) insert(repoSnippets[0], repoSnippets[0].steer);
              else if (own[0]) insert(own[0], own[0].steer);
              else if (templates[0]) insert(templates[0], false);
            }}
          />
          <View style={{ paddingBottom: 2 }}>
            {ordered}
            {repoSection}
            {own.length > 0 ? <Section c={c} title="Yours">{ownRows}</Section> : null}
            {templates.length > 0 ? <Section c={c} title="Templates">{rows(templates, false)}</Section> : null}
            {saveRows.length > 0 ? <Section c={c} title="Keep">{saveRows}</Section> : null}
            {tools.length + steers.length + templates.length + own.length + attachRows.length + repoSnippets.length === 0 && !canRevert ? (
              <Text style={{ color: c.foregroundMuted, fontSize: 12.5, paddingHorizontal: 10, paddingVertical: 10 }}>No match.</Text>
            ) : null}
          </View>
        </Modal.Content>
      </Modal>
    </>
  );
}

export function addComposerItems(client: PluginClientContext): Array<() => void> {
  return [
    client.addComposerItem({ id: "model", Component: guarded("model picker", ChatModel) }),
    client.addComposerItem({ id: "tools", Component: guarded("Tools button", Tools) }),
    client.addComposerItem({ id: "queue", Component: guarded("Queue button", QueueItem) }),
  ];
}
