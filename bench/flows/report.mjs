// Markdown (or --json) report for one flow-bench round.
//   node bench/flows/report.mjs <round> [--json]
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { flowsOutRoot, roundDirectory } from "./run.mjs";

const ARM_ORDER = { faro: 0, plain: 1 };

function number(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function freshTokens(row) {
  const tokens = row?.tokens ?? {};
  return number(tokens.input) + number(tokens.output) + number(tokens.reasoning);
}

/** Read every <root>/<round>/<flow>/<item>/<arm>.json; malformed files become report errors. */
export function loadRound(round, options = {}) {
  const dir = roundDirectory(round, options.root ?? flowsOutRoot());
  if (!existsSync(dir)) throw new Error(`no such round: ${dir}`);
  const results = [];
  const errors = [];
  for (const flowEntry of readdirSync(dir, { withFileTypes: true })) {
    if (!flowEntry.isDirectory()) continue;
    const flowDir = join(dir, flowEntry.name);
    for (const itemEntry of readdirSync(flowDir, { withFileTypes: true })) {
      if (!itemEntry.isDirectory()) continue;
      const itemDir = join(flowDir, itemEntry.name);
      for (const file of readdirSync(itemDir)) {
        if (!file.endsWith(".json")) continue;
        const arm = file.slice(0, -5);
        if (arm !== "faro" && arm !== "plain") continue;
        const path = join(itemDir, file);
        try {
          const row = JSON.parse(readFileSync(path, "utf8"));
          results.push({
            ...row,
            flow: row.flow ?? flowEntry.name,
            item: row.item ?? itemEntry.name,
            arm: row.arm ?? arm,
            file: path,
          });
        } catch (error) {
          errors.push({ file: path, message: String(error?.message ?? error) });
        }
      }
    }
  }
  return { round, dir, results, errors };
}

function summarizeArm(rows) {
  const quality = rows.filter((row) => row.kind !== "smoke");
  const maxTotal = quality.reduce((sum, row) => sum + number(row.max || 1), 0);
  const scoreTotal = quality.reduce((sum, row) => sum + number(row.score), 0);
  return {
    arm: rows[0]?.arm ?? null,
    items: rows.length,
    checks: quality.length,
    meanScore: maxTotal > 0 ? scoreTotal / maxTotal : null,
    minutes: rows.reduce((sum, row) => sum + number(row.ms), 0) / 60_000,
    usd: rows.reduce((sum, row) => sum + number(row.usd), 0),
    freshTokens: rows.reduce((sum, row) => sum + freshTokens(row), 0),
    sessions: rows.reduce((sum, row) => sum + number(row.sessions), 0),
    errors: rows.filter((row) => row.error).length,
  };
}

function comparison(faro, plain, higherIsBetter) {
  const a = Number(faro ?? 0);
  const b = Number(plain ?? 0);
  const tolerance = Math.max(1e-9, Math.abs(a) * 1e-6, Math.abs(b) * 1e-6);
  if (Math.abs(a - b) <= tolerance) return "ties";
  const faroWins = higherIsBetter ? a > b : a < b;
  return faroWins ? "wins" : "loses";
}

/** Faro vs plain on score (higher wins), time (lower wins) and cost (lower wins). */
export function verdictFor(faro, plain) {
  if (!faro || !plain) return null;
  return {
    score: comparison(faro.meanScore, plain.meanScore, true),
    time: comparison(faro.minutes, plain.minutes, false),
    cost: comparison(faro.usd, plain.usd, false),
  };
}

function verdictLine(verdict) {
  if (!verdict) return "**Verdict:** no plain arm to compare.";
  return `**Verdict:** Faro ${verdict.score} on score, ${verdict.time} on time, ${verdict.cost} on cost.`;
}

export function buildReport(loaded) {
  const byFlow = new Map();
  for (const row of loaded.results ?? []) {
    const id = row.flow;
    if (!byFlow.has(id)) {
      byFlow.set(id, { id, title: row.title ?? "", kind: row.kind === "smoke" ? "smoke" : "quality", rows: [] });
    }
    const flow = byFlow.get(id);
    if (!flow.title && row.title) flow.title = row.title;
    if (row.kind === "smoke") flow.kind = "smoke";
    flow.rows.push(row);
  }

  const flows = [];
  const smoke = [];
  for (const flow of [...byFlow.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    if (flow.kind === "smoke") {
      const passed = flow.rows.filter((row) => row.pass === true && !row.error).length;
      smoke.push({
        flow: flow.id,
        title: flow.title,
        items: flow.rows.length,
        passed,
        results: flow.rows.map((row) => ({ item: row.item, arm: row.arm, pass: row.pass === true, details: row.details ?? "", error: row.error ?? null })),
      });
      continue;
    }
    const arms = new Map();
    for (const row of flow.rows) {
      const arm = row.arm;
      if (!arms.has(arm)) arms.set(arm, []);
      arms.get(arm).push(row);
    }
    const summaries = [...arms.entries()]
      .sort((a, b) => (ARM_ORDER[a[0]] ?? 9) - (ARM_ORDER[b[0]] ?? 9))
      .map(([arm, rows]) => summarizeArm(rows.map((row) => ({ ...row, arm }))));
    const faro = summaries.find((summary) => summary.arm === "faro") ?? null;
    const plain = summaries.find((summary) => summary.arm === "plain") ?? null;
    flows.push({
      id: flow.id,
      title: flow.title,
      kind: flow.kind,
      items: flow.rows.length,
      arms: summaries,
      verdict: verdictFor(faro, plain),
    });
  }

  const totalsByArm = new Map();
  for (const row of loaded.results ?? []) {
    if (row.kind === "smoke") continue;
    if (!totalsByArm.has(row.arm)) totalsByArm.set(row.arm, []);
    totalsByArm.get(row.arm).push(row);
  }
  const totals = [...totalsByArm.entries()]
    .sort((a, b) => (ARM_ORDER[a[0]] ?? 9) - (ARM_ORDER[b[0]] ?? 9))
    .map(([arm, rows]) => summarizeArm(rows.map((row) => ({ ...row, arm }))));

  return {
    round: loaded.round,
    generatedAt: new Date().toISOString(),
    flows,
    totals,
    smoke,
    errors: loaded.errors ?? [],
  };
}

function scoreText(value) {
  return value == null || !Number.isFinite(Number(value)) ? "—" : Number(value).toFixed(3);
}

function usdText(value) {
  return `$${Number(value ?? 0).toFixed(6)}`;
}

function minutesText(value) {
  return Number(value ?? 0).toFixed(1);
}

function tokensText(value) {
  return String(Math.round(Number(value ?? 0)));
}

function armTable(rows) {
  const lines = [
    "| arm | items | mean score | minutes | USD | fresh tokens | errors |",
    "|---|---:|---:|---:|---:|---:|---:|",
  ];
  for (const row of rows) {
    lines.push(
      `| ${row.arm} | ${row.items} | ${scoreText(row.meanScore)} | ${minutesText(row.minutes)} | ${usdText(row.usd)} | ${tokensText(row.freshTokens)} | ${row.errors} |`,
    );
  }
  return lines.join("\n");
}

export function renderMarkdown(report) {
  const lines = [`# Flow bench report: ${report.round}`, ""];
  const flows = report.flows ?? [];
  const smoke = report.smoke ?? [];
  const totals = report.totals ?? [];
  const errors = report.errors ?? [];
  if (!flows.length && !smoke.length) {
    lines.push("No results yet.", "");
  }
  for (const flow of flows) {
    lines.push(`## ${flow.id} (${flow.kind})${flow.title ? ` — ${flow.title}` : ""}`, "");
    lines.push(armTable(flow.arms), "");
    lines.push(verdictLine(flow.verdict), "");
  }
  if (smoke.length) {
    lines.push("## Smoke flows", "");
    for (const flow of smoke) {
      const pass = flow.passed === flow.items && flow.items > 0;
      lines.push(`- ${pass ? "PASS" : "FAIL"} \`${flow.flow}\`${flow.title ? ` — ${flow.title}` : ""}: ${flow.passed}/${flow.items} items`);
    }
    lines.push("");
  }
  lines.push("## Totals", "");
  if (totals.length) lines.push(armTable(totals), "");
  else lines.push("No quality-arm results yet.", "");
  if (errors.length) {
    lines.push("## Unreadable results", "");
    for (const error of errors) lines.push(`- \`${error.file}\`: ${error.message}`);
    lines.push("");
  }
  return `${lines.join("\n").replace(/\n+$/, "")}\n`;
}

function parseReportArgs(argv) {
  const out = { round: null, json: false, help: false };
  for (const token of argv) {
    if (token === "--json") out.json = true;
    else if (token === "--help" || token === "-h") out.help = true;
    else if (token.startsWith("--")) throw new Error(`unknown flag: ${token}`);
    else if (out.round) throw new Error(`unexpected argument: ${token}`);
    else out.round = token;
  }
  return out;
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseReportArgs(argv);
  if (args.help) {
    process.stdout.write("usage: node bench/flows/report.mjs <round> [--json]\n");
    return 0;
  }
  if (!args.round) throw new Error("usage: node bench/flows/report.mjs <round> [--json]");
  const loaded = loadRound(args.round);
  const report = buildReport(loaded);
  process.stdout.write(args.json ? `${JSON.stringify(report, null, 2)}\n` : renderMarkdown(report));
  return 0;
}

const isMain = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("/bench/flows/report.mjs");
if (isMain) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(`${String(error?.stack ?? error)}\n`);
      process.exitCode = 2;
    });
}
