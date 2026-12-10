(() => {
  const S = window.POSmooth ??= {};
  const ellipse = (g, x, y, rx, ry, color) => {
    g.fillStyle = color;
    g.beginPath();
    g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    g.fill();
  };
  const box = (g, x, y, w, h, radius, color) => {
    g.fillStyle = color;
    g.beginPath();
    g.roundRect(x, y, w, h, Math.min(radius, w / 2, h / 2));
    g.fill();
  };
  const line = (g, points, color, width = 1.5) => {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.lineCap = "round";
    g.lineJoin = "round";
    g.beginPath();
    g.moveTo(points[0][0], points[0][1]);
    for (const [x, y] of points.slice(1)) g.lineTo(x, y);
    g.stroke();
  };
  const choice = (list, value, fallback) => list.includes(value) ? value : fallback;
  const color = (value, fallback) => /^#[0-9a-f]{6}$/i.test(value ?? "") ? value : fallback;
  const styles = {
    hairStyle: ["short", "buzz", "sidepart", "spiky", "curly", "mohawk", "afro", "bald", "balding", "long", "bob", "bun", "ponytail", "braid"],
    beard: ["none", "stubble", "mustache", "goatee", "chin", "full", "long"],
    accessory: ["none", "headphones", "headset"],
    glasses: ["none", "square", "round", "sun"],
    hat: ["none", "cap", "beanie", "cowboy", "fedora", "bucket", "beret", "bandana", "hood"],
    topStyle: ["tshirt", "tank", "crop", "polo", "shirt", "sweater", "hoodie", "suit", "dress", "blazer"],
    bottomStyle: ["pants", "cargo", "joggers", "shorts", "bermuda", "skirt", "longskirt"],
    shoes: ["dark", "sneakers", "hightops", "boots", "loafers", "sandals", "heels"],
    body: ["slim", "normal", "muscular", "heavy"],
  };
  const shoeDefaults = { dark: "#26222a", sneakers: "#f2f2f2", hightops: "#c0392b", boots: "#5a3a22", loafers: "#5a3a22", sandals: "#c9a074", heels: "#1c1a20" };
  function lookOf(raw = {}, tint) {
    const parts = {};
    for (const [key, list] of Object.entries(styles)) parts[key] = choice(list, raw[key], key === "body" ? "normal" : list[0]);
    return { ...parts, skin: color(raw.skin, "#efc3a0"), hair: color(raw.hair, "#453228"), top: color(raw.top, color(tint, "#408576")), bottom: color(raw.bottom, "#374357"),
      eyes: color(raw.eyes ?? raw.eye, "#34333b"), shoe: color(raw.shoeColor, shoeDefaults[parts.shoes]), hatColor: color(raw.hatColor, "#455b69"),
      blazer: color(raw.blazer, "#324157"), tie: color(raw.tie, "#e5ad70") };
  }
  function hairBack(g, l) {
    if (["long", "bob", "braid", "ponytail"].includes(l.hairStyle)) {
      const long = l.hairStyle !== "bob";
      box(g, -11, -9, 22, long ? 27 : 23, 7, l.hair);
      if (l.hairStyle === "braid") for (let i = 0; i < 4; i++) ellipse(g, 10, 8 + i * 3, 2.6, 3, l.hair);
      if (l.hairStyle === "ponytail") ellipse(g, 10, 5, 4, 11, l.hair);
    } else if (l.hairStyle === "bun") ellipse(g, 4, -13, 6, 5, l.hair);
  }
  function hairFront(g, l, facing, offset) {
    if (l.hairStyle === "bald") return;
    if (facing === "up") { ellipse(g, 0, -2, 10, 11, l.hair); return; }
    if (l.hairStyle === "balding") {
      ellipse(g, -9, 0, 2.4, 5, l.hair); ellipse(g, 9, 0, 2.4, 5, l.hair); return;
    }
    if (l.hairStyle === "curly" || l.hairStyle === "afro") {
      const size = l.hairStyle === "afro" ? 5.4 : 3.5;
      for (let i = 0; i < 6; i++) ellipse(g, -8 + i * 3.2, -7 - Math.sin(i / 5 * Math.PI) * 3, size, size, l.hair);
      return;
    }
    if (l.hairStyle === "mohawk") { box(g, -2.5, -15, 5, 12, 2, l.hair); return; }
    if (l.hairStyle === "spiky") {
      for (let i = 0; i < 4; i++) line(g, [[-8 + 5 * i, -6], [-10 + 5 * i, -12 - i % 2]], l.hair, 4);
    }
    ellipse(g, offset * -.4, l.hairStyle === "buzz" ? -7 : -8, 10, l.hairStyle === "buzz" ? 4 : 6, l.hair);
    if (l.hairStyle === "sidepart") ellipse(g, -3, -5, 6, 3.2, l.hair);
  }
  function head(g, l, pose, dir, dt) {
    const offset = dir === "left" ? -3.2 : dir === "right" ? 3.2 : 0;
    g.save();
    g.rotate(pose.tilt);
    hairBack(g, l);
    ellipse(g, 0, 0, 9.7, 10.4, l.skin);
    if (dir !== "up") {
      ellipse(g, -9, 2, 2, 2.7, l.skin); ellipse(g, 9, 2, 2, 2.7, l.skin);
      const blink = dt % 5100 > 4960 || pose.mood === "sleep" || pose.mood === "laugh";
      const eyes = offset ? [offset * 1.65] : [-3.45, 3.45];
      for (const x of eyes) {
        if (blink) line(g, [[x - 1.3, 1], [x + 1.3, 1]], l.eyes, 1);
        else ellipse(g, x, 1, 1.05, 1.25, l.eyes);
      }
      if (l.beard !== "none") {
        g.globalAlpha = l.beard === "stubble" ? .38 : 1;
        if (l.beard === "mustache") box(g, offset - 3.8, 4, 7.6, 1.5, .7, l.hair);
        else if (l.beard === "goatee") ellipse(g, offset, 7.5, 2.5, 2.8, l.hair);
        else ellipse(g, offset, 7, l.beard === "long" ? 6.3 : 6, l.beard === "long" ? 6.7 : 3.8, l.hair);
        g.globalAlpha = 1;
      }
      if (["yawn", "talk", "laugh"].includes(pose.mood)) ellipse(g, offset, 5.5, 2.1, pose.mood === "yawn" ? 2.5 : 1.25, "#793e37");
      else line(g, [[offset - 2.2, 5.3], [offset, 6.5], [offset + 2.2, 5.3]], "#8b5244", 1);
      if (l.glasses !== "none") {
        for (const x of eyes) {
          if (l.glasses === "sun") box(g, x - 2.7, -1.2, 5.4, 4.5, 1.1, "#364350");
          else {
            g.strokeStyle = "#35404d"; g.lineWidth = 1; g.beginPath();
            g.roundRect(x - 2.8, -1.4, 5.6, 4.7, l.glasses === "round" ? 2.2 : .5); g.stroke();
          }
        }
        if (!offset) line(g, [[-1.2, 0], [1.2, 0]], "#35404d", 1);
      }
    }
    hairFront(g, l, dir, offset);
    if (l.hat !== "none") {
      if (l.hat === "bandana") box(g, -10, -7, 20, 4, 1, l.hatColor);
      else {
        const crown = l.hat === "beret" ? 7 : l.hat === "cowboy" || l.hat === "hood" ? 12 : 9;
        box(g, -9.5, -crown - 4, 19, crown, l.hat === "fedora" ? 3 : 6, l.hatColor);
        if (["cap", "cowboy", "fedora", "bucket"].includes(l.hat)) box(g, -12 + offset / 2, -6.5, l.hat === "cap" ? 22 : 24, 3, 1.5, l.hatColor);
      }
    }
    if (l.accessory !== "none") {
      g.strokeStyle = "#374457"; g.lineWidth = 2; g.beginPath(); g.ellipse(0, -2, 10.5, 10.8, 0, Math.PI, Math.PI * 2); g.stroke();
      box(g, -12.5, -1, 4, 7, 2, "#374457"); box(g, 8.5, -1, 4, 7, 2, "#374457");
      if (l.accessory === "headset") line(g, [[10, 4], [8, 7.7], [4.5, 7.7]], "#374457", 1.3);
    }
    g.restore();
  }
  function outfit(g, l, p, dir) {
    const width = { slim: 15, normal: 18, muscular: 21, heavy: 23 }[l.body];
    const legs = p.seated ? 6 : 11;
    const knee = l.bottomStyle === "shorts" ? 4 : l.bottomStyle === "bermuda" ? 7 : legs;
    const coat = l.topStyle === "blazer" ? l.blazer : l.top;
    for (const side of [-1, 1]) {
      const x = side * 4.6 + p.stride * side;
      if (knee < legs) box(g, x - 2.6, 31 + knee, 5.2, legs - knee + 1, 2, l.skin);
      box(g, x - 3.2, 31, 6.4, knee, 2.8, l.topStyle === "suit" ? coat : l.bottom);
      const tall = l.shoes === "boots" || l.shoes === "hightops";
      box(g, x - 3.8 + (dir === "left" ? -1 : dir === "right" ? 1 : 0), 30 + legs - (tall ? 3 : 0), 7.6, tall ? 7 : l.shoes === "heels" ? 3.1 : 4, 1.8, l.shoe);
      if (l.shoes === "sneakers" || l.shoes === "hightops") line(g, [[x - 3, 33 + legs], [x + 3, 33 + legs]], "#f7f7f5", .9);
      if (l.bottomStyle === "cargo") box(g, x - 2, 34, 4, 3, 1, "#636b76");
      if (l.bottomStyle === "joggers") line(g, [[x - 1.8, 29 + legs], [x + 1.8, 29 + legs]], "#656e7d", .8);
    }
    if (["skirt", "longskirt"].includes(l.bottomStyle) || l.topStyle === "dress") {
      const h = l.bottomStyle === "longskirt" ? 11 : 7;
      box(g, -width / 2 - 1, 28, width + 2, h, 2.8, l.topStyle === "dress" ? coat : l.bottom);
    }
    box(g, -width / 2, 16, width, l.topStyle === "crop" ? 12 : 16, 5.5, coat);
    if (l.topStyle === "crop") box(g, -width / 2 + 1, 27, width - 2, 3, 1, l.skin);
    for (const side of [-1, 1]) {
      const wrist = side === -1 ? p.left : p.right;
      const short = ["tank", "tshirt", "polo"].includes(l.topStyle);
      line(g, [[side * (width / 2 - 1), 21], [side * (width / 2 + 1.8), 27 - wrist]], short ? l.skin : coat, short ? 4 : 5);
      ellipse(g, side * (width / 2 + 2), 28 - wrist, 2.35, 2.5, l.skin);
    }
    if (dir !== "up") {
      line(g, [[-3.5, 17], [0, 20.2], [3.5, 17]], ["hoodie", "sweater"].includes(l.topStyle) ? l.top : "#ede4d6", 1.5);
      if (["shirt", "polo"].includes(l.topStyle)) line(g, [[0, 20], [0, l.topStyle === "polo" ? 24 : 30]], "#e9e5dd", .9);
      if (l.topStyle === "suit" || l.topStyle === "blazer") {
        line(g, [[-5, 17.5], [0, 26], [5, 17.5]], "#e9e5dd", 1.6);
        if (l.topStyle === "suit") line(g, [[0, 20], [0, 27]], l.tie, 1.8);
      }
    }
    if (p.prop === "cup") box(g, width / 2 + 3, 23 - p.right, 5, 5.5, 1.5, "#f7f2e8");
    if (p.prop === "book") box(g, -6, 25, 12, 6, 1.5, "#bf8b63");
  }
  S.shape = { box, ellipse, line };
  S.lookOf = lookOf;
  S.drawPerson = (g, look, anim = "stand", direction = "down", frame = 0, x = 0, y = 0, scale = 1, tint, time = 0, transition = {}) => {
    const dir = choice(["up", "down", "left", "right"], direction, "down");
    const p = S.pose(anim, time, frame, transition.previous, transition.age ?? 200, transition.still);
    const l = lookOf(look, tint);
    if (transition.laugh) p.mood = "laugh";
    g.save();
    g.translate(x + 16 * scale, y);
    g.scale(scale, scale);
    ellipse(g, 0, p.seated ? 38 : 44, p.seated ? 12 : 10, 2.8, "rgba(26,24,22,.15)");
    g.translate(0, p.bob - 4);
    outfit(g, l, p, dir);
    box(g, -3.3, 11, 6.6, 8, 3, l.skin);
    g.translate(0, 6);
    head(g, l, p, dir, time);
    g.restore();
  };
})();
