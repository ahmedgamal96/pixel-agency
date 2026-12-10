import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadOffice } from "./lib/office-harness.mjs";

const files = ["web/layout.js", "web/office.js", "web/render/pixel.js", ...["tokens", "poses", "people", "world", "furniture", "overlays", "effects", "index"].map(f => `web/render/smooth/${f}.js`)];
const h = loadOffice({ files });
const before = {
  default: "3bfaebadd3874f559c9213271694ef35d7e169fd3ab59c7a2561c8cccc4324d0",
  gothic: "c2b49519bfcc869330dfd8d84578dc6c7218b2b0e4d82c53f1d52c70a0e41213",
  music: "1cbf86f204aff1c8b0434fec0c80cf4786488d02d6d41e89c4465b052b918442",
  travel: "bd178b2527ce89d1dc1fdb201730e310bc045138af6a0f7d90bb9a0a93d213c3",
  dream: "e4d42d4cb7f075fa8be579441025ce9f08538a8121ab07bcb575f7f5851d98d2",
  cheese: "d15de0fd02c53dd5f947a613861c79d3145d136300f0597b714f08d72484379e",
  football: "9939643f9b3847869e048a9536c7e7b5842ad5074b134f2fc9ebe7687f145596",
  fashion: "e92b1fdcb405d4c06d63b21cc7341fc512612a5e71de522381e1b51a0b2ac771",
};
for (const [theme, hash] of Object.entries(before)) {
  h.ctx.office = h.makeOffice();
  h.run(`office.setTheme("${theme}"); office.setEmployees([{id:"one",name:"A",role:"R",color:"#61afef",status:"idle"},{id:"two",name:"B",role:"R",color:"#98c379",status:"idle"}]); __reseed()`);
  h.calls.length = 0;
  h.run("office.draw(1234)");
  assert.equal(createHash("sha256").update(JSON.stringify(h.calls)).digest("hex"), hash, `pixel frame: ${theme}`);
  h.run('office.setRenderStyle("smooth"); office.draw(1234)');
}
h.run(`for (const type of [...Object.keys(POLayout.TYPES), "unknown"]) POSmooth.furniture(office.ctx, { type, tx: 1, ty: 1 }, "default");`);
assert.equal(h.run('POSmooth.lookOf({ hairStyle:"??", shoes:"??" }).hairStyle'), "short");
h.run(`
  office.setEmployees(Array.from({ length: 12 }, (_, id) => ({ id: String(id), name: "موظف " + id, role: "محتوى", engine: id % 2 ? "codex" : "claude", color: "#61afef", status: ["idle", "working", "waiting", "sick"][id % 4], trainee: id % 3 === 0, task: id })));
  office.setVisualBoard({ tasks: Array.from({ length: 12 }, (_, id) => ({ id, owner: String(id), status: ["doing", "review", "blocked"][id % 3], limitWaitUntil: id % 5 === 0 ? Date.now() + 60000 : undefined, stage: "self_check" })) });
  office.draw(1234);
`);
h.run(`globalThis.worldDraws = 0;
  const renderWorld = POSmooth.world;
  POSmooth.world = (...args) => { worldDraws++; return renderWorld(...args); };
  office.setRenderStyle("smooth");
  office.buildStatic();
  office.draw(1350);
  office.draw(1366);
`);
assert.equal(h.ctx.worldDraws, 1, "world must be cached between frames");
const timings = [];
for (let i = 0; i < 24; i++) {
  h.calls.length = 0;
  const start = performance.now();
  h.run(`office.draw(${1400 + i * 16})`);
  timings.push(performance.now() - start);
}
const median = timings.sort((a, b) => a - b)[12];
assert.ok(median < 16, `12-person cached frame took ${median.toFixed(2)}ms`);
console.log(`Phase 6 renderer OK · 8 pixel frames unchanged · 12 people ${median.toFixed(2)}ms median`);
