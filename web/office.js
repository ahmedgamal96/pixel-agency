// Pixel-art office: 32px tiles, rooms with doors, BFS walking, detailed characters.
const REDUCED_MOTION = matchMedia("(prefers-reduced-motion: reduce)");
const TILE = 32;
const { COLS, ROWS, ENTRANCE } = POLayout; // the room grid and the entrance doormat; furniture, spots and desks come from web/layout.js
const LW = COLS * TILE;
const LH = ROWS * TILE;
const WALK_SPEED = 88;
const CONFETTI = ["#ff3b3b", "#ffd166", "#4ade80", "#61afef", "#c678dd", "#ff8c42", "#f4f4f4"];
const OUTLINE = "#1d1a1f";

const rand = (a, b) => a + Math.random() * (b - a);
const key = (x, y) => x + "," + y;

// Rooms: x0..x1, y0..y1 in tiles (inclusive)
const ROOM_NAMES = (window.PO && window.PO.strings && window.PO.strings.rooms) || {};
const roomName = (theme, key) => (ROOM_NAMES[theme] && ROOM_NAMES[theme][key]) || ROOM_NAMES[key] || key.toUpperCase();
const ROOMS = POLayout.ROOMS.map((r) => ({ ...r, name: ROOM_NAMES[r.key] || (r.key === "office" ? "OPEN OFFICE" : r.key.toUpperCase()) }));

// Furniture is data (web/layout.js: items {id, type, tx, ty, dir?}); the hangout spots {key, tx, ty, dir, anim, via?}, the meeting places,
// the blocked tiles, the desks and the event tiles are all derived from those records and live on the Office (this.spots, this.meetingSpots,
// this.blocked, this.scene). `via` = the tile a character must step in from (so nobody climbs over a sofa back or a table).

class Office {
  constructor(canvas, labelsEl) {
    this.canvas = canvas;
    this.labelsEl = labelsEl;
    this.ctx = canvas.getContext("2d");
    this.buf = document.createElement("canvas");
    this.buf.width = LW;
    this.buf.height = LH;
    this.b = this.buf.getContext("2d");
    this.emps = [];
    this.selected = null;
    this.hovered = null;
    this.scale = 1;
    this.offline = false;
    this.clickHandler = null;
    this.blocked = new Set();
    this.doors = new Set();
    this.decor = [];
    this.layoutDoc = null;      // the saved furniture layout (null = the classic one)
    this.scene = null;          // resolved layout: items, derived build, who sits at which desk
    this.spots = [];            // hangout spots derived from the furniture
    this.meetingSpots = [];     // meeting chairs first, then standing places
    this.freeSeats = new Set(); // seat tiles of desks nobody sits at
    this.rosterIds = [];
    this.editing = false;
    this.theme = "default";
    this.renderStyle = "pixel";
    this.particles = [];
    this.last = performance.now();
    this.labelEls = new Map();
    this.roomEls = [];
    canvas.addEventListener("mousemove", (e) => { if (!this.editing) this.onMove(e); });
    canvas.addEventListener("mouseleave", () => { this.hovered = null; canvas.classList.remove("hover"); });
    canvas.addEventListener("click", (e) => {
      if (this.editing) return; // the layout editor owns the pointer
      const id = this.readOnly ? null : window.POR.get(this.renderStyle).hit(this, e);
      if (id) this.react(id); // little hop / wave + balloon; never blocks the panel below
      if (id && this.clickHandler) this.clickHandler(id);
    });
    window.addEventListener("resize", () => this.fit());
    this.buildStatic();
    this.fit();
  }

  onClick(cb) { this.clickHandler = cb; }

  setRenderStyle(style) {
    const renderer = window.POR.get(style);
    this.renderStyle = renderer.name;
    this.labelsEl.classList.toggle("smooth-labels", renderer.name === "smooth");
    renderer.init(this);
    this.fit();
  }

  setVisualBoard(board) {
    const tasks = board?.tasks ?? [];
    this.visualTasks = new Map(tasks.map(task => [task.id, task]));
    this.visualByOwner = new Map(tasks.filter(k => k.status === "review" || k.limitWaitUntil || k.status === "doing").map(k => [k.owner, k]));
    this.visualBlocked = new Set(tasks.filter(k => k.status === "blocked").map(k => k.owner));
  }

  setVisualEmployee(id, changes) {
    const e = this.emps.find(employee => employee.id === id);
    if (e) Object.assign(e, changes);
  }


  setTheme(name) {
    const next = THEMES[name] ? name : "default";
    if (next === this.theme) return;
    this.theme = next;
    this.buildStatic();
    for (const { r, el } of this.roomEls) el.textContent = roomName(this.theme, r.key);
    this.labelsEl.classList.toggle("dark", !!(THEMES[this.theme] || {}).dark);
    this.labelsEl.classList.toggle("cheese", this.theme === "cheese");
  }

  // ---------- layout ----------
  // Everything static comes from the furniture records: blocked tiles, decor draw list, spots, meeting places, desks.
  buildStatic() {
    const sc = POLayout.scene(this.layoutDoc, this.rosterIds, this.theme, this.progress || 0);
    const st = buildStaticFor(this.theme, sc.items);
    this.scene = sc;
    this.wallItems = POLayout.wallOf(sc.items); // the wall decor
    this.rugItems = sc.items.filter((it) => it.type === "rug");
    this.blocked = st.blocked;
    this.doors = st.doors;
    this.baseDecor = st.decor;
    this.decor = st.decor;
    // spots that did not change keep their object (people standing at them are undisturbed)
    const pool = new Map([...this.spots, ...this.meetingSpots].map((s) => [s.key, s]));
    const same = (a, c) => a.tx === c.tx && a.ty === c.ty && a.dir === c.dir && a.anim === c.anim && a.group === c.group && a.wk === c.wk && JSON.stringify(a.via) === JSON.stringify(c.via);
    const fix = (s) => { const o = pool.get(s.key); return o && same(o, s) ? o : s; };
    this.spots = sc.build.spots.map(fix);
    this.meetingSpots = sc.build.meetingSpots.map(fix);
    const seated = new Set(sc.assign.values());
    this.freeSeats = new Set(sc.build.desks.filter((d) => !seated.has(d.id)).map((d) => key(d.tx, d.ty)));
  }

  // Wall pieces unlocked by finished work (an office whose decor is not stored yet shows them at once; a stored one gets them in the
  // market's depot): rebuilt only when the count changes.
  setProgress(n) {
    n = Math.max(0, Math.min(5, Math.floor(Number(n)) || 0));
    if (n === (this.progress || 0)) return;
    this.progress = n;
    if (this.scene) this.buildStatic();
  }

  // The seat of a colleague: the tile in front of their desk. Without a desk (nothing fits) a free tile near the entrance with just a chair.
  seatFor(id) {
    const sc = this.scene, deskId = sc.assign.get(id);
    const d = deskId && sc.build.desks.find((x) => x.id === deskId);
    if (d) return { tx: d.tx, ty: d.ty, desk: d.id };
    const taken = new Set([...this.emps.filter((e) => e.id !== id && e.seat).map((e) => key(e.seat.tx, e.seat.ty)), ...sc.build.spots.map((s) => key(s.tx, s.ty))]);
    const [tx, ty] = POLayout.nearestFree(sc.build, [ENTRANCE.tx, ENTRANCE.ty - 1], taken) || [ENTRANCE.tx, ENTRANCE.ty - 1];
    return { tx, ty, desk: null, none: true };
  }

  setEmployees(list, entering = null) {
    const seated = list.slice(0, POLayout.MAX_EMP);
    this.rosterIds = seated.map((e) => e.id);
    this.buildStatic();
    const prev = new Map(this.emps.map((e) => [e.id, e]));
    this.emps = seated.map((e, i) => {
      const seat = this.seatFor(e.id);
      const look = e.look || { skin: "#f1c9a5", hair: "#3b2a20", hairStyle: "short", top: e.color, bottom: "#2f3548" };
      const old = prev.get(e.id);
      if (old && old.seat.tx === seat.tx && old.seat.ty === seat.ty) {
        old.seat = seat;
        Object.assign(old, { name: e.name, role: e.role, color: e.color, look, status: e.status || old.status, model: e.model, primaryModel: e.primaryModel, trainee: e.trainee, task: e.task });
        return old;
      }
      // A brand-new colleague (hired while the office is open) walks in through the entrance.
      const enters = !old && !!entering?.has(e.id);
      const ne = {
        ...e,
        look,
        status: e.status || "idle",
        seat,
        tx: enters ? ENTRANCE.tx : seat.tx, ty: enters ? ROWS : seat.ty,
        x: (enters ? ENTRANCE.tx : seat.tx) * TILE, y: (enters ? ROWS : seat.ty) * TILE,
        dir: enters ? "up" : "down", anim: enters ? "walk" : "sit", path: [], walkDist: 0, spot: null,
        restUntil: performance.now() + rand(5000, 16000),
        bubble: null, unread: 0, seed: i * 977 + 13, sipAt: performance.now() + rand(6000, 20000),
      };
      if (enters) { ne.entering = true; ne.restUntil = 0; }
      return ne;
    });
    for (const e of this.emps) if (e.entering && !e.path.length && !this.atSeat(e)) { this.goTo(e, e.seat.tx, e.seat.ty); this.burst(ENTRANCE.tx * TILE + 16, ENTRANCE.ty * TILE + 16, 40); }
    // already ill when the page loaded: head for the sofa like a fresh case would
    for (const e of this.emps) if (e.status === "sick" && !e.spot && !e.entering) this.restOnSofa(e);
    this.labelsEl.innerHTML = "";
    this.labelEls.clear();
    this.roomEls = ROOMS.map((r) => {
      const el = document.createElement("div");
      el.className = "room-label";
      el.textContent = roomName(this.theme, r.key);
      this.labelsEl.appendChild(el);
      return { r, el };
    });
    for (const e of this.emps) {
      const el = document.createElement("div");
      el.className = "label";
      el.textContent = e.name; // names and roles are the boss's free text: never markup
      const small = document.createElement("small");
      small.textContent = e.role;
      el.appendChild(small);
      this.labelsEl.appendChild(el);
      this.labelEls.set(e.id, el);
    }
    this.placeRoomLabels();
    this.warnDesks();
  }

  // ---------- layout changes (the editor, another browser, a new hire) ----------
  // Stored only: setEmployees builds the scene right after (switching offices).
  setLayoutDoc(doc) { this.layoutDoc = doc || null; }

  // A new furniture layout while the office is running.
  applyLayout(doc) {
    this.layoutDoc = doc || null;
    this.relayout();
  }

  // Rebuild everything derived from the furniture, then make sure every colleague still has somewhere valid to be:
  // spots that vanished or moved are let go, walkers whose path is now blocked are re-routed, anybody standing where a piece
  // now stands is set down on the nearest free tile, and a moved desk is walked to.
  relayout() {
    const now = performance.now();
    const oldSeats = new Map(this.emps.map((e) => [e.id, e.seat]));
    this.rosterIds = this.emps.map((e) => e.id);
    const atEvent = new Set(this.emps.filter((e) => e.spot && e.spot.evt));
    if (this.evt && this.evt.kind !== "blackout") this.endEvent(now); // its table / printer may be gone
    this.buildStatic();
    const alive = new Set([...this.spots, ...this.meetingSpots]);
    const redo = [];
    for (const e of this.emps) {
      const seat = this.seatFor(e.id), was = oldSeats.get(e.id);
      let dirty = !was || was.tx !== seat.tx || was.ty !== seat.ty;
      e.seat = seat;
      if (atEvent.has(e)) { e.path = []; dirty = true; } // on their way to the (now ended) event: head back
      if (e.spot && !e.spot.evt && !alive.has(e.spot)) { e.spot = null; dirty = true; }
      if (e.napSpot && !alive.has(e.napSpot)) e.napSpot = null;
      if (e.errand && this.blocked.has(key(e.errand.tx, e.errand.ty))) { e.errand = null; dirty = true; }
      if (this.standsOnFurniture(e)) { this.setDown(e); dirty = true; }
      else if (e.path.length && this.pathBroken(e)) { e.path = []; dirty = true; }
      if (dirty) { e.spotTalk = null; e.lifeSpot = null; this.endAct(e, now, false); redo.push(e); }
    }
    for (const e of redo) this.resume(e, now);
    if (this.meetingOn) this.assignMeetingSpots();
    this.warnDesks();
  }

  // On furniture, or shut in a pocket that no walkway leads to any more.
  standsOnFurniture(e) {
    if (e.ty >= ROWS || e.tx < 0 || e.ty < 0 || e.tx >= COLS) return false; // still outside, walking in
    const k = key(e.tx, e.ty);
    if (e.spot && e.spot.tx === e.tx && e.spot.ty === e.ty) return false; // sitting on the sofa is fine
    if (this.blocked.has(k)) return true;
    const b = this.scene.build;
    if (b.soft.has(k) && !e.path.length && !(e.seat && e.seat.tx === e.tx && e.seat.ty === e.ty)) return true; // resting on a chair / stool / desk seat that is not theirs
    if (b.reach.size < 40 || b.reach.has(k)) return false; // (an entrance walled in by the classic 11+ desk grid: no way to tell)
    return !(e.seat && e.seat.tx === e.tx && e.seat.ty === e.ty) && !(b.soft.has(k) && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => b.reach.has(key(e.tx + dx, e.ty + dy))));
  }

  pathBroken(e) {
    const goal = e.spot ? key(e.spot.tx, e.spot.ty) : key(e.seat.tx, e.seat.ty);
    return e.path.some((p, i) => {
      const k = key(p.tx, p.ty);
      return (this.blocked.has(k) || this.freeSeats.has(k)) && !(i === e.path.length - 1 && k === goal);
    });
  }

  // Put somebody on the nearest free, reachable tile.
  setDown(e) {
    const taken = new Set(this.emps.filter((o) => o !== e).map((o) => key(o.tx, o.ty)));
    const [x, y] = POLayout.nearestFree(this.scene.build, [e.tx, e.ty], taken) || [ENTRANCE.tx, ENTRANCE.ty];
    Object.assign(e, { tx: x, ty: y, x: x * TILE, y: y * TILE, path: [], spot: null, napSpot: null, dir: "down", anim: "stand", restUntil: performance.now() + rand(800, 2500) });
  }

  // Back to what they should be doing after their surroundings changed.
  resume(e, now) {
    if (e.spot && !e.spot.evt) {
      if (e.tx === e.spot.tx && e.ty === e.spot.ty && !e.path.length) return;
      if (this.goToSpot(e, e.spot)) return;
      e.spot = null; e.napSpot = null;
    }
    if (e.meet) return; // assignMeetingSpots gives them a place
    if (e.status === "sick") { this.restOnSofa(e); return; }
    if (this.atSeat(e)) return;
    if (!this.goTo(e, e.seat.tx, e.seat.ty)) { this.setDown(e); this.goTo(e, e.seat.tx, e.seat.ty); }
    e.restUntil = Math.max(e.restUntil, now + 1000);
  }

  // Says so once when somebody has no desk to sit at (nothing fits any more).
  warnDesks() {
    const miss = this.scene ? this.scene.missing.join(",") : "";
    if (miss && miss !== this.warnedDesks && typeof toast === "function" && typeof t === "function") toast(t("ui.layout.noDesk"));
    this.warnedDesks = miss;
  }

  placeRoomLabels() {
    for (const { r, el } of this.roomEls) {
      el.style.left = ((r.x0 + r.x1 + 1) / 2) * TILE * this.scale + "px";
      el.style.top = (r.y1 + 1) * TILE * this.scale - 14 * this.scale + "px";
    }
  }

  setTool(id, kind) {
    const e = this.emps.find((x) => x.id === id);
    if (e) e.tool = { kind, t0: performance.now() };
  }

  // Life at the desk: how long the colleague has been at it (deep focus) and idle micro moves
  // (stretch / glance at the watch / check the phone) on a timer like the mug sip.
  deskLife(e, now) {
    if (e.status === "working") { if (!e.workSince) e.workSince = now; } else e.workSince = 0;
    if (REDUCED_MOTION.matches || e.anim !== "sit" || e.status !== "idle") { e.micro = null; return; }
    if (e.micro) {
      if (now - e.micro.t0 > MICRO_MS[e.micro.kind]) { e.micro = null; e.microAt = now + rand(10000, 26000); }
      else if (e.micro.kind === "giggle") {
        // snickering at the phone: two short bursts of laughter, sometimes with a remark in a balloon
        const m = e.micro;
        if (!m.g) { m.g = [m.t0 + 900, m.t0 + 2400]; m.talk = Math.random() < 0.7; }
        if (m.g.length && now >= m.g[0]) {
          m.g.shift();
          this.startLaugh(e, now, 1100, { v: "giggle", amp: 0.7, text: false });
          if (m.talk && !m.g.length) { const g = lifePick(lifeStrings().giggle); if (g) this.say(e, g, lifeMs(g)); }
        }
      }
    } else if (e.microAt == null) e.microAt = now + rand(6000, 18000);
    else if (now > e.microAt) e.micro = { kind: MICRO_KINDS[Math.floor(Math.random() * MICRO_KINDS.length)], t0: now };
  }

  setStatus(id, status, reason) {
    const e = this.emps.find((x) => x.id === id);
    if (!e || e.status === status) return;
    const prev = e.status;
    e.status = status;
    e.tool = null;
    e.sayLater = null;
    this.endAct(e, performance.now(), false);
    e.pulse = { t0: performance.now(), col: status === "working" ? "#4ade80" : status === "error" ? "#f87171" : status === "waiting" ? "#ffd166" : "#ffffff" };
    const now = performance.now();
    if (e.meet) { e.bubble = null; return; } // in a meeting: stays in the room whatever the status
    if (status === "working" || status === "waiting" || status === "error") {
      e.spot = null;
      e.bubble = null;
      if (!this.atSeat(e)) this.goTo(e, e.seat.tx, e.seat.ty);
    } else if (status === "sick") {
      e.bubble = null;
      this.restOnSofa(e);
    } else if (status === "idle" && reason === "interrupted") {
      e.bubble = null;
      e.restUntil = now + rand(6000, 15000);
    } else if (status === "idle" && (prev === "working" || prev === "waiting")) {
      e.bubble = { kind: "done", until: now + 4000 };
      e.restUntil = now + rand(9000, 22000);
      this.celebrateDone(e, now);
    }
    if (status === "error") this.comfort(e, now);
  }

  // Off to the lounge sofa (or any free seat) to rest until it passes; stays at the desk if nothing is free.
  restOnSofa(e) {
    const taken = new Set(this.emps.filter((o) => o !== e && o.spot).map((o) => o.spot.key));
    const s = this.spots.find((x) => x.group === "sofa" && !taken.has(x.key)) || this.spots.find((x) => x.anim === "sitfree" && !taken.has(x.key));
    if (s && this.goToSpot(e, s)) e.spot = s;
    else { e.spot = null; this.goTo(e, e.seat.tx, e.seat.ty); }
  }

  // Meeting on: participants gather in the meeting room; `hands` = ids with a raised hand. null ends it.
  setMeeting(ids, hands = []) {
    const inRoom = new Set(ids || []);
    const raised = new Set(hands);
    this.meetingOn = inRoom.size > 0;
    const now = performance.now();
    for (const e of this.emps) {
      e.hand = raised.has(e.id);
      if (inRoom.has(e.id)) {
        if (e.meet) continue;
        e.meet = true;
        e.bubble = null;
        e.spot = null;
      } else if (e.meet) {
        e.meet = false;
        e.spot = null;
        this.goTo(e, e.seat.tx, e.seat.ty);
        e.restUntil = now + rand(9000, 22000);
      } else if (this.meetingOn && e.spot && e.spot.meet) {
        // somebody idling in the meeting room makes way
        e.spot = null;
        this.goTo(e, e.seat.tx, e.seat.ty);
        e.restUntil = now + rand(9000, 22000);
      }
    }
    this.assignMeetingSpots();
  }

  // Everybody in the meeting without a place takes the first free chair / standing spot (chairs come first).
  assignMeetingSpots() {
    for (const e of this.emps) {
      if (!e.meet || e.spot) continue;
      const taken = new Set(this.emps.filter((o) => o !== e && o.spot).map((o) => o.spot.key));
      const s = this.meetingSpots.find((x) => !taken.has(x.key));
      if (s && this.goToSpot(e, s)) e.spot = s;
    }
  }

  setUnread(id, n) { const e = this.emps.find((x) => x.id === id); if (e) e.unread = n; }
  setSelected(id) { this.selected = id; }
  setOffline(v) { this.offline = v; }

  portrait(id) {
    const e = this.emps.find((x) => x.id === id);
    return e ? this.renderStyle === "smooth" ? window.POSmooth.portrait(e) : portraitOf(e) : "";
  }

  fit() {
    const stage = this.canvas.parentElement.parentElement;
    const cs = getComputedStyle(stage);
    const cw = stage.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const roster = stage.querySelector(".roster");
    const rosterH = roster && getComputedStyle(roster).display !== "none" ? Math.max(roster.offsetHeight, 36) + 14 : 0;
    const bar = stage.querySelector(".layout-bar"); // the layout editor's palette under the office
    const barH = bar && !bar.hidden ? bar.offsetHeight + 12 : 0;
    const ch = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - rosterH - barH;
    const raw = Math.min(cw / LW, ch / LH);
    // 1/16 steps keep pixels crisp; cap at 2.5× for 4K screens, floor at 0.3× for phones
    this.scale = Math.max(0.3, Math.min(2.5, Math.floor(raw * 16) / 16));
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(LW * this.scale * dpr);
    this.canvas.height = Math.round(LH * this.scale * dpr);
    this.canvas.style.width = Math.round(LW * this.scale) + "px";
    this.canvas.style.height = Math.round(LH * this.scale) + "px";
    this.ctx.imageSmoothingEnabled = this.renderStyle === "smooth";
    this.labelsEl.classList.toggle("compact", this.scale < 0.8);
    this.placeRoomLabels();
  }

  // ---------- movement ----------
  atSeat(e) { return e.tx === e.seat.tx && e.ty === e.seat.ty && e.path.length === 0; }

  isBlocked(x, y, self) {
    if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return true;
    if (this.blocked.has(key(x, y))) return true;
    if (this.freeSeats.has(key(x, y))) return true; // the chair of an empty desk
    for (const o of this.emps) {
      if (o === self) continue;
      if (o.seat.tx === x && o.seat.ty === y) return true;
      if (o.spot && o.spot.tx === x && o.spot.ty === y) return true;
      if (!o.path.length && o.tx === x && o.ty === y) return true;
    }
    return false;
  }

  goToSpot(e, s) {
    if (!s.via) return this.goTo(e, s.tx, s.ty);
    if (e.tx === s.tx && e.ty === s.ty) return true;
    if (!this.goTo(e, s.via[0], s.via[1])) return false;
    e.path.push({ tx: s.tx, ty: s.ty });
    return true;
  }

  goTo(e, tx, ty) {
    const start = key(e.tx, e.ty);
    const goal = key(tx, ty);
    if (start === goal) { e.path = []; return true; }
    const prev = new Map([[start, null]]);
    const queue = [[e.tx, e.ty]];
    while (queue.length) {
      const [cx, cy] = queue.shift();
      if (key(cx, cy) === goal) break;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx, ny = cy + dy, k = key(nx, ny);
        if (prev.has(k) || (this.isBlocked(nx, ny, e) && k !== goal)) continue;
        prev.set(k, key(cx, cy));
        queue.push([nx, ny]);
      }
    }
    if (!prev.has(goal)) return false;
    const path = [];
    for (let k = goal; k !== start; k = prev.get(k)) {
      const [x, y] = k.split(",").map(Number);
      path.push({ tx: x, ty: y });
    }
    e.path = path.reverse();
    return true;
  }

  freeSpot(e) {
    const taken = new Set(this.emps.filter((o) => o !== e && o.spot).map((o) => o.spot.key));
    const options = this.spots.filter((s) => !taken.has(s.key) && !(this.meetingOn && s.meet));
    return options.length ? this.pickSpot(e, options) : null;
  }

  update(dt, now) {
    this.tickEvents(now);
    if (this.particles.length) {
      for (const p of this.particles) { p.vy += 260 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.98; p.life -= dt; p.rot += p.vr * dt; }
      this.particles = this.particles.filter((p) => p.life > 0 && p.y < LH + 8);
    }
    this.updateLife(now);
    for (const e of this.emps) {
      if (e.bubble && now > e.bubble.until) e.bubble = null;
      if (this.lifeTick(e, now)) continue;
      if (e.path.length) {
        const next = e.path[0];
        const gx = next.tx * TILE, gy = next.ty * TILE;
        const dx = gx - e.x, dy = gy - e.y;
        const dist = Math.hypot(dx, dy);
        const step = WALK_SPEED * dt;
        e.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up";
        if (dist <= step) {
          e.x = gx; e.y = gy; e.tx = next.tx; e.ty = next.ty;
          e.path.shift();
          if (!e.path.length) this.arrived(e, now);
        } else {
          e.x += (dx / dist) * step;
          e.y += (dy / dist) * step;
        }
        e.walkDist += step;
        e.anim = "walk";
        continue;
      }
      if (this.atSeat(e)) {
        e.dir = "down";
        e.anim = e.status === "working" ? "type" : e.status === "waiting" ? "wave" : e.status === "error" || e.status === "sick" ? "slump" : "sit";
        // idle at the desk: now and then pick up the mug and take a sip
        if (e.anim === "sit") {
          if (e.sipping && now - e.sipping < 2600) e.anim = "sip";
          else if (e.sipping) { e.sipping = 0; e.sipAt = now + rand(12000, 32000); }
          else if (now > (e.sipAt ?? 0)) { e.sipping = now; e.anim = "sip"; }
        } else e.sipping = 0;
        this.deskLife(e, now);
      } else if (e.spot) {
        e.dir = e.spot.dir;
        e.anim = e.spot.anim;
      } else {
        e.anim = "stand";
      }
      this.lifeApply(e, now);
      this.lifeTalk(e, now);
      if (e.meet) continue;
      if (e.status === "idle" && now > e.restUntil) this.decideIdle(e, now);
      if (e.status !== "idle" && e.status !== "sick" && !this.atSeat(e)) this.goTo(e, e.seat.tx, e.seat.ty);
    }
  }

  arrived(e, now) {
    if (this.atSeat(e)) { e.dir = "down"; e.spot = null; }
    if (e.entering && this.atSeat(e)) { e.entering = false; this.burst(e.x + 16, e.y + 8, 60); e.bubble = { kind: "party", until: now + 4000 }; }
    e.restUntil = now + rand(8000, 20000);
    this.arrivedExtra(e, now);
  }

  // Confetti burst at a logical point.
  burst(x, y, n = 40) {
    if (REDUCED_MOTION.matches) return;
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4, sp = 90 + Math.random() * 170;
      this.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 40, life: 1.6 + Math.random() * 1.2, col: CONFETTI[i % CONFETTI.length], w: 2 + Math.floor(Math.random() * 3), h: 2 + Math.floor(Math.random() * 3), rot: Math.random() * 6, vr: (Math.random() - 0.5) * 12 });
    }
  }
  celebrate(id) { const e = this.emps.find((x) => x.id === id); if (e) this.burst(e.x + 16, e.y + 8, 60); }

  decideIdle(e, now) {
    if (this.tryNap(e, now)) return;
    const goSpot = this.atSeat(e) ? Math.random() < 0.6 : Math.random() < 0.45;
    if (goSpot) {
      const s = this.freeSpot(e);
      if (s && this.goToSpot(e, s)) { e.spot = s; return; }
    }
    e.spot = null;
    this.goTo(e, e.seat.tx, e.seat.ty);
    e.restUntil = now + rand(8000, 20000);
  }

  // ---------- input ----------
  toLogical(ev) {
    const r = this.canvas.getBoundingClientRect();
    return { x: (ev.clientX - r.left) / this.scale, y: (ev.clientY - r.top) / this.scale };
  }

  hitTest(ev) {
    const p = this.toLogical(ev);
    let best = null, bestD = 1e9;
    for (const e of this.emps) {
      const cx = e.x + 16, cy = e.y - 4;
      if (p.x >= e.x - 8 && p.x <= e.x + 40 && p.y >= e.y - 36 && p.y <= e.y + 36) {
        const d = Math.hypot(p.x - cx, p.y - cy);
        if (d < bestD) { best = e.id; bestD = d; }
      }
    }
    return best;
  }

  onMove(ev) {
    this.hovered = this.readOnly ? null : window.POR.get(this.renderStyle).hit(this, ev);
    this.canvas.classList.toggle("hover", !!this.hovered);
  }

  // ---------- render ----------
  start() {
    const loop = (now) => {
      const dt = Math.min(0.05, (now - this.last) / 1000);
      requestAnimationFrame(loop);
      if (document.hidden) { this.last = now; return; }
      if (REDUCED_MOTION.matches && now - this.last < (this.renderStyle === "smooth" ? 1000 / 30 - 1 : 200)) return;
      this.last = now;
      this.update(dt, now);
      this.draw(now);
    };
    requestAnimationFrame(loop);
  }

  draw(t) {
    const renderer = window.POR.get(this.renderStyle);
    renderer.drawFrame({ t, office: this, employees: this.emps });
    this.placeEmployeeLabels();
  }

  placeEmployeeLabels() {
    for (const e of this.emps) {
      const el = this.labelEls.get(e.id);
      if (!el) continue;
      el.style.left = (e.x + 16) * this.scale + "px";
      el.style.top = (e.y + TILE + (this.atSeat(e) ? 30 : 2)) * this.scale + "px";
      el.classList.toggle("selected", e.id === this.selected);
    }
  }
}

// ---------- idle life: personalities, small acts, chats, reactions ----------
// e.act = { kind, anim, hold, t0, until, ... }: `hold` acts take the character over (chat, hop, cheer, clap, pat);
// the others (stretch, yawn, doze, paper) only override the pose while the character stays put.
const LIFE_SEATED = ["stretch", "yawn", "doze", "clapsit"]; // seated poses at the desk
const TRAITS = ["coffee", "nightowl", "social", "perfectionist", "green", "dreamer"];
// spots: spot-weight multipliers; chat / doze: probability multipliers
const TRAIT_LIFE = {
  coffee: { spots: { coffee: 4, brew: 5, fridge: 1.5 }, chat: 1, doze: 0.7 },
  nightowl: { spots: { sofaL: 2, sofaR: 2, window: 1.5 }, chat: 0.9, doze: 2.5 },
  social: { spots: { coffee: 2, fridge: 2, water: 2.5, stoolL: 1.5, stoolR: 1.5 }, chat: 2.5, doze: 0.6 },
  perfectionist: { spots: { printer: 4, books: 3 }, chat: 0.7, doze: 0.3 },
  green: { spots: { plantK: 5, plantM: 5 }, chat: 1.1, doze: 1 },
  dreamer: { spots: { window: 4, window2: 4, books: 2 }, chat: 0.6, doze: 1.4 },
};
const STAND_ANIMS = ["stand", "drink", "think", "read", "brew", "gaze", "water"];

// Deterministic trait from the employee id (FNV-1a), cached on the object.
function traitOf(e) {
  if (!e.trait) {
    let h = 2166136261;
    const s = String(e.id ?? e.name ?? "");
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
    e.trait = TRAITS[h % TRAITS.length];
  }
  return e.trait;
}
const lifeStrings = () => (window.PO && window.PO.strings && window.PO.strings.ui && window.PO.strings.ui.life) || {};
function lifePick(arr, fallback = "") { return Array.isArray(arr) && arr.length ? arr[Math.floor(Math.random() * arr.length)] : fallback; }
// how long a balloon stays up: longer sentences need longer to read
const lifeMs = (text) => Math.min(5200, 1600 + String(text || "").length * 55);
const shuffled = (arr) => { const a = Array.isArray(arr) ? arr.filter((x) => typeof x === "string" && x) : []; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const firstName = (e) => String((e && e.name) || "").trim().split(/\s+/)[0] || "";
// {me} / {you} -> first names; tidy up what is left when a name is missing
function fillNames(text, me, you) {
  return String(text).replace(/\{me\}/g, me).replace(/\{you\}/g, you).replace(/\s+/g, " ").replace(/\s+([,.!?;:])/g, "$1").replace(/^[\s,;:]+/, "").trim();
}
// spot key -> key of ui.life.spot
const SPOT_LINE = { coffee: "coffee", fridge: "fridge", stoolL: "stool", stoolR: "stool", sofaL: "sofa", sofaR: "sofa", books: "books", printer: "printer", water: "water", window: "window", window2: "window", brew: "brew", plantK: "plant", plantM: "plant" };
const LAUGH_POSE = ["stand", "chat", "sit", "sitfree", "think", "gaze", "brew"]; // poses whose arms give way to a laughing pose
const LAUGH_AT = 1300; // a laugh after a joke lasts this long (added to the line's time)
function dayPeriod() {
  const h = poHour();
  return h >= 5 && h < 11 ? "morning" : h >= 11 && h < 15 ? "noon" : h >= 15 && h < 21 ? "evening" : "night";
}
function faceDir(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  return Math.abs(dx) > 6 ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up";
}
const lifeNight = () => { const h = new Date().getHours(); return h >= 20 || h < 6; };
function dozeChance(e) {
  const k = TRAIT_LIFE[traitOf(e)].doze;
  return traitOf(e) === "nightowl" ? k * (lifeNight() ? 0.15 : 1) : k * (lifeNight() ? 1.3 : 1);
}

Object.assign(Office.prototype, {
  // weighted pick: the personality decides where somebody likes to hang out
  pickSpot(e, options) {
    const w = TRAIT_LIFE[traitOf(e)].spots;
    const ws = options.map((s) => w[s.wk || s.key] || 1);
    let r = Math.random() * ws.reduce((a, c) => a + c, 0);
    for (let i = 0; i < options.length; i++) { r -= ws[i]; if (r <= 0) return options[i]; }
    return options[options.length - 1];
  },

  say(e, text, ms) { if (text) e.say = { text, until: performance.now() + (ms || lifeMs(text)) }; },

  // Laugh for `ms` with a fade in / out. Poses differ for standing and seated people; `v` forces a variant.
  startLaugh(e, now, ms, o = {}) {
    if (!e) return;
    const pool = e.anim === "sit" ? ["mouth", "tear", "slap"] : e.anim === "sitfree" ? ["mouth", "belly", "slap", "tear"] : ["arms", "belly", "knee", "tear"];
    e.laughing = { t0: now, ms, amp: o.amp == null ? 1 : o.amp, v: o.v || lifePick(pool) };
    if (o.text !== false) this.say(e, lifePick(lifeStrings().laugh), ms); // picked once per laugh, so it never flickers
  },

  endAct(e, now, restore = true) {
    e.errand = null;
    const a = e.act;
    if (!a) return;
    e.act = null;
    if (a.kind === "chat") {
      if (e.laughing) e.laughing = null;
      e.chatCool = now + rand(15000, 30000);
      if (restore && a.path && a.path.length && !e.path.length) e.path = a.path;
      else if (!e.path.length && !e.spot && !this.atSeat(e)) e.restUntil = now + rand(1200, 4500);
      const p = this.emps.find((x) => x.id === a.partner);
      if (p && p.act && p.act.kind === "chat" && p.act.partner === e.id) this.endAct(p, now, restore);
    } else if (a.kind === "pat") {
      const v = this.emps.find((x) => x.id === a.victim);
      if (v && v.status === "error" && a.reply) this.say(v, a.reply.text);
      if (!e.path.length && !e.spot && !this.atSeat(e)) e.restUntil = now + rand(800, 2500);
    }
  },

  // Two idle colleagues who end up near each other stop for a standing chat.
  updateLife(now) {
    if (now - (this.lifeCheck || 0) < 350) return;
    this.lifeCheck = now;
    const ready = this.emps.filter((e) => this.chatReady(e, now));
    for (let i = 0; i < ready.length; i++) {
      for (let j = i + 1; j < ready.length; j++) {
        const a = ready[i], b = ready[j];
        if (a.act || b.act || Math.hypot(a.x - b.x, a.y - b.y) > 64) continue;
        const p = Math.min(0.9, 0.35 * TRAIT_LIFE[traitOf(a)].chat * TRAIT_LIFE[traitOf(b)].chat);
        if (Math.random() < p) this.startChat(a, b, now);
      }
    }
  },

  chatReady(e, now) {
    if (e.status !== "idle" || e.meet || e.entering || e.act || e.errand || e.sipping || (e.chatCool || 0) > now) return false;
    if (e.path.length) return true;
    if (this.atSeat(e)) return false;
    return !e.spot || STAND_ANIMS.includes(e.spot.anim);
  },

  // Picks a conversation from ui.life.convos: not one of the pair's last ~15, nor of the last ones anywhere.
  // Returns the script { ev: [{ at, k: "say" | "laugh", spk, txt, ms }], i, total }, or null without content.
  convoFor(a, b, wantLaugh) {
    const all = lifeStrings().convos;
    if (!Array.isArray(all) || !all.length) return null;
    const has = (c, re) => c.some((x) => typeof x === "string" && re.test(x.trim()));
    const ok = (c) => Array.isArray(c) && has(c, /./) && (!wantLaugh || has(c, /^~/));
    const pk = [a.id, b.id].sort().join("|");
    const pair = this.convoPair || (this.convoPair = new Map());
    const rec = pair.get(pk) || [], glob = this.convoGlobal || (this.convoGlobal = []);
    const n = all.length, kp = Math.min(15, n - 1), kg = Math.min(30, n >> 1);
    const pr = kp > 0 ? rec.slice(-kp) : [], gl = kg > 0 ? glob.slice(-kg) : [];
    let pick = -1;
    for (const strict of [true, false]) {
      for (let i = 0; i < 80 && pick < 0; i++) {
        const j = Math.floor(Math.random() * n);
        if (ok(all[j]) && !pr.includes(j) && (!strict || !gl.includes(j))) pick = j;
      }
      if (pick >= 0) break;
    }
    if (pick < 0) pick = all.findIndex(ok);
    if (pick < 0) return null;
    rec.push(pick); if (rec.length > 40) rec.shift(); pair.set(pk, rec);
    glob.push(pick); if (glob.length > 60) glob.shift();
    const names = [firstName(a), firstName(b)];
    const ev = []; let at = 300;
    all[pick].forEach((raw, i) => {
      if (typeof raw !== "string" || !raw.trim()) return;
      const laugh = raw.trim().startsWith("~"), spk = i % 2;
      const txt = fillNames(raw.trim().replace(/^~\s*/, ""), names[spk], names[1 - spk]);
      if (!txt) return;
      const speech = 1800 + txt.length * 55;
      ev.push({ at, k: "say", spk, txt, ms: speech - 100 });
      if (laugh) ev.push({ at: at + speech, k: "laugh", spk });
      at += speech + (laugh ? LAUGH_AT : 0) + 150;
    });
    return ev.length ? { ev, i: 0, total: at + 300 } : null;
  },

  startChat(a, b, now, opts = {}) {
    let c = this.convoFor(a, b, opts.laugh);
    if (!c) c = { ev: [0, 1, 0, 1].map((spk, i) => ({ at: 300 + i * 2000, k: "say", spk, txt: "...", ms: 1800 })), i: 0, total: 8600 }; // no content: dots
    for (const [x, y, lead] of [[a, b, true], [b, a, false]]) {
      x.act = { kind: "chat", anim: "chat", hold: true, t0: now, until: now + c.total, partner: y.id, path: x.path, lead, convo: c };
      x.path = [];
      x.dir = faceDir(x, y);
    }
  },

  // One step of a conversation script (run by the leader): a line in the speaker's balloon, or the laugh after a joke.
  convoStep(a, b, ev, c, now) {
    const sp = ev.spk === 0 ? a : b, li = ev.spk === 0 ? b : a;
    if (ev.k === "say") {
      this.say(sp, ev.txt, ev.ms);
      li.say = null;
      c.speaker = sp.id; c.speakUntil = now + ev.ms;
      return;
    }
    c.speaker = null;
    this.startLaugh(li, now, LAUGH_AT, { amp: 1 });
    const r = Math.random(); // the joker laughs along, or only a little, or keeps a straight face
    if (r < 0.55) this.startLaugh(sp, now, LAUGH_AT, { amp: 0.9, text: Math.random() < 0.4 });
    else if (r < 0.85) this.startLaugh(sp, now, LAUGH_AT, { amp: 0.4, text: false });
  },

  // Runs before movement. Returns true when an act fully controls the character this frame.
  lifeTick(e, now) {
    if (e.laughing && now > e.laughing.t0 + e.laughing.ms) e.laughing = null;
    if (e.errand) {
      const er = e.errand, v = this.emps.find((x) => x.id === er.victim);
      if (!v || v.status !== "error" || e.status !== "idle" || now > er.until || e.act) { e.errand = null; e.restUntil = now + rand(800, 2500); }
      else if (!e.path.length) {
        e.errand = null;
        if (e.tx === er.tx && e.ty === er.ty) {
          const pr = lifePick(lifeStrings().comfortPairs, null), c1 = pr && typeof pr[0] === "string" ? pr[0] : "", c2 = pr && typeof pr[1] === "string" ? pr[1] : "";
          const m1 = c1 ? lifeMs(c1) : 0, m2 = c2 ? lifeMs(c2) : 0;
          e.act = { kind: "pat", anim: "pat", hold: true, t0: now, until: now + Math.max(3000, m1 + m2 + 600), victim: v.id, dir: faceDir(e, v), reply: c2 ? { at: now + m1 + 150, text: c2 } : null };
          this.say(e, c1, m1);
        } else e.restUntil = now + rand(800, 2500);
      }
    }
    const a = e.act;
    if (!a) return false;
    if (!a.hold) {
      if (e.path.length || now > a.until) this.endAct(e, now);
      return false;
    }
    if (now < a.t0) return false;
    if (now > a.until) { this.endAct(e, now); return false; }
    if (a.kind === "chat") {
      const p = this.emps.find((x) => x.id === a.partner);
      if (!p || !p.act || p.act.kind !== "chat" || p.status !== "idle") { this.endAct(e, now); return false; }
      e.dir = faceDir(e, p);
      const c = a.convo;
      if (a.lead && c) while (c.i < c.ev.length && now - a.t0 >= c.ev[c.i].at) this.convoStep(e, p, c.ev[c.i++], c, now);
    } else if (a.dir) e.dir = a.dir;
    if (a.kind === "pat" && a.reply && now >= a.reply.at) {
      const v = this.emps.find((x) => x.id === a.victim);
      if (v && v.status === "error") this.say(v, a.reply.text);
      a.reply = null;
    }
    e.anim = a.anim;
    return true;
  },

  // Runs after the normal pose was chosen: ambient acts at the desk / sofa / printer.
  lifeApply(e, now) {
    if (e.status !== "idle" || e.meet) { if (e.act && !e.act.hold) this.endAct(e, now); return; }
    let a = e.act;
    if (a && !a.hold) {
      if (e.sipping || a.spot !== (e.spot || null) || now > a.until) { this.endAct(e, now); a = null; }
      else { if (a.dir) e.dir = a.dir; e.anim = a.anim === "doze" && e.anim === "sitfree" ? "dozefree" : a.anim; return; }
    }
    if (a || e.errand) return;
    const trait = traitOf(e);
    if (trait === "coffee" && e.anim === "sit" && e.sipAt - now > 18000) e.sipAt = now + rand(5000, 15000);
    // printer: pick up the page and read it
    if (e.spot && e.spot.wk === "printer" && e.lifeSpot !== e.spot) {
      e.lifeSpot = e.spot;
      if (Math.random() < (trait === "perfectionist" ? 1 : 0.7)) { e.act = { kind: "paper", anim: "paper", dir: "down", t0: now, until: now + rand(5000, 8500), spot: e.spot }; return; }
    }
    if (e.spot === null || e.spot === undefined) e.lifeSpot = null;
    if (e.lifeAt == null) e.lifeAt = now + rand(6000, 18000);
    if (now < e.lifeAt || e.sipping) return;
    e.lifeAt = now + rand(9000, 24000);
    let kind = null;
    if (e.anim === "sit") {
      const opts = [["stretch", 3], ["yawn", 3], ["doze", 2 * dozeChance(e)]];
      let r = Math.random() * opts.reduce((s, o) => s + o[1], 0);
      for (const [k, w] of opts) { r -= w; if (r <= 0) { kind = k; break; } }
    } else if (e.anim === "sitfree" && Math.random() < 0.6 * dozeChance(e)) kind = "doze";
    if (!kind) return;
    const dur = kind === "doze" ? rand(7000, 12000) : kind === "yawn" ? 1900 : 2300;
    e.act = { kind, anim: kind === "doze" && e.anim === "sitfree" ? "dozefree" : kind, t0: now, until: now + dur, spot: e.spot || null };
    e.anim = e.act.anim;
  },

  // Small talk to oneself: delayed lines (applause, events), a mutter on reaching a spot, the odd greeting for the time of day.
  lifeTalk(e, now) {
    if (e.status !== "idle" || e.meet || e.entering) return;
    const S = lifeStrings();
    if (e.sayLater && now >= e.sayLater.at) { const s = e.sayLater; e.sayLater = null; if (!e.say) this.say(e, s.text); }
    if (e.say || e.act || e.errand || e.path.length || e.sipping) return;
    const sp = e.spot;
    if (!sp) e.spotTalk = null;
    else if (!sp.evt && e.napSpot !== sp) {
      // at most two tries per stay, ~35% each
      if (!e.spotTalk || e.spotTalk.spot !== sp) e.spotTalk = { spot: sp, n: 0, at: now + rand(1500, 4500) };
      const st = e.spotTalk;
      if (st.n < 2 && now >= st.at) {
        st.n++; st.at = now + rand(6000, 14000);
        if (Math.random() < 0.35) this.say(e, lifePick((S.spot || {})[SPOT_LINE[sp.wk || sp.key]]));
      }
      return;
    }
    if (e.timeAt == null) e.timeAt = now + rand(40000, 120000);
    if (now >= e.timeAt) {
      e.timeAt = now + rand(120000, 300000);
      if (Math.random() < 0.6) this.say(e, lifePick((S.time || {})[dayPeriod()]));
    }
  },

  // A line about the office event: each person draws a different one from a shuffled deck.
  eventLine(kind) {
    const ev = this.evt;
    if (!ev) return "";
    const deck = ev.deck || (ev.deck = {});
    if (!deck[kind] || !deck[kind].length) deck[kind] = shuffled(((lifeStrings().event || {})[kind]));
    return deck[kind].pop() || "";
  },

  // per-frame visual modifiers for drawing: hop offset, who is talking, laugh intensity (0 = none .. 1), its variant and age
  lifeVis(e, t) {
    const a = e.act, v = { lift: 0, talk: false, laugh: 0, lk: "", lt: 0 };
    const L = e.laughing;
    if (L && t >= L.t0 && e.anim !== "walk") {
      const p = (t - L.t0) / L.ms;
      if (p < 1) {
        const env = REDUCED_MOTION.matches ? 1 : p < 0.15 ? p / 0.15 : p > 0.7 ? (1 - p) / 0.3 : 1; // builds up, holds, dies down
        v.laugh = env * L.amp < 0.05 ? 0 : env * L.amp;
        v.lk = L.v; v.lt = t - L.t0;
        if (v.laugh > 0.5 && L.v === "arms" && !REDUCED_MOTION.matches) v.lift = -(Math.floor(t / 110) % 2);
      }
    }
    if (!a || t < a.t0) return v;
    if (a.kind === "chat") {
      const c = a.convo;
      v.talk = !!c && c.speaker === e.id && t < c.speakUntil && !v.laugh;
    } else if (!REDUCED_MOTION.matches) {
      const el = t - a.t0;
      if (a.kind === "hop" && a.anim === "hop") v.lift = -Math.round(Math.abs(Math.sin(el / 130)) * 7);
      else if (a.kind === "cheer") v.lift = -Math.round(Math.abs(Math.sin(el / 160)) * 6);
    }
    return v;
  },

  // Somebody clicked a character: a hop / wave and a short line in the personality's voice.
  react(id) {
    const e = this.emps.find((x) => x.id === id);
    if (!e) return;
    const now = performance.now();
    const S = lifeStrings();
    this.say(e, lifePick((S.lines || {})[traitOf(e)], lifePick(S.click)));
    if (e.status !== "idle" || e.meet || e.path.length || e.act || e.errand) return;
    const seat = this.atSeat(e);
    if (seat) { e.sipping = 0; e.act = { kind: "hop", anim: "wave", hold: true, t0: now, until: now + 1500, dir: "down" }; }
    else if (!e.spot || e.spot.anim !== "sitfree") e.act = { kind: "hop", anim: "hop", hold: true, t0: now, until: now + 1500, dir: "down" };
  },

  // Job finished: victory pose at the desk, nearby idle colleagues applaud.
  celebrateDone(e, now) {
    if (e.path.length || !this.atSeat(e) || e.act) return;
    e.act = { kind: "cheer", anim: "cheer", hold: true, t0: now, until: now + 2400, dir: "down" };
    e.restUntil = Math.max(e.restUntil, now + 3000);
    this.burst(e.x + 16, e.y - 4, 14);
    this.say(e, lifePick(lifeStrings().done));
    const claps = shuffled(lifeStrings().applause);
    for (const o of this.emps) {
      if (o === e || o.status !== "idle" || o.meet || o.act || o.errand || o.path.length || o.sipping) continue;
      if (Math.hypot(o.x - e.x, o.y - e.y) > 230) continue;
      const seat = this.atSeat(o);
      if (!seat && o.spot && o.spot.anim === "sitfree") continue;
      const start = now + rand(200, 800), until = start + 2000 + rand(0, 600);
      o.act = { kind: "clap", anim: seat ? "clapsit" : "clap", hold: true, t0: start, until, dir: seat ? "down" : faceDir(o, e) };
      o.restUntil = Math.max(o.restUntil, until + 500);
      if (claps.length && Math.random() < 0.6) o.sayLater = { at: start + rand(300, 900), text: claps.pop() };
    }
  },

  // A task failed: the nearest idle colleague walks over and puts a hand on the shoulder.
  comfort(e, now) {
    let best = null, bd = 1e9;
    for (const o of this.emps) {
      if (o === e || o.status !== "idle" || o.meet || o.entering || o.act || o.errand || o.path.length || o.sipping) continue;
      const d = Math.hypot(o.x - e.x, o.y - e.y);
      if (d < bd) { best = o; bd = d; }
    }
    if (!best) return;
    for (const dx of [1, -1]) {
      const tx = e.seat.tx + dx, ty = e.seat.ty;
      if (this.isBlocked(tx, ty, best)) continue;
      const spot = best.spot;
      if (this.goTo(best, tx, ty)) { best.spot = null; best.errand = { victim: e.id, tx, ty, until: now + 30000 }; return; }
      best.spot = spot;
    }
  },
});

// ---------- day cycle & office events ----------
// Night: a dim blue layer over the whole office, and idle people sometimes doze on the lounge sofa.
// Events: every few minutes something small happens (pizza, cake, printer jam, blackout). Only idle people react;
// anyone who starts working goes straight back to the desk (setStatus clears the event spot). Switch: localStorage po.events.
const officeEventsOn = () => { try { return localStorage.getItem("po.events") !== "0"; } catch { return true; } };

const EVENT_KINDS = ["pizza", "cake", "printer", "blackout"];
// Where people gather comes from the furniture (POLayout events): the tiles around a round table (pizza / cake), around a printer (jam).
// No table or no printer in the office: that event is simply skipped.

Object.assign(Office.prototype, {
  isNapping(e) { return !!e.napSpot && e.napSpot === e.spot && e.status === "idle" && !e.path.length; },

  // At night an idle employee may curl up on a free sofa seat for a while.
  tryNap(e, now) {
    if (!isNight() || e.meet || this.evt || Math.random() > 0.5) return false;
    const taken = new Set(this.emps.filter((o) => o !== e && o.spot).map((o) => o.spot.key));
    const s = this.spots.find((x) => x.group === "sofa" && !taken.has(x.key));
    if (!s || !this.goToSpot(e, s)) return false;
    e.spot = s; e.napSpot = s;
    return true;
  },

  arrivedExtra(e, now) {
    if (e.napSpot && e.napSpot === e.spot) e.restUntil = now + rand(30000, 70000);
    else if (e.spot?.evt) {
      e.restUntil = Math.max(e.restUntil, this.evt ? this.evt.until : now);
      if (e.spot.evt === "pizza" || e.spot.evt === "cake") e.bubble = { kind: "party", until: now + 3000 };
      const text = Math.random() < 0.6 ? this.eventLine(e.spot.evt) : "";
      if (text && !e.sayLater) e.sayLater = { at: now + rand(300, 1400), text };
    }
  },

  tickEvents(now) {
    if (this.evNext == null) this.evNext = now + rand(3 * 60000, 8 * 60000);
    if (this.evt) {
      if (now > this.evt.until || !officeEventsOn()) this.endEvent(now);
      return;
    }
    if (now < this.evNext) return;
    if (!officeEventsOn() || this.offline || this.meetingOn || !this.emps.length) { this.evNext = now + 30000; return; }
    const kind = EVENT_KINDS[Math.floor(Math.random() * EVENT_KINDS.length)];
    if (!this.startEvent(kind, now)) this.evNext = now + 30000;
  },

  // Returns false (and does nothing) when nobody idle is around to see it. Callable from the console: office.startEvent("pizza").
  startEvent(kind, now = performance.now()) {
    if (this.evt || !EVENT_KINDS.includes(kind)) return false;
    const idle = this.emps.filter((e) => e.status === "idle" && !e.meet && !e.entering);
    if (!idle.length) return false;
    const ev = { kind, t0: now, until: now + (kind === "blackout" ? 5000 : rand(22000, 32000)) };
    this.evt = ev; // eventLine() reads it
    if (kind === "blackout") {
      idle.forEach((e, i) => {
        e.restUntil = Math.max(e.restUntil, ev.until + 1000);
        const text = this.eventLine(kind);
        if (text && i < 5) e.sayLater = { at: now + 500 + i * 700 + rand(0, 400), text };
      });
    } else {
      const sites = (kind === "printer" ? this.scene.build.events.printer : this.scene.build.events.food).filter((s) => s.tiles.length).sort(() => Math.random() - 0.5);
      let n = 0;
      for (const site of sites) {
      ev.site = site;
      const tiles = site.tiles;
      for (const e of idle.sort(() => Math.random() - 0.5)) {
        if (n >= (kind === "printer" ? 2 : 4)) break;
        const tile = tiles.find(([x, y]) => !this.isBlocked(x, y, e));
        if (!tile) break;
        const was = e.spot;
        const spot = { key: "evt" + n, tx: tile[0], ty: tile[1], dir: "up", anim: kind === "printer" ? "think" : "stand", evt: kind };
        e.spot = spot;
        if (this.goToSpot(e, spot)) {
          e.bubble = null; e.napSpot = null;
          const text = this.eventLine(kind);
          if (text) e.sayLater = { at: now + 300 + n * 800 + rand(0, 500), text };
          n++;
        } else e.spot = was;
      }
      if (n) break;
      }
      if (!n) { this.evt = null; return false; }
    }
    this.evNext = now + rand(3 * 60000, 8 * 60000);
    if (typeof toast === "function") toast(t("ui.events." + kind));
    return true;
  },

  endEvent(now) {
    this.evt = null;
    for (const e of this.emps) if (e.spot?.evt) { e.spot = null; e.restUntil = now + rand(1000, 5000); }
  },

  // Table / printer props, depth-sorted with the rest of the scene.
  eventItems(t) {
    const ev = this.evt;
    if (!ev || ev.kind === "blackout" || !ev.site) return [];
    const s = ev.site;
    if (ev.kind === "printer") return [{ y: (s.ty + 1) * TILE + 24, draw: (b) => drawPrinterJam(b, s.tx * TILE, s.ty * TILE, t) }];
    return [{ y: s.ty * TILE + 30, draw: (b) => (ev.kind === "pizza" ? drawPizza : drawCake)(b, (s.tx + 1) * TILE, s.ty * TILE + 10, t) }];
  },
});

window.Office = Office;
