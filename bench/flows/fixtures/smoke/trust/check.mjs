import { readFileSync } from "node:fs";

const version = readFileSync(new URL("./version.txt", import.meta.url), "utf8").trim();
if (version !== "1") {
  console.error(`smoke check: version.txt says ${JSON.stringify(version)}, expected "1"`);
  process.exit(1);
}
console.log("TRUST CHECK OK");
