// Recurring board tasks. A schedule says who does what and when, in the Mac's local time (Africa/Cairo):
//   "daily HH:MM", "weekdays HH:MM" (Sun–Thu, the Egyptian work week), "weekly <sat|sun|mon|tue|wed|thu|fri> HH:MM".
// Pure: the office tick (index.ts) brings the clock and keeps the list in schedules.json.

export interface Schedule {
  id: string;
  owner: string;      // employee id
  title: string;
  detail: string;
  when: string;
  review: boolean;    // the task waits for the boss's approval before it counts as done
  lastRun?: number;
  enabled: boolean;
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const LOADED_AT = Date.now(); // a schedule that never ran counts from when the office started, so it does not fire at once

export function parseWhen(when: string): { days: number[]; hour: number; minute: number } | null {
  const m = /^\s*(daily|weekdays|weekly\s+([a-z]{3}))\s+(\d{1,2}):(\d{2})\s*$/i.exec(when ?? "");
  if (!m) return null;
  const hour = Number(m[3]), minute = Number(m[4]);
  if (hour > 23 || minute > 59) return null;
  const kind = m[1].toLowerCase();
  if (kind === "daily") return { days: [0, 1, 2, 3, 4, 5, 6], hour, minute };
  if (kind === "weekdays") return { days: [0, 1, 2, 3, 4], hour, minute };
  const day = DAYS.indexOf(m[2].toLowerCase());
  return day < 0 ? null : { days: [day], hour, minute };
}

// The first run strictly after `after`.
export function nextRun(when: string, after: Date): Date | null {
  const p = parseWhen(when);
  if (!p) return null;
  for (let i = 0; i <= 7; i++) {
    const c = new Date(after.getFullYear(), after.getMonth(), after.getDate() + i, p.hour, p.minute, 0, 0);
    if (c.getTime() > after.getTime() && p.days.includes(c.getDay())) return c;
  }
  return null;
}

// Enabled schedules whose next run since the last one has come. Runs missed while the Mac slept count once.
export function dueSchedules(list: Schedule[], now: Date, loadedAt = LOADED_AT): Schedule[] {
  return list.filter((s) => {
    if (!s.enabled) return false;
    const next = nextRun(s.when, new Date(s.lastRun ?? loadedAt));
    return !!next && next.getTime() <= now.getTime();
  });
}
