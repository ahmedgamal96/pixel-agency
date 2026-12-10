// Browser acceptance test against a disposable office. The harness uses a fake model CLI.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startOffice } from "./office-harness.mjs";
import { officeClient } from "../dist/telegram/api.js";
import { syncActions } from "../dist/telegram/bot.js";

const now = Date.now(), created = now - 86400_000;
const skill = fs.readFileSync(new URL("../templates/agency/skill-template/SKILL.md", import.meta.url), "utf8")
  .replaceAll("skill-id", "social-post").replace(/description: .*/, "description: مراجعة النص قبل نشره على Meta");
const longName = "مريم محمد أحمد المسؤولة عن تخطيط الحملات وإدارة فريق المحتوى كاملاً";
const staff = [
  ["ليلى هاني", "كتابة محتوى", "المحتوى"],
  ["يوسف علي", "متابعة الحسابات", "المتابعة"],
  ["عمر سمير", "مراجعة المحتوى", "المحتوى"],
  ["ندى حسين", "تنسيق المواعيد", "العمليات"],
];
const off = await startOffice({
  config: { locale: "ar", maxEmployees: 12, name: "Double Business" },
  employees: { founder: 'founder: true\nrole: المؤسس\ndepartment: الإدارة\n' },
  files: {
    "office/company/skills/social-post/SKILL.md": skill,
    "employees/planner/agent.md": `---
name: ${longName}
role: تخطيط الحملات
department: الإعلانات
color: #8873a5
model: gpt-5
---
تخطيط الحملات.
`,
    "data/exams.json": JSON.stringify({ next: 2, runs: [], results: [{ id: 1, employee: "founder", skill: "social-post", score: 92, passed: true, ts: now, cases: [] }], regressions: [] }),
    "data/actions.json": JSON.stringify({ next: 3, actions: [
      { id: 1, by: "founder", capability: "manual", kind: "manual", summary: "راجع مسودة محتوى ديسمبر", preview: { text: "مسودة محتوى تجريبية للمراجعة الداخلية.", images: [] }, payload: {}, status: "pending", created: now, tries: 0, approvalRef: "draft-1" },
      { id: 2, by: "founder", capability: "manual", kind: "manual", summary: "راجع خطة الحملة", preview: { text: "خطة تجريبية.", images: [] }, payload: {}, status: "pending", created, tries: 0, approvalRef: "draft-2" },
    ] }),
    "data/schedules.json": JSON.stringify([{ id: "test-run", owner: "founder", title: "مراجعة أسبوعية للمحتوى", detail: "راجع خطة المحتوى", when: "weekly thu 11:00", review: true, enabled: true, lastRun: now }]),
  },
});
const base = new URL(off.api).origin;
const failures = [];
const out = process.env.PIXEL_SCREENSHOTS === "1";
const directories = { admin: "admin/screenshots", office: "web/render/smooth/screenshots" };
if (out) for (const dir of Object.values(directories)) fs.mkdirSync(dir, { recursive: true });
let browser;
try {
  assert.equal((await fetch(base + "/admin/team")).status, 200);
  assert.equal((await fetch(base + "/api/offices/main", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Double Business" }) })).status, 200);
  assert.equal((await fetch(off.O + "/actions")).status, 403);
  for (const origin of [undefined, "https://example.org"]) {
    const res = await fetch(base + "/api/admin/session", { method: "POST", headers: { "x-pixel-admin": "1", ...(origin ? { origin } : {}) } });
    assert.equal(res.status, 403);
  }
  const valid = await fetch(base + "/api/admin/session", { method: "POST", headers: { origin: base, "x-pixel-admin": "1" } });
  assert.equal(valid.status, 200);
  const cookie = valid.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.equal((await fetch(off.O + "/actions", { headers: { cookie, "sec-fetch-site": "cross-site" } })).status, 403);
  assert.equal((await fetch(off.O + "/actions/1/approve", { method: "POST", headers: { origin: base, cookie, "content-type": "application/json" }, body: JSON.stringify({ ref: "stale" }) })).status, 409);
  const proposed = await off.call("founder", "propose_team", { reason: "تنفيذ خطة المحتوى", hires: staff.map(([name, role, department]) => ({ name: name.slice(0, 39), role, department, prompt: `مسؤول عن ${role}`, model: "gpt-5" })) });
  assert.equal(proposed.isError, false, proposed.text);
  const group = (await off.get("/org/proposals"))[0].group;

  const review = await (await off.post("/board/tasks", { owner: "founder", title: "مراجعة تقرير الأداء", detail: "نتيجة المراجعة النهائية.", review: true })).json();
  assert.equal((await off.put(`/board/tasks/${review.id}`, { status: "review" })).status, 200);
  const previous = await (await off.post("/board/tasks", { owner: "founder", title: "تقرير الأسبوع", review: true })).json();
  await off.put(`/board/tasks/${previous.id}`, { status: "review" });
  await off.put(`/board/tasks/${previous.id}`, { status: "done" });

  browser = await chromium.launch({ channel: process.env.PIXEL_CHROME_CHANNEL || "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar-EG", reducedMotion: "reduce" });
  const page = await context.newPage();
  const watch = p => p.on("pageerror", error => failures.push(error.message));
  const snapshot = async (p, dir, name) => {
    await p.evaluate(() => document.fonts.ready);
    if (out) await p.screenshot({ path: path.join(directories[dir], name + ".png"), fullPage: dir === "admin", animations: "disabled" });
  };
  context.setDefaultTimeout(10000);
  watch(page);
  await context.route("https://fonts.googleapis.com/**", route => route.abort());
  await page.goto(base + "/admin");
  await page.getByRole("navigation", { name: "أقسام لوحة التحكم" }).waitFor();
  assert.equal(await page.getByRole("navigation").getByRole("link").count(), 8);
  assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
  await page.getByText("متصل", { exact: true }).waitFor();
  await page.getByRole("button", { name: "عدّل الهدف" }).click();
  await page.getByRole("textbox", { name: "هدف الشركة" }).fill("إنتاج محتوى وإدارة حملات Double Business لزيادة طلبات العملاء.");
  await page.getByRole("button", { name: "احفظ الهدف" }).click();
  await page.getByRole("heading", { name: /زيادة طلبات العملاء/ }).waitFor();
  assert.match((await off.get("/company/goal")).text, /Double Business/);

  const live = await context.newPage();
  watch(live);
  await live.goto(base + "/?office=main");
  await live.locator(".smooth-office").waitFor();
  await live.evaluate(() => {
    window.observedEntry = false;
    const apply = Office.prototype.setEmployees;
    Office.prototype.setEmployees = function (list, entering) {
      apply.call(this, list, entering);
      if (this.emps.some(e => e.entering && e.path.length)) window.observedEntry = true;
    };
  });
  await page.getByRole("navigation").getByRole("link", { name: /الموافقات/ }).click();
  const team = page.locator("article").filter({ hasText: /اقتراح فريق/ });
  await team.getByRole("button", { name: "وافق", exact: true }).click();
  await live.waitForFunction(() => window.observedEntry === true);
  assert.equal((await off.get("/org/proposals")).filter(x => x.group === group && x.status === "approved").length, staff.length);
  const writer = (await off.get("/employees")).find(e => e.role === "كتابة محتوى");

  const botOffice = officeClient(base, "main", off.approvalHeaders.authorization.split(" ")[1]);
  const chat = [];
  const bot = { office: botOffice, state: {}, tg: {
    async send(text, buttons, replyTo) { chat.push({ text, buttons, replyTo }); return { message_id: chat.length }; },
  } };
  const sync = async () => syncActions(bot, await botOffice.actions(), await botOffice.employees(), await botOffice.capabilities());
  await sync();
  const proposedCard = chat.findIndex(c => c.buttons?.some(b => b.data === "xa:1:draft-1")) + 1;
  assert.ok(proposedCard > 0, "Telegram builds the pending approval card");
  await page.goto(base + "/admin/approvals");
  await page.getByRole("heading", { name: "راجع مسودة محتوى ديسمبر" }).waitFor();
  await snapshot(page, "admin", "approvals");
  await page.locator("article").filter({ hasText: "راجع مسودة محتوى ديسمبر" }).getByRole("button", { name: "وافق", exact: true }).click();
  await page.waitForFunction(async () => (await (await fetch("/api/offices/main/actions")).json()).find(a => a.id === 1)?.status === "done");
  await sync();
  assert.ok(chat.some(c => c.replyTo === proposedCard && /الطلب #1 اتنفذ/.test(c.text)), "Telegram replies on the same card after the dashboard decides");
  const fromBot = await fetch(off.O + "/actions/1/approve", { method: "POST", headers: off.approvalHeaders });
  assert.equal(fromBot.status, 409, "the Telegram credential sees the same decided action");
  const race = page.locator("article").filter({ hasText: "راجع خطة الحملة" });
  await page.route("**/api/offices/main/actions/2/approve", async route => {
    assert.equal((await off.post("/actions/2/reject", { note: "Reviewed elsewhere" })).status, 200);
    await route.continue();
  });
  await race.getByRole("button", { name: "وافق", exact: true }).click();
  await page.getByText("اتقرر خلاص", { exact: true }).waitFor();
  assert.equal((await off.get("/actions")).find(a => a.id === 2).status, "rejected");

  await page.getByRole("link", { name: "المواعيد", exact: true }).click();
  await page.getByRole("button", { name: "أضف موعد" }).click();
  await page.getByRole("textbox", { name: "اسم المهمة" }).fill("تجهيز التقرير");
  await page.getByRole("textbox", { name: "التكرار" }).fill("monthly 10:00");
  await page.getByRole("button", { name: "احفظ", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: /bad "when"/ }).waitFor();
  await page.getByRole("textbox", { name: "التكرار" }).fill("weekly sun 10:00");
  await page.getByRole("button", { name: "احفظ", exact: true }).click();
  await page.getByRole("cell", { name: "تجهيز التقرير" }).waitFor();
  await snapshot(page, "admin", "schedules");

  await page.goto(base + "/admin/team");
  await page.getByRole("heading", { name: "ليلى هاني" }).waitFor();
  await page.getByLabel("القسم", { exact: true }).selectOption("المحتوى");
  assert.equal(await page.locator(".employee-card").count(), 2);
  await page.getByLabel("القسم", { exact: true }).selectOption("");
  const card = page.locator(".employee-card").filter({ hasText: longName });
  await card.waitFor();
  assert.equal(await card.locator("h2 bdi").getAttribute("title"), longName);
  assert.equal(await card.evaluate(el => el.scrollWidth <= el.clientWidth), true, "legacy name and model fit in the card");
  await snapshot(page, "admin", "team");
  await page.goto(base + "/admin/team/" + writer.id);
  await page.getByRole("heading", { name: "ليلى هاني" }).waitFor();
  await snapshot(page, "admin", "employee");
  await page.getByRole("link", { name: "اطلب تعديل من المؤسس" }).click();
  await page.waitForFunction(() => document.getElementById("chatInput").value.includes("اقترح التغيير"));
  await page.getByRole("link", { name: "لوحة التحكم", exact: true }).click();
  await page.waitForURL(/\/admin\/team\/founder/);

  await page.goto(base + "/admin/skills");
  await page.getByRole("cell", { name: /social-post/ }).waitFor();
  await snapshot(page, "admin", "skills");
  await page.getByRole("link", { name: "افتح", exact: true }).click();
  await page.getByText("الفحص سليم", { exact: true }).waitFor();
  await snapshot(page, "admin", "skill-editor");
  const rubric = page.getByRole("textbox", { name: "معايير الجودة", exact: true });
  const original = await rubric.inputValue();
  await rubric.fill("broken");
  await page.getByText("معايير الجودة: broken", { exact: true }).waitFor();
  await rubric.fill(original);
  await page.getByText("الفحص سليم", { exact: true }).waitFor();
  await page.getByRole("textbox", { name: "سبب التغيير" }).fill("تحديث أمثلة المهمة");
  await page.getByRole("button", { name: "ابعت للموافقة" }).click();
  await page.getByRole("link", { name: /مستني الموافقة/ }).waitFor();
  assert.ok((await off.get("/org/proposals")).some(p => p.kind === "skill" && p.status === "pending"));

  await page.goto(base + "/admin/skills?tab=development");
  await page.getByRole("heading", { name: "مصادر GitHub الموثوقة" }).waitFor();
  await page.getByText("anthropics/skills", { exact: true }).waitFor();
  await page.getByRole("link", { name: "العملاء", exact: true }).click();
  await page.getByText("اربط مجلد Active Clients علشان تبدأ.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "اربط مجلد العملاء" }).click();
  await page.getByRole("textbox", { name: "مسار المجلد" }).fill("/missing/pixel-office-test");
  await page.getByRole("button", { name: "احفظ الربط" }).click();
  await page.getByRole("alert").waitFor();
  await page.goto(base + "/admin/tools");
  await page.getByText("ناقصه صلاحية").first().waitFor();
  await page.getByRole("button", { name: "افحص الربط" }).click();
  await page.getByText("المكتب محتاج إعداد حساب Meta خاص بيه.").waitFor();
  await snapshot(page, "admin", "tools");
  await page.goto(base + "/admin/quality");
  await page.getByRole("img", { name: /آخر 4 أسابيع/ }).waitFor();
  await snapshot(page, "admin", "quality");
  await page.route("**/quality?days=30", route => route.fulfill({ status: 404, json: { error: "Not found" } }));
  await page.reload();
  await page.getByText("تحتاج مرحلة الجودة", { exact: true }).waitFor();
  await page.unroute("**/quality?days=30");
  await page.goto(base + "/admin");
  await page.getByRole("heading", { name: /زيادة طلبات العملاء/ }).waitFor();
  await page.frameLocator(".office-preview").locator("canvas[data-ready=true]").waitFor();
  await snapshot(page, "admin", "home");
  await page.getByRole("button", { name: "الوضع الداكن" }).click();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await page.frameLocator(".office-preview").locator("canvas[data-ready=true]").waitFor();
  await snapshot(page, "admin", "home-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "/admin/team");
  await page.getByRole("heading", { name: "الفريق", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "RTL has no horizontal overflow on mobile");
  await snapshot(page, "admin", "team-mobile");

  const selectStyle = async style => {
    await live.locator("#btnSettings").click();
    await live.locator("#settingsTabs [data-tab=office]").click();
    await live.locator("#setRenderStyle").selectOption(style, { force: true });
    await live.waitForFunction(expected => office.renderStyle === expected, style);
    assert.equal((await off.get("/render-style")).style, style);
    await live.locator("#settingsClose").click();
  };
  await selectStyle("pixel");
  await snapshot(live, "office", "pixel-reference");
  await selectStyle("smooth");
  await live.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  for (const theme of ["default", "football", "fashion", "gothic", "music", "travel", "dream", "cheese"]) {
    await live.evaluate(theme => office.setTheme(theme), theme);
    await live.waitForFunction(theme => office.theme === theme && office.labelEls.size > 0, theme);
    await live.waitForTimeout(240);
    await snapshot(live, "office", theme);
  }
  assert.deepEqual(failures, [], "no uncaught errors in the dashboard, mini office or live office");
  console.log("Phase 6 browser acceptance OK · eight sections, goal, hires, approvals, skill lint, schedule validation, theme and pixel/smooth");
} finally {
  await browser?.close();
  await off.stop();
}
