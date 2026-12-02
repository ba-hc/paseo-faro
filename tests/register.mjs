import { realpathSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";

// One spelling for the temp folder. A Windows runner can give TEMP as an 8.3 short path (C:\Users\RUNNER~1\…) while
// git answers with the long one, and macOS's /var is a link to /private/var: a test that compares a folder it made
// with the folder git reports needs them to agree, as they do for a real repository.
try {
  const real = realpathSync.native(tmpdir());
  if (process.platform === "win32") process.env.TEMP = process.env.TMP = real;
  else process.env.TMPDIR = real;
} catch {
  // A temp folder that can't be resolved is left as it is.
}

register("./loader.mjs", import.meta.url);
