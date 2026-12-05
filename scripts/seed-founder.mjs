// An office with no employees starts with the founder (templates/agency/founder) and its weekly team review.
// Run by install-launchd.sh before the office starts; safe to run again: an office that has anyone is left alone.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = process.env.PIXEL_OFFICE_HOME || path.join(os.homedir(), ".pixel-office");
const employees = path.join(home, "employees");
const hasAnyone = fs.existsSync(employees) && fs.readdirSync(employees).some((d) => !/^[_.]/.test(d) && fs.existsSync(path.join(employees, d, "agent.md")));
if (hasAnyone) process.exit(0);

const template = path.resolve(import.meta.dirname, "..", "templates", "agency", "founder");
fs.mkdirSync(path.join(employees, "founder"), { recursive: true });
fs.copyFileSync(path.join(template, "agent.md"), path.join(employees, "founder", "agent.md"));

const file = path.join(home, "data", "schedules.json");
let list = [];
try { list = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
if (!list.some((x) => x.id === "founder-weekly")) {
  list.push({ id: "founder-weekly", owner: "founder", title: "مراجعة أداء الفريق الأسبوعية", detail: "راجع team_stats لآخر 7 أيام، واقترح تغييرات بس لو الأرقام بتقول كده.", when: "weekly sun 10:00", review: false, enabled: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(list, null, 2) + "\n");
}
console.log(`[seed] the office starts with the founder (${path.join(employees, "founder")})`);
