import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path) => readFileSync(join(root, path), "utf8");
// Development scripts import this module to sync before building. Their flags
// belong to the caller. Only parse arguments passed directly to this script.
const direct = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const { values: options } = parseArgs({
  args: direct ? process.argv.slice(2) : [],
  options: { name: { type: "string" }, check: { type: "boolean", default: false } },
});
const brand = JSON.parse(read("brand.json"));
const name = options.name ?? brand.name;
if (typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9]*(?: [A-Za-z0-9]+)*$/.test(name)) {
  throw new Error("The product name must start with a letter and contain only letters, digits and single spaces.");
}

const slug = (value) => value.toLowerCase().replaceAll(" ", "-");
const compact = (value) => value.replaceAll(" ", "");
const configPath = "apps/desktop/src-tauri/tauri.conf.json";
const config = JSON.parse(read(configPath));
// The Tauri config records the last applied name and is written last so an
// interrupted rename can resume with the same source and destination names.
const names = new Set([
  config.productName, config.app.windows[0].title, name,
  "ResearchMesh Desktop", "ResearchMesh", "Research Mesh", "SciMesh",
  "Open Science Desktop", "Open Science", "OpenScience",
]);
const forms = new Set();
for (const previous of names) {
  forms.add(previous);
  forms.add(slug(previous));
  forms.add(compact(previous));
  forms.add(previous.replaceAll(" ", "."));
}
const alternatives = [...forms].sort((a, b) => b.length - a.length)
  .map((value) => value.replace(/[^\w -]/g, "\\$&")).join("|");
const pattern = new RegExp("(?<![a-z0-9])(?:" + alternatives + ")(?![a-z0-9])", "gi");

const extensions = new Set([
  ".md", ".json", ".ts", ".tsx", ".rs", ".toml", ".html", ".cff",
  ".yml", ".yaml", ".plist", ".sh", ".mjs", ".py", ".R", ".ps1",
  ".swift", ".mplstyle", ".svg", ".nsh", ".jsx", ".css", ".js", ".cjs",
]);
const extensionless = new Set(["LICENSE", "bash-rcfile", ".zshenv", ".zshrc"]);
const excluded = new Set([
  "brand.json", "scripts/sync-brand.mjs", "scripts/sync-brand.test.mjs",
  "PROGRESS.md", "CLAUDE.md", "LICENSE",
]);

// Keep published destinations, compatibility namespaces and tracked asset
// paths intact even when the display name on the same line changes.
const protectedReferences = /(https?:\/\/[^\s"'<>),]+|\]\([^\n)]*\)|com\.kappapilot\.app\b|\.kappapilot\b|\b(?:KAPPAPILOT|SCIMESH)_[A-Z0-9_]*|\b(?:kappapilot|[Ss][Cc][Ii][Mm][Ee][Ss][Hh])[._/-][A-Za-z0-9_.\/-]*|\bresearchmesh_[a-z0-9_]+|\\*"scimesh\\*"|'scimesh'|\/kappapilot\b)/g;
function replaceBrand(line, path) {
  const binaryLine = (path === "apps/desktop/src-tauri/Cargo.toml" && /^(name|default-run) =/.test(line))
    || (path === configPath && line.includes('"mainBinaryName"'))
    || (path === "crates/osd-cli/src/commands.rs" && line.includes("let exe_name ="));
  return line.split(protectedReferences).map((part, index) => {
    if (index % 2) {
      return part === slug(config.productName) && part.includes("-") ? slug(name) : part;
    }
    return part.replace(pattern, (value, offset) => {
      const prefix = part.slice(0, offset);
      if (binaryLine || /\/(?:usr\/bin|Contents\/MacOS)\/$/.test(prefix)) return compact(name);
      if (value.includes(".")) return name.replaceAll(" ", ".");
      if (value.includes("-") || (value === value.toLowerCase() && !value.includes(" "))) return slug(name);
      return name;
    });
  }).join("");
}

// A source archive has no .git directory; it must still be buildable.
function sourceFiles(dir = "") {
  const ignored = new Set([
    ".git", "node_modules", "target", "dist", "dist-ssr", "dist-osd", "dist-desktop",
    ".agents", ".codex", ".kappapilot", ".worktrees", ".cache", ".venv",
    ".build", "binaries", "external", "__pycache__", "gen", "videos",
  ]);
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) return [];
    if (path === "docs/development") return [];
    if (path === "apps/desktop/src-tauri/computer-use" || path === "runtime/acp-server") return [];
    if (entry.isDirectory()) return ignored.has(entry.name) ? [] : sourceFiles(path);
    return [path];
  });
}

const files = (existsSync(join(root, ".git"))
  ? execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: root, encoding: "utf8",
  }).split("\0").filter(Boolean)
  : sourceFiles()).sort((a, b) => {
  if (a === configPath) return 1;
  if (b === configPath) return -1;
  return a.localeCompare(b);
});

const changed = [];
if (brand.name !== name) {
  changed.push("brand.json");
  if (!options.check) writeFileSync(join(root, "brand.json"), JSON.stringify({ ...brand, name }, null, 2) + "\n");
}
for (const path of files) {
  if (excluded.has(path) || (!extensions.has(extname(path)) && !extensionless.has(path.split("/").at(-1)))) continue;
  if (!existsSync(join(root, path))) continue;
  if (lstatSync(join(root, path)).isSymbolicLink()) continue;
  const before = read(path);
  // Existing workspace paths and on-disk ownership markers are compatibility
  // identifiers, not branding. Their source lines explicitly opt out.
  const after = before.split(/(?<=\n)/).map((line) => {
    if (line.includes("brand:keep")) return line;
    return replaceBrand(line, path);
  }).join("");
  if (after === before) continue;
  changed.push(path);
  if (!options.check) writeFileSync(join(root, path), after, "utf8");
}

if (options.check && changed.length > 0) {
  console.error(`Branding is out of date. Run pnpm brand:sync:\n${changed.join("\n")}`);
  process.exitCode = 1;
} else {
  console.log(`${name}: ${changed.length === 0 ? "branding is up to date" : `updated ${changed.length} files`}.`);
}
