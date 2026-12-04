// Prints what each bundle weighs and which sources it carries, using the same esbuild options
// as `npm run build` (scripts/build.mjs). Nothing is written: the metafile is in memory.
//
//   node scripts/bundle-report.mjs
//   node scripts/bundle-report.mjs --json
import { build } from "esbuild";
import { bundleOptions, root } from "./build.mjs";

/** Build one side without writing it, for the size report and the budget test. */
export async function report(target) {
  const result = await build({ ...bundleOptions(target), write: false, metafile: true });
  const output = Object.values(result.metafile.outputs)[0];
  const inputs = Object.entries(result.metafile.inputs)
    .map(([path, meta]) => ({ path, bytes: meta.bytes }))
    .sort((a, b) => b.bytes - a.bytes);
  return { target, root, bytes: output.bytes, text: result.outputFiles[0].text, inputs };
}

export async function reports() {
  return { client: await report("client"), server: await report("server") };
}

if (process.argv[1] && process.argv[1].endsWith("bundle-report.mjs")) {
  const all = await reports();
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(Object.fromEntries(Object.entries(all).map(([k, v]) => [k, { bytes: v.bytes, inputs: v.inputs.length }])), null, 2));
  } else {
    for (const [target, r] of Object.entries(all)) {
      console.log(`${target}: ${(r.bytes / 1024).toFixed(1)} KB from ${r.inputs.length} inputs`);
      for (const input of r.inputs.slice(0, 8)) console.log(`  ${(input.bytes / 1024).toFixed(1).padStart(7)} KB  ${input.path}`);
    }
  }
}
