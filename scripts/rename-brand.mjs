import { execFileSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const defaultRoot = fileURLToPath(new URL("../", import.meta.url));
const selfRelPath = "scripts/rename-brand.mjs";

const USAGE = `Usage:
  node scripts/rename-brand.mjs --to <NewBrand> [options]

Options:
  --from <OldBrand>   Source brand name (defaults to "name" in <root>/brand.json)
  --to <NewBrand>     Target brand name (required)
  --root <dir>        Project root directory (defaults to this repository root)
  --apply             Apply changes (default is dry-run preview)
  --include-urls      Also replace matches inside http(s) URLs, git@ remotes, and REPO="..."
  --respect-keep      Skip lines containing "brand:keep" (off by default to keep code symbols consistent)
  --no-rename-paths   Only edit file contents; do not rename files or directories
  --help              Show this help message
`;

const { values: options } = parseArgs({
  options: {
    from: { type: "string" },
    to: { type: "string" },
    root: { type: "string" },
    apply: { type: "boolean", default: false },
    "include-urls": { type: "boolean", default: false },
    "respect-keep": { type: "boolean", default: false },
    "no-rename-paths": { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

const root = resolve(options.root ?? defaultRoot);
const brandJsonPath = join(root, "brand.json");
const brandJson = existsSync(brandJsonPath)
  ? JSON.parse(readFileSync(brandJsonPath, "utf8"))
  : null;

const fromName = options.from ?? brandJson?.name;
const toName = options.to;

const validName = /^[A-Za-z][A-Za-z0-9]*(?:[ _-][A-Za-z0-9]+)*$/;
if (!fromName || !validName.test(fromName) || fromName.replace(/[^A-Za-z0-9]/g, "").length < 2) {
  console.error("Invalid or missing --from brand name (must start with a letter and have >= 2 alphanumeric chars).");
  console.error(USAGE);
  process.exit(1);
}
if (!toName || !validName.test(toName)) {
  console.error("Invalid or missing --to brand name (letters, digits, and single spaces/hyphens/underscores only).");
  console.error(USAGE);
  process.exit(1);
}
if (fromName === toName) {
  console.error(`--from and --to are identical ("${fromName}"). Nothing to do.`);
  process.exit(1);
}

function splitWords(value) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s._-]+/)
    .filter(Boolean);
}

function capitalize(word) {
  return word.length === 0 ? "" : word[0].toUpperCase() + word.slice(1).toLowerCase();
}

function buildForms(name) {
  const words = splitWords(name);
  const lowerWords = words.map((w) => w.toLowerCase());
  const upperWords = words.map((w) => w.toUpperCase());
  const titleWords = words.map((w) => {
    // Preserve intentional acronyms like "AI" while normalizing plain words.
    if (w.length > 1 && w === w.toUpperCase()) return w;
    return capitalize(w);
  });
  const compact = words.join("");
  const pascal = titleWords.join("");
  const camel = words.length === 0
    ? ""
    : lowerWords[0] + titleWords.slice(1).join("");
  return {
    words,
    compact,
    pascal,
    camel,
    lower: lowerWords.join(""),
    upper: upperWords.join(""),
    kebab: lowerWords.join("-"),
    upperKebab: upperWords.join("-"),
    titleKebab: titleWords.join("-"),
    snake: lowerWords.join("_"),
    upperSnake: upperWords.join("_"),
    titleSnake: titleWords.join("_"),
    dot: lowerWords.join("."),
    upperDot: upperWords.join("."),
    titleDot: titleWords.join("."),
    space: lowerWords.join(" "),
    upperSpace: upperWords.join(" "),
    titleSpace: titleWords.join(" "),
  };
}

const fromForms = buildForms(fromName);
const toForms = buildForms(toName);

const variantKeys = [
  "kebab", "snake", "dot", "space",
  "lower",
];
const rawVariants = new Set();
for (const key of variantKeys) {
  if (fromForms[key]) rawVariants.add(fromForms[key]);
}
if (fromName.toLowerCase() !== fromForms.lower) {
  rawVariants.add(fromName.toLowerCase());
}

const escapedAlternatives = [...rawVariants]
  .sort((a, b) => b.length - a.length)
  .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");

const replaceRegex = new RegExp(`(?:${escapedAlternatives})`, "gi");
const protectedRegex = /(https?:\/\/[^\s"'<>),]+|git@[^\s"'<>),]+|\bREPO=["'][^"']+["'])/g;

function pickSeparatorForm(match, lowerKey, upperKey, titleKey) {
  if (match === match.toUpperCase()) return toForms[upperKey];
  if (match === match.toLowerCase()) return toForms[lowerKey];
  return toForms[titleKey];
}

function mapMatch(match) {
  if (match.includes("-")) return pickSeparatorForm(match, "kebab", "upperKebab", "titleKebab");
  if (match.includes("_")) return pickSeparatorForm(match, "snake", "upperSnake", "titleSnake");
  if (match.includes(".")) return pickSeparatorForm(match, "dot", "upperDot", "titleDot");
  if (match.includes(" ")) return pickSeparatorForm(match, "space", "upperSpace", "titleSpace");
  if (match === match.toUpperCase()) return toForms.upper;
  if (match === match.toLowerCase()) return toForms.lower;
  if (/^[A-Z]/.test(match)) return toForms.pascal;
  return toForms.camel;
}

function replaceText(text) {
  if (options["include-urls"]) return text.replace(replaceRegex, mapMatch);
  return text
    .split(protectedRegex)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(replaceRegex, mapMatch)))
    .join("");
}

function replaceFileContent(before) {
  if (!options["respect-keep"]) return replaceText(before);
  return before
    .split(/(?<=\n)/)
    .map((line) => (line.includes("brand:keep") ? line : replaceText(line)))
    .join("");
}

function renameSegment(name) {
  return name.replace(replaceRegex, mapMatch);
}

const binaryExtensions = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".icns", ".bmp", ".tiff",
  ".woff", ".woff2", ".ttf", ".otf", ".eot",
  ".pdf", ".zip", ".gz", ".tar", ".tgz", ".bz2", ".xz", ".7z", ".dmg", ".msi", ".appimage",
  ".exe", ".dll", ".so", ".dylib", ".node", ".wasm", ".bin", ".class", ".pyc", ".pyo",
  ".db", ".sqlite", ".sqlite3", ".parquet", ".npy", ".npz",
  ".mp3", ".wav", ".ogg", ".flac", ".mp4", ".mov", ".webm", ".avi",
]);

function isBinaryFile(absPath) {
  if (binaryExtensions.has(extname(absPath).toLowerCase())) return true;
  const fd = openSync(absPath, "r");
  try {
    const buffer = Buffer.alloc(8192);
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
    for (let i = 0; i < bytesRead; i++) {
      if (buffer[i] === 0) return true;
    }
    return false;
  } finally {
    closeSync(fd);
  }
}

const ignoredDirs = new Set([
  ".git", "node_modules", "target", "dist", "dist-ssr", "dist-osd", "dist-desktop",
  ".agents", ".codex", ".worktrees", ".cache", ".venv", ".build",
  "binaries", "external", "__pycache__", "gen", "videos",
]);

const excludedFiles = new Set([
  "CLAUDE.md",
]);
if (resolve(root) === resolve(defaultRoot)) {
  excludedFiles.add(selfRelPath);
}

function walkFiles(dir = "") {
  const full = dir ? join(root, dir) : root;
  return readdirSync(full, { withFileTypes: true }).flatMap((entry) => {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) return [];
    if (rel === "apps/desktop/src-tauri/computer-use" || rel === "runtime/acp-server") {
      return [];
    }
    if (entry.isDirectory()) return ignoredDirs.has(entry.name) ? [] : walkFiles(rel);
    return [rel];
  });
}

function listProjectFiles() {
  if (!existsSync(join(root, ".git"))) return walkFiles();
  const files = new Set(
    execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    )
      .split("\0")
      .filter(Boolean),
  );
  // Also include git-ignored brand state and docs that should be renamed.
  const extraTargets = [`.${fromForms.lower}`, "docs/development", "PROGRESS.md"];
  for (const target of extraTargets) {
    const abs = join(root, target);
    if (!existsSync(abs)) continue;
    const stat = lstatSync(abs);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      for (const rel of walkFiles(target)) files.add(rel);
    } else {
      files.add(target);
    }
  }
  return [...files];
}

const allFiles = listProjectFiles().sort((a, b) => a.localeCompare(b));
const contentChanges = [];
const fileRenames = [];
const dirSet = new Set();

for (const rel of allFiles) {
  const normalized = rel.replaceAll("\\", "/");
  if (excludedFiles.has(normalized)) continue;
  const abs = join(root, normalized);
  if (!existsSync(abs)) continue;
  if (lstatSync(abs).isSymbolicLink()) continue;

  // Track parent directories for potential directory renames.
  let parent = dirname(normalized).replaceAll("\\", "/");
  while (parent && parent !== ".") {
    dirSet.add(parent);
    const next = dirname(parent).replaceAll("\\", "/");
    if (next === parent) break;
    parent = next;
  }

  // Check file content changes (skip brand.json here; handled explicitly below).
  if (normalized !== "brand.json" && !isBinaryFile(abs)) {
    const before = readFileSync(abs, "utf8");
    const after = replaceFileContent(before);
    if (after !== before) {
      let lineCount = 0;
      const beforeLines = before.split(/\r?\n/);
      const afterLines = after.split(/\r?\n/);
      for (let i = 0; i < Math.max(beforeLines.length, afterLines.length); i++) {
        if (beforeLines[i] !== afterLines[i]) lineCount++;
      }
      contentChanges.push({ rel: normalized, abs, after, lineCount });
    }
  }

  // Check file basename rename.
  if (!options["no-rename-paths"]) {
    const base = basename(normalized);
    const nextBase = renameSegment(base);
    if (nextBase !== base) {
      fileRenames.push({
        type: "file",
        rel: normalized,
        parent: dirname(normalized).replaceAll("\\", "/"),
        oldName: base,
        newName: nextBase,
      });
    }
  }
}

const dirRenames = [];
if (!options["no-rename-paths"]) {
  for (const dirRel of dirSet) {
    if (excludedFiles.has(dirRel)) continue;
    const base = basename(dirRel);
    const nextBase = renameSegment(base);
    if (nextBase !== base) {
      dirRenames.push({
        type: "dir",
        rel: dirRel,
        parent: dirname(dirRel).replaceAll("\\", "/"),
        oldName: base,
        newName: nextBase,
      });
    }
  }
}

// Rename files first, then directories from deepest to shallowest.
const pathRenames = [
  ...fileRenames.sort((a, b) => b.rel.split("/").length - a.rel.split("/").length),
  ...dirRenames.sort((a, b) => b.rel.split("/").length - a.rel.split("/").length),
];

const brandJsonChanged = brandJson !== null && brandJson.name !== toName;
const totalLines = contentChanges.reduce((sum, item) => sum + item.lineCount, 0);

console.log(`Mode: ${options.apply ? "APPLY" : "DRY RUN (preview only)"}`);
console.log(`Root: ${root}`);
console.log(`Rename: "${fromName}" -> "${toName}"`);
console.log(`Style mapping examples:`);
console.log(`  PascalCase : ${fromForms.pascal} -> ${toForms.pascal}`);
console.log(`  camelCase  : ${fromForms.camel} -> ${toForms.camel}`);
console.log(`  lowercase  : ${fromForms.lower} -> ${toForms.lower}`);
console.log(`  UPPERCASE  : ${fromForms.upper} -> ${toForms.upper}`);
console.log(`  kebab-case : ${fromForms.kebab} -> ${toForms.kebab}`);
console.log(`  snake_case : ${fromForms.snake} -> ${toForms.snake}`);
console.log("");

if (brandJsonChanged) {
  console.log(`brand.json: "${brandJson.name}" -> "${toName}"`);
}
console.log(`Content updates: ${contentChanges.length} files (${totalLines} lines)`);
for (const item of contentChanges) {
  console.log(`  [edit] ${item.rel} (${item.lineCount} lines)`);
}

console.log(`Path renames: ${pathRenames.length} (${fileRenames.length} files, ${dirRenames.length} dirs)`);
for (const entry of pathRenames) {
  const target = entry.parent === "." ? entry.newName : `${entry.parent}/${entry.newName}`;
  console.log(`  [${entry.type}] ${entry.rel} -> ${target}`);
}

if (!options.apply) {
  console.log("\nDry run complete. Re-run with --apply to write changes and rename paths.");
  process.exit(0);
}

// 1. Update brand.json if present.
if (brandJsonChanged) {
  writeFileSync(brandJsonPath, JSON.stringify({ ...brandJson, name: toName }, null, 2) + "\n", "utf8");
}

// 2. Write file content updates before renaming paths.
for (const item of contentChanges) {
  writeFileSync(item.abs, item.after, "utf8");
}

// 3. Rename files and directories bottom-up, supporting case-only renames on Windows/macOS.
let skippedCollisions = 0;
for (const entry of pathRenames) {
  const parentAbs = entry.parent === "." ? root : join(root, entry.parent);
  const oldAbs = join(parentAbs, entry.oldName);
  const newAbs = join(parentAbs, entry.newName);
  if (!existsSync(oldAbs)) continue;

  const caseOnly = entry.oldName.toLowerCase() === entry.newName.toLowerCase();
  if (!caseOnly && existsSync(newAbs)) {
    console.warn(`  [skip collision] ${entry.rel} -> ${entry.newName} (target already exists)`);
    skippedCollisions++;
    continue;
  }

  if (caseOnly) {
    const tmpAbs = join(parentAbs, `${entry.oldName}.__rename_tmp_${process.pid}`);
    renameSync(oldAbs, tmpAbs);
    renameSync(tmpAbs, newAbs);
  } else {
    renameSync(oldAbs, newAbs);
  }
}

console.log(
  `\nDone: updated ${contentChanges.length + (brandJsonChanged ? 1 : 0)} files, ` +
  `renamed ${pathRenames.length - skippedCollisions} paths` +
  (skippedCollisions > 0 ? ` (${skippedCollisions} skipped due to collision)` : "") +
  ".",
);
