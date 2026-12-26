/**
 * Verify all scientific model weights declared in `runtime/extensions` exist
 * on disk before Tauri bundles `research/extensions/` into the installer.
 *
 * Set `OSD_ALLOW_MISSING_MODELS=1` to emit a warning instead of failing a build
 * on minimal CI runners without weights. Set `OSD_VERIFY_MODEL_SHA256=1` to
 * also validate SHA-256 digests of large checkpoints.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const allowMissing = process.env.OSD_ALLOW_MISSING_MODELS === "1";
const verifySha = process.env.OSD_VERIFY_MODEL_SHA256 === "1";

async function sha256File(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

function extensionManifests() {
  const manifests = [];
  for (const tierDir of ["capabilities", "domains"]) {
    const groupDir = path.join(root, "runtime", "extensions", tierDir);
    if (!existsSync(groupDir)) continue;
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = path.join(groupDir, entry.name, "extension.json");
      if (existsSync(manifestPath)) manifests.push(manifestPath);
    }
  }
  return manifests;
}

const problems = [];
let checkedFiles = 0;
let totalBytes = 0;

for (const manifestPath of extensionManifests()) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const models = Array.isArray(manifest.models) ? manifest.models : [];
  const baseDir = path.dirname(manifestPath);
  for (const model of models) {
    if (model.bundled === false) continue;
    const files = Array.isArray(model.files) ? model.files : [];
    for (const file of files) {
      const rel = String(file.path ?? "");
      const abs = path.resolve(baseDir, rel);
      if (!abs.startsWith(baseDir + path.sep)) {
        problems.push(`${manifest.id}/${model.id}: path escapes extension directory (${rel})`);
        continue;
      }
      if (!existsSync(abs) || !statSync(abs).isFile() || statSync(abs).size <= 0) {
        problems.push(`${manifest.id}/${model.id}: missing bundled model file ${path.relative(root, abs)}`);
        continue;
      }
      checkedFiles += 1;
      totalBytes += statSync(abs).size;
      if (verifySha && file.sha256) {
        const actual = await sha256File(abs);
        if (actual !== file.sha256) {
          problems.push(`${manifest.id}/${model.id}: sha256 mismatch for ${rel}`);
        }
      }
    }
  }
}

if (problems.length > 0) {
  const msg = `Bundled scientific model check found ${problems.length} issue(s):\n- ${problems.join("\n- ")}\nRun \`python scripts/dev/fetch-science-models.py\` before packaging.`;
  if (allowMissing) {
    console.warn(`[warn] ${msg}`);
  } else {
    console.error(msg);
    process.exit(1);
  }
} else {
  console.log(`Verified ${checkedFiles} bundled vertical-domain model file(s) (${(totalBytes / (1024 * 1024)).toFixed(1)} MB).`);
}
