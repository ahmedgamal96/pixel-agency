import fs from "node:fs";
import path from "node:path";
import { skillRoot, copySkill } from "./skills-lib.js";
import { installedSource, type StoredSource } from "./skill-scout.js";
import { skillHash, type RemoteSkill } from "./skill-sources.js";

/** Write the exact archived bytes and publish the complete library folder in one rename. */
export function installScoutedSkill(cwd: string, name: string, adapted: string, source: RemoteSkill, files: Map<string, Buffer>, update: boolean) {
  const root = skillRoot(cwd);
  fs.mkdirSync(root, { recursive: true });
  const dest = path.join(root, name), current = fs.lstatSync(dest, { throwIfNoEntry: false });
  if (skillHash(files) !== source.hash) throw Error("pinned skill hash mismatch");
  if (update ? !current?.isDirectory() || !installedSource({ dir: dest }) : !!current) throw Error("skill library changed");
  const temp = fs.mkdtempSync(path.join(root, ".scout-"));
  const next = path.join(temp, "next"), backup = path.join(temp, "previous");
  try {
    if (current) copySkill(dest, next, rel => rel !== "SKILL.md" && rel !== "source.json" && rel.split(path.sep)[0] !== "upstream");
    fs.mkdirSync(next, { recursive: true });
    fs.writeFileSync(path.join(next, "SKILL.md"), adapted, { mode: 0o644, flag: "wx" });
    const record: StoredSource = { source, importedAt: Date.now() };
    fs.writeFileSync(path.join(next, "source.json"), JSON.stringify(record, null, 2) + "\n", { mode: 0o644, flag: "wx" });
    for (const [relative, content] of files) {
      const out = path.join(next, "upstream", relative);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, content, { mode: 0o644, flag: "wx" });
    }
    if (current) fs.renameSync(dest, backup);
    try { fs.renameSync(next, dest); }
    catch (error) { if (current) fs.renameSync(backup, dest); throw error; }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}
