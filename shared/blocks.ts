/**
 * The shell commands an answer offers, read from its fenced code blocks, so each can get a Run
 * button. Nothing here runs anything; it only finds text. The command is shown in full before it
 * runs, and it runs only on a tap.
 */

const SHELL_LANGS = new Set(["sh", "bash", "shell", "zsh", "console", "terminal", "shellsession", "powershell", "ps1", "cmd", "bat"]);
/** The most commands one card lists: more than this is a script, not a suggestion. */
export const MAX_COMMANDS = 6;
export const MAX_COMMAND_CHARS = 600;

export type Offered = { command: string; lang: string };

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([\w+#-]*)[^\n]*$/;

/**
 * Commands in `text`'s shell fences: in a `console` block only lines after a `$ ` prompt count (the
 * rest is output); elsewhere every line that isn't a comment does, and a trailing backslash or an
 * open heredoc keeps the next lines in the same command.
 */
export function shellCommands(text: string): Offered[] {
  const out: Offered[] = [];
  const seen = new Set<string>();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE.exec(lines[i]!);
    if (!open) continue;
    const lang = (open[3] ?? "").toLowerCase();
    const fence = open[2]!;
    const body: string[] = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const close = FENCE.exec(lines[j]!);
      if (close && close[2]!.startsWith(fence[0]!) && close[2]!.length >= fence.length && !close[3]) break;
      body.push(lines[j]!);
    }
    i = j;
    if (!SHELL_LANGS.has(lang)) continue;
    for (const command of commandsIn(body, lang)) {
      if (seen.has(command)) continue;
      seen.add(command);
      out.push({ command, lang });
      if (out.length >= MAX_COMMANDS) return out;
    }
  }
  return out;
}

// `>` is not a prompt here: npm and others print it in front of their own output lines.
const PROMPT = /^\s*(?:\$|#|PS [^>]*>)\s+(.*\S)\s*$/;

function commandsIn(body: readonly string[], lang: string): string[] {
  const prompts = lang === "console" || lang === "terminal" || lang === "shellsession";
  const commands: string[] = [];
  let current: string[] | null = null;
  let heredoc: string | null = null;
  const flush = () => {
    if (current?.length) {
      const joined = current.join("\n").trim();
      if (joined && joined.length <= MAX_COMMAND_CHARS) commands.push(joined);
    }
    current = null;
  };
  for (const raw of body) {
    const line = raw.replace(/\s+$/, "");
    if (heredoc) {
      current!.push(line);
      if (line.trim() === heredoc) {
        heredoc = null;
        flush();
      }
      continue;
    }
    if (current) {
      current.push(line);
      if (!line.endsWith("\\")) flush();
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed || (trimmed.startsWith("#") && !prompts)) continue;
    let cmd: string | null = trimmed;
    if (prompts) cmd = PROMPT.exec(line)?.[1] ?? null;
    else if (/^\$\s+/.test(trimmed)) cmd = trimmed.replace(/^\$\s+/, "");
    if (!cmd) continue;
    current = [cmd];
    const doc = /<<-?\s*['"]?(\w+)['"]?/.exec(cmd);
    if (doc) {
      heredoc = doc[1]!;
      continue;
    }
    if (!cmd.endsWith("\\")) flush();
  }
  // A continuation or heredoc still open at the end of the block isn't a whole command: it is dropped.
  return commands;
}

/** A command a Run button may start: one line, or a heredoc/continuation the answer wrote whole, with nothing hidden. */
export function runnable(command: string): boolean {
  const c = command.trim();
  if (!c || c.length > MAX_COMMAND_CHARS) return false;
  // NUL and other control characters (apart from the new line and tab of a multi-line command) can hide text.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(c)) return false;
  return true;
}

/** Wraps a command so the terminal says how it ended: the exit code on a line of its own. */
export const EXIT_MARK = "[faro-exit";

export function withExit(command: string, windows: boolean): string {
  const one = command.trim();
  // A shell one-liner with its status echoed; a multi-line command runs as written and the echo follows it.
  return windows ? `${one}\r\necho ${EXIT_MARK} %ERRORLEVEL%]` : `${one}\n__faro=$?; echo "${EXIT_MARK} $__faro]"`;
}

/** The exit code a captured screen reports, or null while the command still runs. */
export function exitCodeOf(screen: string): number | null {
  const all = [...screen.matchAll(/\[faro-exit\s+(-?\d+)\]/g)];
  const last = all[all.length - 1];
  // The echo of the command line itself carries the mark with a variable, never digits: only a real result matches.
  return last ? Number(last[1]) : null;
}

/** What the terminal printed, without our own bookkeeping lines. */
export function outputOf(screen: string, command: string): string {
  const lines = screen.split(/\r?\n/).filter((l) => !l.includes(EXIT_MARK) && !/__faro=\$\?/.test(l));
  // The empty prompt the shell prints once the command is over isn't output.
  while (lines.length && /^\s*(?:PS [^>]*>|[A-Za-z]:\\[^>]*>|[$#%>])?\s*$/.test(lines[lines.length - 1]!)) lines.pop();
  const keep = lines.join("\n");
  const first = command.trim().split("\n")[0]!;
  const at = keep.indexOf(first);
  return (at >= 0 ? keep.slice(at + first.length) : keep).replace(/^\s*\n/, "").trimEnd();
}
