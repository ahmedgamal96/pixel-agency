import fs from "node:fs";
import path from "node:path";
import { copySkill, lintSkill, qualityId, skillRoot } from "../dist/server/skills-lib.js";

const [folder, ...options] = process.argv.slice(2);
if (!folder || (options.length && (options.length !== 2 || options[0] !== "--into"))) {
  console.error("npm run skills:import -- <folder> [--into <office-working-directory>]");
  process.exit(2);
}
const root = fs.realpathSync(folder);
const dest = skillRoot(fs.realpathSync(options[1] ?? process.cwd()));
if (!fs.statSync(root).isDirectory()) throw Error("The input must be a directory of exported skills.");

function find(dir) {
  const file = path.join(dir, "SKILL.md");
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return [dir];
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(entry => entry.isDirectory() && !entry.name.startsWith(".") ? find(path.join(dir, entry.name)) : []);
}

for (const source of find(root)) {
  const name = path.basename(source);
  if (!qualityId(name)) { console.log(`${name} · invalid folder name`); continue; }
  const out = path.join(dest, name);
  if (fs.lstatSync(out, { throwIfNoEntry: false })) { console.log(`${name} · already exists`); continue; }
  fs.mkdirSync(dest, { recursive: true });
  const staging = fs.mkdtempSync(path.join(dest, ".import-"));
  try {
    copySkill(source, staging);
    const issues = lintSkill(fs.readFileSync(path.join(staging, "SKILL.md"), "utf8"));
    fs.renameSync(staging, out);
    console.log(`${name} · ${issues.length ? issues.join(" · ") : "OK"}`);
  } finally { if (fs.existsSync(staging)) fs.rmSync(staging, { recursive: true }); }
}
