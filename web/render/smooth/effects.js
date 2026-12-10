(() => {
  const S = window.POSmooth;
  const { box, line, ellipse } = S.shape;
  S.effect = (office, event) => {
    const kinds = ["exam_result", "action_done", "task_status"];
    if (!kinds.includes(event?.kind)) return;
    if (event.kind === "action_done" && event.data?.action !== "meta.publish") return;
    if (event.kind === "task_status" && !["done"].includes(event.data?.status ?? event.data?.to)) return;
    const employee = event.emp ?? office.visualTasks?.get(event.task)?.owner;
    office.smoothEffects ??= [];
    office.smoothEffects.push({ kind: event.kind, employee, start: performance.now(), score: event.data?.score });
  };
  S.effects = (g, o, time, c, still) => {
    const all = (o.smoothEffects ?? []).filter(fx => time - fx.start < (fx.kind === "exam_result" ? 4500 : 1250));
    o.smoothEffects = all;
    for (const fx of all) {
      if (fx.kind === "exam_result") continue;
      const e = o.emps.find(e => e.id === fx.employee);
      if (!e) continue;
      const progress = still ? 0 : Math.max(0, time - fx.start) / 1250;
      const p = 1 - (1 - progress) ** 2;
      g.save();
      g.globalAlpha = still ? 1 : Math.min(1, (1 - progress) * 3);
      if (fx.kind === "action_done") {
        const x = e.x + 16 + (LW * .64 - e.x - 16) * p;
        const y = e.y - 4 + (38 - e.y) * p - Math.sin(Math.PI * p) * 38;
        box(g, x - 12, y - 8, 24, 17, 4, c.surface);
        line(g, [[x - 7, y - 2], [x + 7, y - 2]], c.accent, 1.5);
        line(g, [[x - 7, y + 3], [x + 3, y + 3]], c.textMuted, 1);
      } else {
        const y = e.y - 16 - 20 * p;
        ellipse(g, e.x + 36, y, 9, 9, c.accentSoft);
        line(g, [[e.x + 32, y], [e.x + 35, y + 3], [e.x + 40, y - 3]], c.success, 2);
      }
      g.restore();
    }
    if (!still) for (const [i, p] of o.particles.entries()) {
      g.save(); g.translate(p.x, p.y); g.rotate(p.rot); g.globalAlpha = Math.min(1, p.life);
      const colors = Object.values(window.POSmoothTokens.status);
      box(g, -p.w / 2, -p.h / 2, p.w, p.h, 1.4, colors[i % colors.length]);
      g.restore();
    }
  };
})();
