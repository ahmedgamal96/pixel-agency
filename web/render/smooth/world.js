(() => {
  const S = window.POSmooth;
  const { box, ellipse, line } = S.shape;
  const themes = {
    default: { office: "#e6cfae", kitchen: "#ece1ce", meeting: "#dce6ee", lounge: "#e0ead9", archive: "#e8ddc8", wood: "#c99d70", textile: "#6ca287" },
    football: { office: "#d8c69d", kitchen: "#d9e6d1", meeting: "#d9dec2", lounge: "#c1d9ad", archive: "#d7d9cd", wood: "#ab8c5e", textile: "#587e51" },
    fashion: { office: "#ebd7cf", kitchen: "#f4e3df", meeting: "#e3d9e9", lounge: "#e8d8dc", archive: "#e9dad2", wood: "#c49584", textile: "#b88290" },
    gothic: { office: "#544d61", kitchen: "#4f4e5e", meeting: "#666078", lounge: "#795563", archive: "#575368", wood: "#766080", textile: "#935872" },
    music: { office: "#4f4f5d", kitchen: "#404557", meeting: "#524c66", lounge: "#5b4965", archive: "#4b4b59", wood: "#70768f", textile: "#a777aa" },
    travel: { office: "#e6cfae", kitchen: "#d6e8e8", meeting: "#c9e1ea", lounge: "#eddabd", archive: "#bcd8dd", wood: "#b6946c", textile: "#6fa6af" },
    dream: { office: "#625473", kitchen: "#6c6282", meeting: "#4c4c78", lounge: "#6e648f", archive: "#50486a", wood: "#8875a2", textile: "#8e7ab7" },
    cheese: { office: "#ead296", kitchen: "#e7b49a", meeting: "#e6d8a2", lounge: "#d6dca2", archive: "#c8beae", wood: "#b99263", textile: "#b37758" },
  };
  S.palette = theme => themes[theme] ?? themes.default;
  S.shade = (hex, delta) => {
    const rgb = [1, 3, 5].map(i => Math.max(0, Math.min(255, parseInt(hex.slice(i, i + 2), 16) + delta)));
    return `rgb(${rgb.join(",")})`;
  };
  function floor(g, r, colors, dark) {
    const x = r.x0 * 32 + 1, y = r.y0 * 32 + 1, w = (r.x1 - r.x0 + 1) * 32 - 2, h = (r.y1 - r.y0 + 1) * 32 - 2;
    g.save();
    g.beginPath();
    g.roundRect(x, y, w, h, 9);
    g.clip();
    box(g, x, y, w, h, 9, colors[r.key]);
    const wood = r.key === "office" || r.key === "archive", seam = dark ? "rgba(230,226,218,.11)" : "rgba(127,92,58,.12)";
    if (r.key === "meeting") ellipse(g, x + w / 2, y + h / 2, w * .42, h * .33, dark ? "rgba(250,246,255,.07)" : "rgba(255,252,237,.37)");
    else for (let row = 16; row < h; row += wood ? 15 : 26) {
      line(g, [[x, y + row], [x + w, y + row]], seam, .65);
      for (let col = wood && row % 2 ? 37 : 25; col < w; col += wood ? 66 : 26) {
        line(g, [[x + col, y + row], [x + col, y + row + (wood ? 15 : 26)]], seam, .65);
      }
    }
    g.restore();
  }
  function wall(g, x, y, w, h, c) {
    box(g, x, y + 3, w, h, 5, c.officeWallFront);
    box(g, x, y, w, h - 2, 5, c.officeWallTop);
  }
  function wallArt(g, it, c) {
    const key = it.type.split("_").slice(1).join("_"), spec = POLayout.TYPES[it.type]?.wall;
    if (!spec || spec.ambient) return;
    const x = it.tx * 32 + 4, w = Math.min(115, Math.max(18, spec.w * 32 - 8));
    if (/clock|timer/i.test(key)) {
      ellipse(g, x + 12, 36, 10, 10, c.officeWallFront);
      ellipse(g, x + 12, 36, 8, 8, c.surface);
      line(g, [[x + 12, 31], [x + 12, 36], [x + 16, 36]], c.text, 1.1);
    } else if (/whiteboard|board/i.test(key)) {
      box(g, x, 26, w, 21, 4, c.surface);
      line(g, [[x + 6, 40], [x + w * .35, 35], [x + w * .57, 38], [x + w - 6, 30]], c.accent, 1.5);
    } else if (/shelf|troph|cabinet/i.test(key)) {
      box(g, x, 40, w, 4, 1, c.officeWallFront);
      for (let i = 0; i < Math.floor(w / 10); i++) box(g, x + 2 + i * 10, 28 + i % 3, 6, 11 - i % 3, 1, ["#b86f59", "#567865", "#b8864f"][i % 3]);
    } else {
      box(g, x, 25, w, 20, 3, c.officeWallFront);
      box(g, x + 2, 27, w - 4, 16, 2, c.accentSoft);
      ellipse(g, x + w * .65, 32, 3, 3, "#e6b66c");
      line(g, [[x + 4, 41], [x + w / 3, 34], [x + w / 2, 39], [x + w - 5, 34]], c.accent, 1.25);
    }
  }
  S.world = (g, o, c, dark) => {
    const palette = S.palette(o.theme);
    const colors = dark && !THEMES[o.theme]?.dark ? {
      ...palette, ...Object.fromEntries(ROOMS.map(r => [r.key, S.shade(palette[r.key], -105)])),
    } : palette;
    g.fillStyle = c.officeBg;
    g.fillRect(0, 0, LW, LH);
    for (const r of ROOMS) floor(g, r, colors, dark);
    const rugs = [...o.rugItems].sort((a, b) => a.ty - b.ty || a.tx - b.tx);
    for (let i = 0; i < rugs.length; i++) {
      const it = rugs[i];
      let tiles = POLayout.RUG.w;
      while (rugs[i + 1]?.ty === it.ty && rugs[i + 1].tx === it.tx + tiles && rugs[i + 1].skin === it.skin) {
        tiles += POLayout.RUG.w;
        i++;
      }
      const x = it.tx * 32, y = it.ty * 32, w = tiles * 32, h = POLayout.RUG.h * 32;
      const isMain = it.tx > 7 && it.tx < 22 && (it.skin ?? o.theme) === "default";
      const color = isMain ? "#b89d78" : S.palette(it.skin || o.theme).textile;
      box(g, x + 3, y + 1, w - 6, h - 5, 22, S.shade(color, dark ? -16 : 34));
      g.save();
      g.setLineDash([2, 4]); g.strokeStyle = S.shade(color, dark ? 25 : -4); g.lineWidth = 1;
      g.beginPath(); g.roundRect(x + 9, y + 8, w - 18, h - 19, 16); g.stroke(); g.restore();
    }
    // Group wall tiles into runs, leaving the simulation's doorways clear.
    for (const [x, from, to] of [[7, 2, 16], [22, 2, 16]]) {
      let start = from;
      for (let y = from; y <= to + 1; y++) if (y > to || o.doors.has(`${x},${y}`)) {
        if (y > start) wall(g, x * 32 + 10, start * 32, 12, (y - start) * 32, c);
        start = y + 1;
      }
    }
    for (const [from, to] of [[0, 6], [23, 29]]) {
      let start = from;
      for (let x = from; x <= to + 1; x++) if (x > to || o.doors.has(`${x},9`)) {
        if (x > start) wall(g, start * 32, 9 * 32 + 8, (x - start) * 32, 14, c);
        start = x + 1;
      }
    }
    wall(g, 0, 21, LW, 41, c);
    for (const tile of [1, 9, 14, 19, 24, 27]) {
      const x = tile * 32 + 4, light = dark ? "#8197ac" : "#b8deeb";
      box(g, x, 31, 64, 15, 4, light);
      line(g, [[x + 32, 32], [x + 32, 45]], dark ? "#aab6c7" : "#eef7f6", 1.4);
      const glow = g.createLinearGradient(0, 48, 0, 144);
      glow.addColorStop(0, dark ? "rgba(208,221,236,.10)" : "rgba(255,251,226,.47)");
      glow.addColorStop(1, dark ? "rgba(208,221,236,0)" : "rgba(255,251,226,0)");
      g.fillStyle = glow; g.beginPath(); g.moveTo(x + 3, 49); g.lineTo(x + 61, 49); g.lineTo(x + 91, 147); g.lineTo(x - 24, 147); g.closePath(); g.fill();
    }
    for (const it of o.scene.items) if (POLayout.isWall(it)) wallArt(g, it, c);
    const x = ENTRANCE.tx * 32, y = ENTRANCE.ty * 32;
    box(g, x - 2, y + 15, 36, 17, 5, colors.wood);
  };
})();
