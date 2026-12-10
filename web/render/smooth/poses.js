(() => {
  const S = window.POSmooth ??= {};
  const seated = new Set(["sit", "type", "wave", "slump", "sip", "stretch", "yawn", "doze", "clapsit", "sitfree", "dozefree"]);
  const motions = {
    walk: t => ({ bob: -1.6 * Math.abs(Math.sin(t)), stride: Math.sin(t) * 3 }),
    type: t => ({ left: Math.sin(t * 2.5) * 1.5, right: Math.cos(t * 2.5) * 1.5 }),
    chat: t => ({ left: 3 + Math.sin(t) * 2, mood: "talk" }),
    think: () => ({ right: 6, tilt: .07 }),
    drink: t => ({ right: 3 + 7 * Math.abs(Math.sin(t / 2)), prop: "cup" }),
    read: () => ({ right: 3, left: 3, prop: "book", tilt: .04 }),
    stretch: t => ({ right: 10 * Math.abs(Math.sin(t / 2)), left: 10 * Math.abs(Math.sin(t / 2)), bob: -2 }),
    yawn: () => ({ mood: "yawn", right: 6 }),
    doze: t => ({ tilt: .16, mood: "sleep", bob: Math.sin(t / 2) * .6 }),
    clap: t => ({ right: 5 + 2 * Math.sin(t * 2), left: 5 + 2 * Math.sin(t * 2) }),
    laugh: t => ({ bob: Math.sin(t * 2) * 1.4, mood: "laugh" }),
    meeting: t => ({ bob: Math.sin(t / 3) * .5 }),
    wave: t => ({ right: 7 + Math.sin(t * 2) * 2 }),
    water: () => ({ right: 4, prop: "cup" }),
    cheer: t => ({ right: 12, left: 12, bob: -3 * Math.abs(Math.sin(t)) }),
    hop: t => ({ bob: -3 * Math.abs(Math.sin(t)) }),
    pat: () => ({ left: 5 }),
    paper: () => ({ left: 3, right: 3, prop: "book" }),
  };
  motions.sip = motions.drink;
  motions.brew = motions.drink;
  motions.dozefree = motions.doze;
  motions.clapsit = motions.clap;
  motions.sipfree = motions.drink;
  const blend = (a, b, t) => a + (b - a) * t;
  S.pose = (anim, time, frame, previous, age, still) => {
    const tick = still ? 0 : anim === "walk" ? frame * Math.PI / 2 + (time % 100) / 100 * Math.PI / 2 : time / 235;
    const motion = { bob: 0, stride: 0, left: 0, right: 0, tilt: 0, mood: "happy", ...motions[anim]?.(tick) };
    const from = motions[previous]?.(tick);
    if (!still && from && age < 140) {
      const t = 1 - (1 - Math.max(0, age) / 140) ** 2;
      for (const key of ["bob", "stride", "left", "right", "tilt"]) motion[key] = blend(from[key] ?? 0, motion[key], t);
    }
    if (still) { motion.bob = 0; motion.stride = 0; }
    return { ...motion, seated: seated.has(anim) };
  };
})();
