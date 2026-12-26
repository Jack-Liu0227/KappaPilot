import { execFileSync } from "node:child_process";
import path from "node:path";

const dir = import.meta.dirname;
const run = (script) =>
  execFileSync(process.execPath, [path.join(dir, script)], { stdio: "inherit" });

run("build-computer-use.mjs");
run("check-bundle-models.mjs");
