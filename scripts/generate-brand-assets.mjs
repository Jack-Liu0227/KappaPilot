import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const desktop = join(root, "apps/desktop");
const input = join(desktop, "src/assets/app-icon.svg");
const cli = join(desktop, "node_modules/@tauri-apps/cli/tauri.js");
const icons = join(desktop, "src-tauri/icons");
execFileSync(process.execPath, [cli, "icon", input, "--output", icons], { cwd: desktop, stdio: "inherit", windowsHide: true });
const custom = mkdtempSync(join(tmpdir(), "kappapilot-icons-"));
execFileSync(process.execPath, [cli, "icon", input, "--output", custom, "--png", "32,64,180"], { cwd: desktop, stdio: "inherit", windowsHide: true });
copyFileSync(join(custom, "64x64.png"), join(icons, "64x64.png"));
copyFileSync(input, join(desktop, "public/favicon.svg"));
copyFileSync(join(icons, "icon.ico"), join(desktop, "public/favicon.ico"));
copyFileSync(join(custom, "32x32.png"), join(desktop, "public/favicon-32x32.png"));
copyFileSync(join(custom, "180x180.png"), join(desktop, "public/apple-touch-icon.png"));
execFileSync("python", ["-c", "from PIL import Image; import sys; Image.open(sys.argv[1]).save(sys.argv[2], format='WEBP', lossless=True)", join(icons, "icon.png"), join(desktop, "src/assets/logo.webp")], { stdio: "inherit", windowsHide: true });
const logo = readFileSync(join(desktop, "src/assets/logo-dark.svg"), "utf8");
const inner = logo.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
writeFileSync(join(root, "docs/assets/banner.svg"), `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="480" viewBox="0 0 1600 480" role="img" aria-labelledby="title desc">
<title id="title">KappaPilot</title><desc id="desc">AI agent for thermal conductivity research.</desc>
<rect width="1600" height="480" rx="24" fill="#101B2C"/>
<svg x="100" y="60" width="1120" height="280" viewBox="0 0 2048 512">${inner}</svg>
<text x="110" y="355" fill="#D7E4EA" font-size="31" font-family="Inter,Segoe UI,sans-serif">AI agent for thermal conductivity research</text>
<text x="110" y="407" fill="#54C9C0" font-size="23" font-family="Inter,Segoe UI,sans-serif">From crystal structure to thermal conductivity.</text>
</svg>\n`);
console.log("Generated KappaPilot application icons, web icons and documentation banner.");
