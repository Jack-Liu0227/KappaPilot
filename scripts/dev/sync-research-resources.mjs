import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { copyFile, lstat, mkdir, readFile, readdir, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repository = fileURLToPath(new URL("../..", import.meta.url));
async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export async function syncResearchResources(target) {
  const native = join(repository, "apps/desktop/src-tauri");
  const config = JSON.parse(await readFile(join(native, "tauri.conf.json"), "utf8"));
  let copied = 0;
  async function copy(source, destination) {
    const name = basename(source);
    if (["__pycache__", ".venv", ".git", "node_modules"].includes(name) || (name.startsWith(".env") && name !== ".env.example")) return;
    const stat = await lstat(source);
    if (stat.isSymbolicLink()) return;
    const previous = await lstat(destination).catch(error => { if (error.code !== "ENOENT") throw error; });
    if (previous?.isSymbolicLink()) throw new Error("Refusing a linked resource destination: " + destination);
    if (stat.isDirectory()) {
      await mkdir(destination, { recursive: true });
      for (const child of await readdir(source)) await copy(join(source, child), join(destination, child));
    } else if (stat.isFile() && (!previous || stat.size !== previous.size || await digest(source) !== await digest(destination))) {
      const staged = destination + ".next-" + process.pid;
      try { await copyFile(source, staged); await rename(staged, destination); copied++; }
      finally { await unlink(staged).catch(error => { if (error.code !== "ENOENT") throw error; }); }
    }
  }
  for (const [source, name] of Object.entries(config.bundle.resources)) {
    if (!name.startsWith("research/") && !name.startsWith("examples/")) continue;
    const parent = join(target, name.split("/")[0]);
    if (existsSync(parent) && (await lstat(parent)).isSymbolicLink()) throw new Error("Refusing a linked resource directory: " + parent);
    await copy(resolve(native, source), join(target, name));
  }
  return copied;
}

export function debugResourceDirectory() {
  const metadata = JSON.parse(execFileSync("cargo", ["metadata", "--no-deps", "--format-version", "1"], { cwd: repository, encoding: "utf8" }));
  return join(metadata.target_directory, process.env.CARGO_BUILD_TARGET ?? "", "debug");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const target = debugResourceDirectory();
  console.log("Updated " + await syncResearchResources(target) + " research/example files in " + target);
}
