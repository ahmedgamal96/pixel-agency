import assert from "node:assert/strict";
import fs from "node:fs";
const read = file => fs.readFileSync(new URL("../" + file, import.meta.url), "utf8");
const tokens = JSON.parse(read("design/tokens.json"));
assert.deepEqual(Object.keys(tokens.color.light).sort(), Object.keys(tokens.color.dark).sort());
const luminance = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255)
  .map(x => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
  .reduce((sum, x, i) => sum + x * [.2126, .7152, .0722][i], 0);
const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
for (const theme of ["light", "dark"]) {
  for (const [status, ink] of Object.entries(tokens.statusInk[theme])) {
    assert.ok(contrast(ink, tokens.color[theme].bg) >= 3, `${theme}: ${status} ring`);
    assert.ok(contrast(ink, theme === "light" ? tokens.statusSoft[status] : tokens.color.dark.surfaceMuted) >= 4.5, `${theme}: ${status} text`);
  }
}
const css = read("web/tokens.css");
assert.equal(css, read("admin/src/styles/tokens.css"));
for (const category of ["light", "dark"]) for (const value of Object.values(tokens.color[category])) assert.ok(css.includes(value));
for (const n of tokens.space) assert.ok(css.includes(`--s-${n}: ${n}px`));
for (const [key, value] of Object.entries(tokens.motion)) assert.ok(css.includes(`--m-${key}: ${value}ms`));
for (const [key, value] of Object.entries(tokens.radius)) assert.ok(css.includes(`--r-${key}: ${value}px`));
console.log("Phase 6 tokens and status contrast OK");
