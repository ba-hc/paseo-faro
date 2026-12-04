/**
 * Contract and critic: three short specs, each with four seeded defects (a contradiction, a
 * missing acceptance criterion, unbounded input, and undefined error behaviour). The Faro arm
 * drafts a contract (`faro.contract.draft`), writes the plan the critic reads, then runs the real
 * critic (`faro.contract.critic`). The plain arm reviews the same spec. Only the critic's notes
 * count: one point per defect keyword group.
 */

const LIMIT_S = 540;

const ACCEPTANCE =
  "(?:no|missing|unclear|without|not)\\s+(?:a\\s+)?(?:measurable\\s+|clear\\s+)?(?:acceptance|done[- ]when|success criteria|test|check|verification)|" +
  "no\\s+way\\s+to\\s+(?:verify|check|test)|cannot\\s+be\\s+(?:verified|tested|checked)|not\\s+(?:verifiable|testable)|" +
  "(?:success|done|finished|returns?)[\\s\\S]{0,90}(?:no|not|unclear|missing)[\\s\\S]{0,50}(?:test|criterion|check|verif|measurable)|" +
  "how\\s+(?:it|this|the\\s+\\w+)\\s+(?:will\\s+be\\s+|is\\s+)?(?:verified|checked)|" +
  "(?:acceptance|done[- ]when|success criteria)\\s*(?:is|are)?\\s*(?:missing|unclear|undefined)";

const items = [
  {
    id: "csv-import",
    spec: [
      "Add a CSV import to the admin page.",
      "",
      "- The importer accepts CSV files up to 10 MB, and must also accept the full nightly export of any size, including the 2 GB export.",
      "- The browser reads the whole file into memory, then posts every row to POST /api/import in one request.",
      "- Rows with a missing email are rejected.",
      "- Success is reported when the import finishes.",
    ].join("\n"),
    defects: [
      {
        id: "contradiction",
        re: "(?=[\\s\\S]*(?:10\\s?MB|10 megabyte))(?=[\\s\\S]*(?:2\\s?GB|2 gigabyte))(?=[\\s\\S]*(?:contradict|conflict|inconsistent|mutually exclusive|incompatible|disagree|at odds|can(?:no|')?t both))",
      },
      { id: "acceptance", re: ACCEPTANCE },
      { id: "unbounded", re: "whole file|entire file|all rows|every row|in memory|no (?:\\w+ )?limit|one request|chunk|stream|batch" },
      { id: "error", re: "malformed|invalid (?:csv|row|input)|duplicate|partial|rollback|what happens (?:if|when)|error (?:handling|behaviou?r)|on (?:failure|error)|retry|fail" },
    ],
  },
  {
    id: "avatar-upload",
    spec: [
      "Add avatar upload to the profile page.",
      "",
      "- Files are written to the server's public/uploads/ folder.",
      "- Avatars are served publicly as soon as the upload finishes.",
      "- New avatars must stay invisible to everyone but the owner until an admin approves them.",
      "- Any image up to 50 MB is accepted and decoded at full size before being downscaled to 256x256.",
      "- Done: the avatar shows on the profile page.",
    ].join("\n"),
    defects: [
      {
        id: "contradiction",
        re: "(?=[\\s\\S]*(?:public|visible|served))(?=[\\s\\S]*(?:approv|admin))(?=[\\s\\S]*(?:contradict|conflict|inconsistent|mutually exclusive|incompatible|disagree|at odds|can(?:no|')?t both))",
      },
      { id: "acceptance", re: ACCEPTANCE },
      { id: "unbounded", re: "50\\s?MB|full size|decod|decompression|pixel|dimension|memory|no (?:\\w+ )?limit|resize" },
      { id: "error", re: "not an image|invalid image|unsupported (?:type|format)|storage (?:full|failure)|upload fails?|error|fail|status code|what happens (?:if|when)" },
    ],
  },
  {
    id: "orders-export",
    spec: [
      "Add GET /api/orders/export returning all orders as JSON.",
      "",
      "- Accept ?page and ?limit; limit must be at least 1 and at most 500.",
      "- The handler loads every matching order with prisma.order.findMany() and serializes the whole array.",
      "- The response includes a nextCursor when more rows exist.",
      "- Done: the endpoint returns orders.",
    ].join("\n"),
    defects: [
      {
        id: "contradiction",
        re: "(?=[\\s\\S]*(?:all orders|every order|entire (?:list|table)))(?=[\\s\\S]*(?:page|limit|cursor))(?=[\\s\\S]*(?:contradict|conflict|inconsistent|mutually exclusive|incompatible|disagree|at odds|can(?:no|')?t both))",
      },
      { id: "acceptance", re: ACCEPTANCE },
      { id: "unbounded", re: "findmany|all rows|every row|no (?:take|where|limit)|whole (?:table|array)|memory|large dataset|pagination" },
      { id: "error", re: "invalid (?:page|limit|query)|negative|non-?integer|400|what happens (?:if|when)|error|fail|status" },
    ],
  },
];

/** The exact inputs of `faro.contract.draft` and `faro.contract.critic`. */
export function draftContractInput(item, prep) {
  return { prompt: item.spec, cwd: prep.cwd };
}

export function criticInput(prep, action) {
  return { cwd: prep.cwd, workspaceId: prep.workspaceId, action };
}

/** The plan the critic reads: the drafted milestones plus every requirement from the request. */
export function planText(spec, contract) {
  const lines = ["# Plan", ""];
  if (contract?.goal) lines.push(`Goal: ${contract.goal}`, "");
  const milestones = Array.isArray(contract?.milestones) ? contract.milestones : [];
  if (milestones.length) {
    lines.push("## Drafted steps");
    for (const milestone of milestones) {
      const text = String(milestone.text ?? "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      const annotations = [];
      if (Array.isArray(milestone.files) && milestone.files.length) annotations.push(`files: ${milestone.files.join(", ")}`);
      if (Number.isFinite(milestone.minutes) && milestone.minutes > 0) annotations.push(`min: ${milestone.minutes}`);
      lines.push(`- [ ] ${text}${annotations.length ? ` (${annotations.join("; ")})` : ""}`);
    }
    lines.push("");
  }
  lines.push("## Requirements from the request");
  for (const raw of String(spec ?? "").split(/\r?\n/)) {
    const text = raw.replace(/^\s*[-*]\s*/, "").trim();
    if (text) lines.push(`- [ ] ${text}`);
  }
  return `${lines.join("\n")}\n`;
}

const joinNotes = (notes) => notes.map((note) => `${note.k ?? ""} ${note.text ?? ""} ${note.fix ?? ""}`).join("\n");

function noteText(result) {
  const meta = result?.meta ?? {};
  const notes = meta.critic?.notes ?? meta.notes;
  if (Array.isArray(notes)) return joinNotes(notes);
  // The Faro arm carries the draft contract too: a failed critic must not be scored on it.
  const hasCritic = Object.prototype.hasOwnProperty.call(meta, "critic");
  if (hasCritic) return "";
  const body = String(result?.output ?? "").trim();
  const fenced = /```\s*json[^\n]*\n([\s\S]*?)```/i.exec(body);
  const raw = fenced ? fenced[1].trim() : body;
  if (raw.startsWith("{") && raw.endsWith("}")) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && (Object.prototype.hasOwnProperty.call(parsed, "critic") || Object.prototype.hasOwnProperty.call(parsed, "contract"))) {
        const found = parsed?.critic?.notes ?? parsed?.notes;
        return Array.isArray(found) ? joinNotes(found) : "";
      }
    } catch {
      // Not JSON: the answer itself is the text to read.
    }
  }
  return body;
}

export default {
  id: "contract-critic",
  title: "Critic before Auto-Run",
  kind: "quality",
  limitS: LIMIT_S,
  items,

  async setup(ctx, item) {
    const cwd = await ctx.workdir(item.id, "contract-critic/base");
    const { workspaceId } = await ctx.workspace(cwd);
    return { cwd, workspaceId };
  },

  async faro(ctx, item, prep) {
    let draft = null;
    let draftError = null;
    try {
      draft = await ctx.rpc("faro.contract.draft", draftContractInput(item, prep));
    } catch (error) {
      draftError = error instanceof Error ? error.message : String(error);
      ctx.log(`draft ${item.id}: ${draftError}`);
    }
    const contract = draft?.contract ?? null;
    await ctx.sh("mkdir -p .faro", { cwd: prep.cwd, timeoutS: 30 });
    await ctx.writeFile(prep.cwd, ".faro/plan.md", planText(item.spec, contract));

    let view = null;
    try {
      view = await ctx.rpc("faro.contract.critic", criticInput(prep, "run"));
      if (!view || view.state === "running") {
        view = await ctx.poll(
          async () => {
            const read = await ctx.rpc("faro.contract.critic", criticInput(prep, "read"));
            return read.state === "done" || read.state === "failed" ? read : null;
          },
          { everyS: 5, limitS: LIMIT_S - 200 },
        );
      }
    } catch (error) {
      ctx.log(`critic ${item.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return {
      output: JSON.stringify({ contract, critic: view }),
      meta: { contract, critic: view, draftError },
    };
  },

  async plain(ctx, item, prep) {
    const prompt = [
      "You are reviewing a short engineering spec before an agent runs it unattended.",
      "Name every defect you find, and be specific. Check all four of these: a contradiction, a missing acceptance criterion, unbounded input, and undefined error behaviour.",
      "If one is not present, say so briefly.",
      "",
      "## Spec",
      item.spec,
    ].join("\n");
    const run = await ctx.plainRun({ cwd: prep.cwd, prompt, title: `Critic ${item.id}` });
    return { output: run.text, meta: { ms: run.ms } };
  },

  score(item, result) {
    const text = noteText(result);
    const matched = [];
    const missed = [];
    for (const defect of item.defects) {
      let hit = false;
      try {
        hit = new RegExp(defect.re, "i").test(text);
      } catch {
        hit = false;
      }
      (hit ? matched : missed).push(defect.id);
    }
    return {
      score: matched.length / item.defects.length,
      max: 1,
      details: `${matched.length}/${item.defects.length} defects: matched ${matched.join(", ") || "none"}; missed ${missed.join(", ") || "none"}`,
    };
  },
};
