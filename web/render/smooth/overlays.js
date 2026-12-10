(() => {
  const S = window.POSmooth;
  const { box, ellipse } = S.shape;
  const strings = {
    ar: { working: "شغّال", approval: "مستني موافقة", limit: "الليمت يرجع", blocked: "واقف", trainee: "متدرّب", brief: "فهم المطلوب", plan: "خطة", work: "تنفيذ", self_check: "مراجعة ذاتية", ready: "جاهز للمراجعة", exam: "امتحان", switched: "موديل احتياطي" },
    en: { working: "Working", approval: "Awaiting approval", limit: "Limit resets", blocked: "Blocked", trainee: "Trainee", brief: "Brief", plan: "Plan", work: "Doing", self_check: "Self-check", ready: "Ready for review", exam: "Exam", switched: "Fallback" },
    tr: { working: "Çalışıyor", approval: "Onay bekliyor", limit: "Limit yenilenir", blocked: "Engellendi", trainee: "Stajyer", brief: "Özet", plan: "Plan", work: "Çalışma", self_check: "Öz denetim", ready: "İncelemeye hazır", exam: "Sınav", switched: "Yedek model" },
  };
  const copy = () => strings[window.PO?.locale] ?? strings.en;
  const clock = new Intl.DateTimeFormat("ar-EG-u-nu-latn", { timeZone: "Africa/Cairo", hour: "numeric", minute: "2-digit" });
  const font = size => `500 ${size}px "IBM Plex Sans Arabic", system-ui, sans-serif`;
  const displayModel = e => /codex|gpt/i.test(e.model ?? e.engine) ? "Codex" :
    /claude|sonnet|haiku|opus/i.test(e.model ?? e.engine) ? "Claude" :
    /gemini/i.test(e.model ?? e.engine) ? "Gemini" : e.model || e.engine || "";
  function status(e, task, blocked) {
    if ((task?.limitWaitUntil ?? 0) > Date.now()) return "limit";
    if (task?.status === "review" || ["waiting", "waiting_input"].includes(e.status)) return "approval";
    if (blocked || ["sick", "error"].includes(e.status)) return "blocked";
    if (e.trainee || task?.exam) return "trainee";
    if (e.status === "working") return "working";
    return "idle";
  }
  function inkFor(key, dark) { return window.POSmoothTokens.statusInk[dark ? "dark" : "light"][key]; }
  function tintFor(key, c, dark) { return dark ? c.surfaceMuted : window.POSmoothTokens.statusSoft[key]; }
  S.status = status;
  S.ring = (g, e, task, selected, dark, blocked) => {
    const tone = status(e, task, blocked);
    if (tone === "idle" && !selected) return;
    const color = inkFor(tone, dark);
    g.strokeStyle = color; g.lineWidth = selected ? 2.7 : 1.6;
    g.beginPath(); g.ellipse(e.x + 16, e.y + 30, 14, 4.3, 0, 0, Math.PI * 2); g.stroke();
  };
  function badge(g, text, x, y, tint, ink, size = 11) {
    g.font = font(size);
    const width = Math.min(149, g.measureText(text).width + 16);
    box(g, x - width / 2, y, width, size + 8, 8, tint);
    g.fillStyle = ink; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText(text, x, y + (size + 8) / 2 + 1, width - 12);
    return width;
  }
  S.overlay = (g, e, task, o, c, dark, time, atDesk, blocked) => {
    const x = e.x + 16, words = copy(), tone = status(e, task, blocked);
    const tagY = e.y + (atDesk ? 56 : 30);
    const model = displayModel({ ...e, model: task?.model ?? e.model });
    const switched = !!(task?.switches || (e.primaryModel && e.model && e.primaryModel !== e.model));
    const name = String(e.name || "");
    let displayName = name;
    const cap = 65;
    g.font = font(10);
    const modelText = e.trainee && !model ? words.trainee : model;
    const m = modelText ? Math.min(49, g.measureText(modelText + (switched ? " ↪" : "")).width + 9) : 0;
    if (g.measureText(name).width > cap) {
      const chars = [...name];
      do { chars.pop(); } while (chars.length && g.measureText(chars.join("") + "…").width > cap);
      displayName = chars.join("") + "…";
    }
    const n = g.measureText(displayName).width;
    const w = n + m + (m ? 13 : 10);
    const start = Math.max(1, Math.min(LW - w - 1, x - w / 2));
    box(g, start, tagY, w, 15, 8, c.surface);
    g.textBaseline = "middle"; g.textAlign = "center"; g.fillStyle = c.text;
    g.fillText(displayName, start + w - n / 2 - 5, tagY + 8);
    if (m) {
      box(g, start + 2, tagY + 2, m, 11, 6, model === "Codex" ? c.codex : c.accent);
      g.fillStyle = dark ? c.bg : c.surface; g.font = font(8);
      g.fillText(modelText + (switched ? " ↪" : ""), start + m / 2 + 2, tagY + 8, m - 3);
    }
    let bubble = "";
    if (tone === "limit") bubble = `${words.limit} ${clock.format(task.limitWaitUntil)}`;
    else if (task?.exam) bubble = words.exam;
    else if (tone === "approval" || tone === "blocked") bubble = words[tone];
    else if (task?.stage && task.status === "doing") bubble = words[task.stage];
    else if (e.trainee) bubble = words.trainee;
    if (e.bubble?.text && !bubble) bubble = e.bubble.text;
    const effect = o.smoothEffects?.find(fx => fx.employee === e.id && fx.kind === "exam_result" && time - fx.start <= 4500);
    if (effect) bubble = `${words.exam} · ${effect.score}%`;
    if (bubble) {
      const y = Math.max(53, e.y - (atDesk ? 29 : 38));
      const w = badge(g, bubble, x, y, tintFor(tone, c, dark), inkFor(tone, dark), 10);
      ellipse(g, x + w / 2 - 5, y + 9, 1.7, 1.7, inkFor(tone, dark));
    }
    const label = o.labelEls.get(e.id);
    const title = [name, model, switched && words.switched, bubble].filter(Boolean).join(" · ");
    if (label && label.title !== title) label.title = title;
  };
})();
