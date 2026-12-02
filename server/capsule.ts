/**
 * Shell commands in answers, and running them. When a turn ends with an answer that has shell code
 * blocks, a card under it lists the commands; a tap on Run starts one in a terminal in the agent's
 * own folder, where Paseo shows it (and the capsule above the composer lists it). Nothing runs
 * without that tap, a command that can't be undone needs a press and hold, and the command is
 * shown in full: it comes from model text, so Faro never runs it on its own.
 */
import { posix, win32 } from "node:path";
import type { PaseoApi } from "./paseo";
import { COMMANDS_KIND, type FaroValues } from "../shared/contracts";
import { classifyCommand } from "../shared/interrupt";
import { exitCodeOf, outputOf, runnable, shellCommands, withExit } from "../shared/blocks";
import { lastLines } from "../shared/capsule";

type Entry = { item: { type: string; text?: string }; turnId?: string | null };

/** This turn's final answer, or null when a newer turn already started. */
async function finalAnswer(paseo: PaseoApi, agentId: string, turnId: string | null): Promise<string | null> {
  const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
  const entries = (page.entries as Entry[]).filter((e) => !turnId || e.turnId === undefined || e.turnId === turnId);
  const last = [...entries].reverse().find((e) => e.item.type === "assistant_message" && !!e.item.text?.trim());
  return last?.item.text?.trim() ?? null;
}

/** The card's data for an answer: each command with how risky it is. Empty when there is nothing to offer. */
export function commandsFor(answer: string, cwd: string | null) {
  return shellCommands(answer)
    .filter((c) => runnable(c.command))
    .map((c) => {
      const r = classifyCommand(c.command, cwd);
      return { command: c.command, risk: r.risk, notes: r.notes.slice(0, 6).map((n) => ({ text: n.text, tone: n.tone, ...(n.vars ? { vars: n.vars } : {}) })) };
    });
}

/** From `agent.turn.after` when the turn completed: a card under the answer if it offers commands. */
export async function offerCommands(
  paseo: PaseoApi,
  agent: { id: string; cwd?: string | null; background?: boolean },
  turnId: string | null,
  values: FaroValues | null,
): Promise<boolean> {
  if (agent.background || !values?.runBlocks) return false;
  const answer = await finalAnswer(paseo, agent.id, turnId);
  if (!answer) return false;
  const commands = commandsFor(answer, agent.cwd ?? null);
  if (!commands.length) return false;
  await paseo.agents.ref(agent.id).timeline.append({ type: "plugin", id: `cmds-${turnId ?? Date.now().toString(36)}`, kind: COMMANDS_KIND, version: 1, data: { commands } });
  return true;
}

const short = (command: string) => {
  const flat = command.replace(/\s+/g, " ").trim();
  return flat.length > 40 ? `${flat.slice(0, 39)}…` : flat;
};

export type RunDeps = { windows: boolean };

export function createRuns(deps: RunDeps = { windows: process.platform === "win32" }) {
  return {
    /** Starts `command` in a terminal in the agent's folder and types it. Returns the terminal. */
    async start(paseo: PaseoApi, input: { agentId: string; command: string; held?: boolean }): Promise<{ terminalId: string; name: string }> {
      const command = input.command.trim();
      if (!runnable(command)) throw new Error("That command can't be run from here.");
      const handle = paseo.agents.ref(input.agentId);
      await handle.refresh();
      const snap = handle.current();
      if (!snap) throw new Error("Agent not found.");
      // The folder is judged by the rules of the system the terminal runs on.
      const isAbsolute = deps.windows ? win32.isAbsolute : posix.isAbsolute;
      if (!snap.workspaceId || !snap.cwd || !isAbsolute(snap.cwd)) throw new Error("This agent has no folder to run in.");
      const risk = classifyCommand(command, snap.cwd).risk;
      if (risk === "destructive" && !input.held) throw new Error("That one can't be undone: press and hold to run it.");
      const name = `Faro · ${short(command)}`;
      const terminal = await paseo.workspaces.ref(snap.workspaceId).terminals.create({ cwd: snap.cwd, name });
      // A terminal wants Enter as a carriage return, on every shell.
      terminal.write(`${withExit(command, deps.windows).replace(/\r?\n/g, "\r")}\r`);
      return { terminalId: terminal.id, name };
    },

    /** The terminal's latest lines and, once the command ended, its exit code. */
    async read(paseo: PaseoApi, input: { terminalId: string; command: string }): Promise<{ lines: string[]; exit: number | null; alive: boolean }> {
      let screen: string;
      try {
        const cap = await paseo.terminals.ref(input.terminalId).capture({ start: -120, stripAnsi: true });
        screen = cap.lines.join("\n");
      } catch {
        return { lines: [], exit: null, alive: false };
      }
      return { lines: lastLines(outputOf(screen, input.command).split("\n"), 14, 200), exit: exitCodeOf(screen), alive: true };
    },
  };
}

export const runs = createRuns();
