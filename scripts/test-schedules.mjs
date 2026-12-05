// Recurring tasks: schedule specs, the next run, and what is due (local time). Runs against dist/ (npm run build).
import assert from "node:assert/strict";
import path from "node:path";

const dist = path.resolve(import.meta.dirname, "..", "dist", "server");
const { parseWhen, nextRun, dueSchedules } = await import(path.join(dist, "schedules.js"));

assert.deepEqual(parseWhen("daily 23:00"), { days: [0,1,2,3,4,5,6], hour: 23, minute: 0 });
assert.deepEqual(parseWhen("weekdays 09:30").days, [0,1,2,3,4]);
assert.deepEqual(parseWhen("weekly sat 10:00").days, [6]);
for (const bad of ["", "daily 25:00", "monthly 10:00", "weekly xyz 10:00"]) assert.equal(parseWhen(bad), null, bad);
const d = (s) => new Date(s); // local time
assert.equal(nextRun("daily 23:00", d("2026-12-05T22:59")).getTime(), d("2026-12-05T23:00").getTime());
assert.equal(nextRun("daily 23:00", d("2026-12-05T23:00")).getTime(), d("2026-12-06T23:00").getTime());
assert.equal(nextRun("weekdays 09:00", d("2026-12-04T10:00")).getTime(), d("2026-12-06T09:00").getTime()); // Fri -> Sun
// Review Focus 3: asleep for three days -> due once, not three times
const s = { id: "a", owner: "e1", title: "t", detail: "", when: "daily 23:00", review: true, enabled: true, lastRun: d("2026-12-01T23:00").getTime() };
assert.equal(dueSchedules([s], d("2026-12-05T08:00")).length, 1);
assert.equal(dueSchedules([{ ...s, enabled: false }], d("2026-12-05T08:00")).length, 0);
console.log("schedules ok");
