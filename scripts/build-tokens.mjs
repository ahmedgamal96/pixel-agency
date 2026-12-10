import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const tokens = JSON.parse(await readFile(new URL("../design/tokens.json", import.meta.url), "utf8"));
const kebab = (key) => key.replace(/[A-Z]/g, ch => "-" + ch.toLowerCase());
const vars = (prefix, values, unit = "") => Object.entries(values).map(([key, value]) => `  --${prefix}-${kebab(key)}: ${value}${unit};`).join("\n");
const root = [
  vars("c", tokens.color.light), vars("status", tokens.status), vars("status-soft", tokens.statusSoft),
  vars("status-ink", tokens.statusInk.light), vars("r", tokens.radius, "px"),
  vars("s", Object.fromEntries(tokens.space.map(n => [n, n])), "px"),
  vars("f", { family: tokens.font.family }), vars("f", tokens.font.sizes, "px"),
  vars("weight", tokens.font.weights), vars("m", tokens.motion, "ms"),
].join("\n");
const css = `/* Generated from design/tokens.json */\n:root {\n${root}\n}\n[data-theme="dark"] {\n${vars("c", tokens.color.dark)}\n${vars("status-ink", tokens.statusInk.dark)}\n}\n`;
for (const [file, contents] of [
  ["admin/src/styles/tokens.css", css], ["web/tokens.css", css],
  ["web/render/smooth/tokens.js", `// Generated from design/tokens.json\nwindow.POSmoothTokens = ${JSON.stringify(tokens, null, 2)};\n`],
]) {
  const target = new URL("../" + file, import.meta.url);
  await mkdir(dirname(fileURLToPath(target)), { recursive: true });
  await writeFile(target, contents);
}

const fontPackage = new URL("../node_modules/@fontsource/ibm-plex-sans-arabic/", import.meta.url);
const fontDir = new URL("../web/fonts/", import.meta.url);
await mkdir(fontDir, { recursive: true });
await copyFile(new URL("LICENSE", fontPackage), new URL("LICENSE", fontDir));
const faces = [];
for (const weight of [400, 500, 600]) for (const subset of ["arabic", "latin"]) {
  const file = `ibm-plex-sans-arabic-${subset}-${weight}-normal.woff2`;
  await copyFile(new URL("files/" + file, fontPackage), new URL(file, fontDir));
  const css = await readFile(new URL(`${subset}-${weight}.css`, fontPackage), "utf8");
  faces.push(css.replace(/^.*src:.*;$/m, `  src: url("./${file}") format("woff2");`));
}
await writeFile(new URL("plex.css", fontDir), faces.join("\n"));
