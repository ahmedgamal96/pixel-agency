(() => {
  const S = window.POSmooth;
  const { box, ellipse, line } = S.shape;
  const ink = "#394755", metal = "#8799a8", paper = "#faf6eb";
  const shadow = (g, x, y, w) => ellipse(g, x + w / 2, y, w / 2, 4.5, "rgba(38,29,22,.12)");
  function leaf(g, x, y, v = 1) {
    box(g, x - 6, y, 12, 11, 3.5, "#e7ddd0");
    ellipse(g, x, y - 2, 8, 9, "#4da761");
    ellipse(g, x - 4, y - 4, 4, 6, v === 2 ? "#8eba68" : "#73c181");
    ellipse(g, x + 3, y + 1, 3, 4, "#3b8b56");
  }
  function cup(g, x, y) {
    box(g, x, y, 8, 9, 2, paper);
    g.strokeStyle = paper; g.lineWidth = 1.25; g.beginPath(); g.arc(x + 7.5, y + 4.5, 3, -Math.PI / 2, Math.PI / 2); g.stroke();
  }
  function table(g, x, y, w, h, c, r = 7) {
    shadow(g, x - 3, y + h + 9, w + 6);
    box(g, x + 5, y + h - 1, 5, 10, 2, S.shade(c, -50));
    box(g, x + w - 10, y + h - 1, 5, 10, 2, S.shade(c, -50));
    box(g, x, y + 3, w, h, r, S.shade(c, -25));
    box(g, x, y, w, h - 3, r, c);
  }
  function chair(g, x, y, c = metal) {
    box(g, x + 4, y, 24, 23, 8, S.shade(c, -15));
    box(g, x + 6, y + 12, 20, 12, 5, c);
  }
  const drawers = {
    plant(g, x, y, c, it) { shadow(g, x + 4, y + 27, 24); leaf(g, x + 16, y + 14, it.v); },
    desk(g, x, y, c) { table(g, x - 18, y + 33, 68, 24, c.wood, 7); },
    chair(g, x, y) { chair(g, x, y, "#8995a4"); },
    meetingChair(g, x, y) { chair(g, x, y + 4, "#95aabb"); },
    monitor(g, x, y) {
      box(g, x, y, 26, 17, 3, ink); box(g, x + 2, y + 2, 22, 12.5, 2, "#83afbc");
      box(g, x + 11, y + 16, 4, 4, 1, ink); box(g, x + 8, y + 20, 11, 2, 1, ink);
    },
    laptop(g, x, y) {
      box(g, x, y, 22, 13, 2.4, ink); box(g, x - 1.5, y + 12, 25, 3, 1.5, "#2e3c48");
      ellipse(g, x + 11, y + 6, 1.4, 1.4, "#aebaca");
    },
    sofa(g, x, y, c) {
      shadow(g, x, y + 30, 96);
      box(g, x + 6, y - 6, 84, 28, 11, c.textile);
      box(g, x + 4, y + 7, 88, 21, 7, S.shade(c.textile, 17));
      box(g, x + 3, y + 6, 13, 23, 6, c.textile); box(g, x + 80, y + 6, 13, 23, 6, c.textile);
      box(g, x + 20, y + 11, 26, 11, 4, S.shade(c.textile, 35)); box(g, x + 50, y + 11, 26, 11, 4, S.shade(c.textile, 35));
    },
    coffeeTable(g, x, y, c) { table(g, x + 10, y + 9, 76, 15, c.wood, 8); cup(g, x + 31, y + 7); },
    roundTable(g, x, y, c) { table(g, x + 3, y + 5, 58, 23, c.wood, 12); cup(g, x + 19, y + 7); },
    stool(g, x, y, c) {
      shadow(g, x + 4, y + 28, 24); box(g, x + 12, y + 16, 7, 11, 2, S.shade(c.wood, -40)); ellipse(g, x + 16, y + 15, 10, 7, c.textile);
    },
    meetingTable(g, x, y) {
      table(g, x + 1, y + 5, 126, 44, "#a7bdce", 15);
      box(g, x + 45, y + 18, 37, 17, 5, "#eef3f5");
      for (const off of [16, 105]) cup(g, x + off, y + 20);
      line(g, [[x + 52, y + 23], [x + 75, y + 23]], "#8a9caa", .7);
      line(g, [[x + 52, y + 28], [x + 66, y + 28]], "#8a9caa", .7);
    },
    whiteboard(g, x, y) {
      box(g, x + 4, y - 5, 28, 39, 4, "#9baab7");
      box(g, x + 6, y - 3, 24, 35, 3, paper);
      line(g, [[x + 10, y + 23], [x + 16, y + 16], [x + 20, y + 20], [x + 27, y + 11]], "#227369", 1.8);
    },
    fridge(g, x, y) {
      shadow(g, x + 2, y + 30, 30);
      box(g, x + 3, y - 16, 26, 47, 6, "#b3c3cf");
      box(g, x + 4, y - 15, 24, 45, 5, "#e6edf2"); line(g, [[x + 5, y + 1], [x + 27, y + 1]], "#a9b9c9");
      line(g, [[x + 23, y - 9], [x + 23, y - 4]], metal, 1.8); line(g, [[x + 23, y + 8], [x + 23, y + 15]], metal, 1.8);
      box(g, x + 8, y + 7, 6, 5, 1, "#e7ac56");
    },
    counter(g, x, y, c) {
      box(g, x + 2, y + 5, 154, 22, 4, S.shade(c.wood, -27)); box(g, x, y + 1, 158, 12, 4, c.wood);
      box(g, x + 19, y + 2, 25, 9, 3, "#cad3d6"); line(g, [[x + 31, y + 8], [x + 31, y - 3], [x + 35, y - 3]], metal);
      cup(g, x + 128, y + 1);
    },
    bookshelf(g, x, y, c) {
      box(g, x + 1, y - 18, 30, 49, 4, S.shade(c.wood, -30));
      const books = ["#c68161", "#507a63", "#e9b65d", "#758eae"];
      for (let row = 0; row < 3; row++) for (let i = 0; i < 4; i++) box(g, x + 4 + i * 6.4, y - 14 + row * 15 + i % 3, 4.8, 11 - i % 3, 1, books[(row + i) % 4]);
    },
    lamp(g, x, y) {
      ellipse(g, x + 15, y + 28, 10, 3, "#a79275"); line(g, [[x + 15, y + 26], [x + 15, y - 9]], "#83877c", 1.5);
      ellipse(g, x + 15, y + 5, 14, 24, "rgba(255,228,150,.18)");
      box(g, x + 5, y - 22, 20, 15, 5, "#efcdaa");
    },
    cabinets(g, x, y, c) {
      box(g, x + 2, y - 7, 93, 33, 5, c.wood);
      for (let i = 0; i < 3; i++) {
        box(g, x + 5 + i * 30, y - 3, 27, 25, 3, S.shade(c.wood, 15));
        line(g, [[x + 14 + i * 30, y + 4], [x + 20 + i * 30, y + 4]], S.shade(c.wood, -35));
      }
    },
    boxes(g, x, y) {
      box(g, x + 5, y + 8, 31, 18, 4, "#b4896b"); box(g, x + 24, y + 14, 33, 14, 4, "#c4a284"); box(g, x + 8, y + 8, 26, 3, 1, "#d7ba95");
    },
    printer(g, x, y) {
      shadow(g, x + 3, y + 29, 56); box(g, x + 4, y + 6, 54, 23, 5, "#8796a0");
      box(g, x + 8, y + 1, 45, 11, 3, "#d3d9da"); box(g, x + 20, y - 4, 23, 12, 2, paper);
      box(g, x + 15, y + 15, 27, 3, 1, ink); ellipse(g, x + 49, y + 17, 2, 2, "#62bd86");
    },
    cooler(g, x, y) {
      shadow(g, x + 6, y + 30, 20); box(g, x + 6, y + 1, 20, 28, 5, "#e3ecf0");
      box(g, x + 9, y - 13, 14, 16, 5, "#b7daeb"); box(g, x + 11, y + 10, 10, 5, 2, "#80abca");
    },
    coffeeStation(g, x, y) {
      box(g, x + 3, y + 6, 26, 23, 4, "#b69b79"); box(g, x + 5, y - 3, 22, 23, 4, ink);
      ellipse(g, x + 16, y + 3, 2, 2, "#eeb65f"); cup(g, x + 12, y + 11);
    },
    bin(g, x, y) { box(g, x + 9, y + 11, 14, 16, 4, metal); box(g, x + 8, y + 10, 16, 3, 1.5, ink); },
    rug(g, x, y, c) { box(g, x + 2, y + 1, 64, 44, 14, c.textile); },
  };
  S.furniture = (g, it, theme) => {
    const x = it.tx * 32, y = it.ty * 32, colors = S.palette(it.skin || theme);
    const draw = drawers[it.type];
    if (draw) { draw(g, x, y, colors, it); return; }
    if (window.POLayout?.TYPES[it.type]?.wall) {
      box(g, x + 2, y + 4, 27, 16, 3, "#af977d"); box(g, x + 5, y + 7, 21, 10, 2, "#e2d6c3"); return;
    }
    box(g, x + 2, y + 5, 28, 20, 4, "#b2a99b");
    g.font = "6px system-ui"; g.textAlign = "center"; g.fillStyle = ink; g.fillText(it.type, x + 16, y + 18, 25);
  };
  S.desk = (g, d, employee, time, theme) => {
    const x = d.tx * 32, y = d.ty * 32;
    S.furniture(g, { ...d, type: "desk" }, theme);
    leaf(g, x - 9, y + 34);
    drawers.laptop(g, x + 5, y + 35);
    const accessory = [...d.id].reduce((sum, char) => sum + char.codePointAt(0), 0) % 3;
    if (accessory === 0) cup(g, x + 35, y + 40);
    else if (accessory === 1) {
      box(g, x + 33, y + 38, 10, 11, 2, "#f3e8d8");
      line(g, [[x + 35, y + 42], [x + 41, y + 42]], "#a2907c", .7);
      line(g, [[x + 35, y + 45], [x + 40, y + 45]], "#a2907c", .7);
    } else {
      box(g, x + 33, y + 40, 12, 8, 2, "#f2e5cc");
      for (const [i, ink] of ["#bc7e68", "#5b9687", "#e2ae67"].entries()) box(g, x + 34 + i * 3.5, y + 42, 2.5, 4, .75, ink);
    }
    if (employee?.status === "working") ellipse(g, x + 22, y + 47, 1, 1, time % 1000 > 500 ? "#72c9a4" : "#547e83");
  };
})();
