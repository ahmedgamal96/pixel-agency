(() => {
  const S = window.POSmooth;
  const { box } = S.shape;
  const transitions = new WeakMap();
  const layers = new WeakMap();

  function layout(o, dark, c) {
    const dpr = Math.max(1, Math.min(3, (window.devicePixelRatio || 1) * o.scale));
    const previous = layers.get(o);
    if (previous?.scene === o.scene && previous.dark === dark && previous.dpr === dpr) return previous;
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(LW * dpr); canvas.height = Math.ceil(LH * dpr);
    const ctx = canvas.getContext("2d"); ctx.scale(dpr, dpr);
    S.world(ctx, o, c, dark);
    const furniture = o.scene.items.filter(it => !["desk", "rug"].includes(it.type) && !POLayout.isWall(it));
    const next = { scene: o.scene, canvas, dark, dpr, furniture };
    layers.set(o, next);
    return next;
  }
  function drawFrame({ t, office: o, employees }) {
    const g = o.ctx;
    const pref = o.smoothTheme ?? document.documentElement?.dataset?.theme;
    const dark = pref === "dark" || (pref !== "light" && !!THEMES[o.theme]?.dark);
    const c = window.POSmoothTokens.color[dark ? "dark" : "light"];
    const still = REDUCED_MOTION.matches;
    const cached = layout(o, dark, c);
    g.save();
    g.setTransform(o.canvas.width / LW, 0, 0, o.canvas.height / LH, 0, 0);
    g.drawImage(cached.canvas, 0, 0, LW, LH);
    const entries = [];
    const faded = (id, fn) => {
      if (!o.editing || o.editorDim !== id) return fn;
      return () => { g.save(); g.globalAlpha = .32; fn(); g.restore(); };
    };
    for (const it of cached.furniture) {
      entries.push({ y: (it.ty + 1 + (POLayout.TYPES[it.type]?.sort ?? 0)) * TILE, paint: faded(it.id, () => S.furniture(g, it, o.theme)) });
    }
    const atDesk = new Map(employees.filter(e => e.seat.desk && o.atSeat(e)).map(e => [e.seat.desk, e]));
    for (const desk of o.scene.build.desks) {
      entries.push({ y: desk.ty * TILE + 5, paint: faded(desk.id, () => S.furniture(g, { ...desk, type: "chair" }, o.theme)) });
      entries.push({ y: desk.ty * TILE + 53, paint: faded(desk.id, () => S.desk(g, desk, atDesk.get(desk.id), t, o.theme)) });
    }
    const tasks = o.visualTasks;
    const state = employees.map(e => {
      const task = tasks?.get(e.task) ?? o.visualByOwner?.get(e.id);
      const at = o.atSeat(e), blocked = o.visualBlocked?.has(e.id);
      const lv = o.lifeVis(e, t);
      let move = transitions.get(e);
      if (move?.anim !== e.anim) {
        move = { anim: e.anim, previous: move?.anim, start: t };
        transitions.set(e, move);
      }
      entries.push({ y: e.y + (at ? 26 : 31), paint: () => {
        S.ring(g, e, task, e.id === o.selected || e.id === o.hovered, dark, blocked);
        S.drawPerson(g, e.look, e.anim, e.dir, Math.floor(e.walkDist / 9) % 4, e.x, e.y + (at ? 5 : -15) + lv.lift, 1, e.color, t + e.seed, { previous: move.previous, age: t - move.start, still, laugh: lv.laugh });
      } });
      return { e, task, at, blocked };
    });
    entries.sort((a, b) => a.y - b.y);
    for (const item of entries) item.paint();
    for (const { e, task, at, blocked } of state) S.overlay(g, e, task, o, c, dark, t, at, blocked);
    S.effects(g, o, t, c, still);
    if (o.editing && o.editorDraw) o.editorDraw(g, t);
    if (o.offline || o.evt?.kind === "blackout") box(g, 0, 0, LW, LH, 1, o.offline ? "rgba(10,12,20,.45)" : "rgba(10,12,20,.52)");
    g.restore();
  }
  S.renderer = {
    name: "smooth",
    init(office) { office.ctx.imageSmoothingEnabled = true; },
    buildStatic: layout,
    drawFrame,
    drawPerson: S.drawPerson,
    hit(office, event) { return office.hitTest(event); },
  };
  const portraits = new Map();
  S.portrait = (employee, scale = 3, full = false, dir = "down", anim = "stand", frame = 0) => {
    const key = JSON.stringify([employee.look, employee.color, scale, full, dir, anim, frame]);
    if (portraits.has(key)) return portraits.get(key);
    const canvas = document.createElement("canvas");
    canvas.width = 34 * scale; canvas.height = (full ? 57 : 28) * scale;
    S.drawPerson(canvas.getContext("2d"), employee.look, anim, dir, frame, scale, 11 * scale, scale, employee.color, 800);
    const value = canvas.toDataURL();
    if (portraits.size > 250) portraits.delete(portraits.keys().next().value);
    portraits.set(key, value);
    return value;
  };
})();
