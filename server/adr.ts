import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { adrMarkdown, adrSlug, adrTitle, nextAdrNumber } from "../shared/council";
import type { CouncilState } from "../shared/council";

/**
 * Writes a council's decision as the next ADR in `docs/adr/` under `cwd`. The `wx` flag never
 * overwrites: if two saves race for one number, the second takes the next.
 */
export async function saveAdr(cwd: string, state: CouncilState, decision: string, now = new Date()): Promise<string> {
  const dir = join(cwd, "docs", "adr");
  await mkdir(dir, { recursive: true });
  const slug = adrSlug(adrTitle(state.question, decision));
  const date = now.toISOString().slice(0, 10);
  for (let attempt = 0; attempt < 5; attempt++) {
    const n = nextAdrNumber(await readdir(dir).catch(() => [] as string[])) + attempt;
    const file = join(dir, `${String(n).padStart(4, "0")}-${slug}.md`);
    try {
      await writeFile(file, adrMarkdown(n, state, decision, date), { flag: "wx" });
      return file;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error("Couldn't pick an ADR number in docs/adr.");
}
