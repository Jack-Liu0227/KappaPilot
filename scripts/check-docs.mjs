import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const docs = resolve(root, "docs");
const failures = [];
const tracked = execFileSync("git", ["ls-files", "-z", "docs", "PROGRESS.md"], {
  cwd: root, encoding: "utf8",
}).split("\0").filter(Boolean);
for (const path of tracked) {
  if (path !== "docs/README.md" && !path.startsWith("docs/guide/") && !path.startsWith("docs/assets/")) {
    failures.push(`Development document is still tracked: ${path}`);
  }
}

const guides = readdirSync(resolve(docs, "guide")).filter((name) => name.endsWith(".md"));
const documents = ["README.md", "README.zh-CN.md", "docs/README.md", ...guides.map((name) => `docs/guide/${name}`)];
const usedAssets = new Set();
for (const document of documents) {
  const text = readFileSync(resolve(root, document), "utf8");
  if (text.includes("docs/development/") || /\]\([^)]*PROGRESS\.md/.test(text)) {
    failures.push(`${document}: public guide mentions a local development document`);
  }
  const links = [...text.matchAll(/\]\(([^)]+)\)|\b(?:src|href)="([^"]+)"/g)];
  for (const match of links) {
    const link = match[1] ?? match[2];
    if (/^(?:[a-z]+:|#)/i.test(link)) continue;
    const target = resolve(dirname(resolve(root, document)), decodeURIComponent(link.split("#")[0]));
    const path = relative(root, target).split(sep).join("/");
    const targetExists = existsSync(target);
    if (!targetExists) failures.push(`${document}: missing link ${link}`);
    if (path === "PROGRESS.md" || path.startsWith("docs/development/")) {
      failures.push(`${document}: public guide links to local development material ${link}`);
    }
    if (path.startsWith("docs/assets/") && targetExists && statSync(target).isFile()) usedAssets.add(path);
  }
}
for (const asset of readdirSync(resolve(docs, "assets"))) {
  const path = `docs/assets/${asset}`;
  if (!usedAssets.has(path)) failures.push(`Documentation asset has no public reference: ${path}`);
}
if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Checked ${documents.length} public documents, their links, assets, and Git classification.`);
}
