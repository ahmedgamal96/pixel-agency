import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const shortcut = /\.(gshortcut|shortcut|alias|webloc|url|lnk|gdoc|gsheet|gslides)$/i;
const inside = (root: string, file: string) => file === root || file.startsWith(root + path.sep);
export const relativeClientPath = (raw: unknown): raw is string => typeof raw === "string" && raw.length <= 600 && !!raw &&
  !path.isAbsolute(raw) && !/[\\\u0000-\u001f\u007f]/.test(raw) && raw.split("/").every(p => p && p !== "." && p !== ".." && !shortcut.test(p));

export function checkClientPath(root: string, rel: string, mode: "read" | "write" = "read"): string {
  if (!relativeClientPath(rel)) throw Error("مسار مرفوض. استخدم مسار نسبي جوّه مجلد العميل.");
  const base = fs.realpathSync(root);
  if (base !== root || !fs.lstatSync(base).isDirectory()) throw Error("مجلد العميل اتغيّر.");
  const parts = rel.split("/");
  let current = base;
  for (let i = 0; i < parts.length; i++) {
    current = path.join(current, parts[i]);
    const st = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!st && mode === "write") return path.join(current, ...parts.slice(i + 1));
    if (!st) throw Error("الملف مش موجود داخل مجلد العميل.");
    if (st.isSymbolicLink() || (i < parts.length - 1 && !st.isDirectory()) || !inside(base, fs.realpathSync(current))) {
      throw Error("مسار أو Shortcut خارج مجلد العميل.");
    }
  }
  return current;
}

export function mkdirClient(root: string, rel: string) {
  const segments = rel.split("/");
  for (let i = 1; i <= segments.length; i++) {
    const part = segments.slice(0, i).join("/");
    const dir = checkClientPath(root, part, "write");
    try { fs.mkdirSync(dir, { mode: 0o750 }); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
    if (!fs.lstatSync(checkClientPath(root, part)).isDirectory()) throw Error("مسار التسليم لازم يكون مجلد.");
  }
}

export function saveClientFile(root: string, directory: string, name: string, bytes: Buffer | string) {
  if (!relativeClientPath(name) || name.includes("/") || name.length > 180 || name.startsWith(".")) throw Error("اسم ملف التسليم غير صالح.");
  mkdirClient(root, directory);
  const { name: stem, ext } = path.parse(name);
  for (let n = 1; n <= 1000; n++) {
    const rel = directory + "/" + (n === 1 ? name : `${stem} v${n}${ext}`);
    const file = checkClientPath(root, rel, "write");
    let fd: number;
    try { fd = fs.openSync(file, "wx", 0o640); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") continue; throw e; }
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    return rel;
  }
  throw Error("مفيش اسم ملف متاح للتسليم.");
}

export async function readClientBytes(root: string, rel: string, timeout = 60_000, max = 8 * 1024 * 1024) {
  const file = checkClientPath(root, rel);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > max) throw Error("حجم الملف أكبر من المسموح أو المسار مجلد.");
  // Drive's FileProvider can stall a kernel read. Keep it out of the office process.
  const reader = "const fs=require('node:fs'); const fd=fs.openSync(process.argv[1],fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);const max=+process.argv[2];const buf=Buffer.alloc(max+1);let n=0,c;while(n<buf.length&&(c=fs.readSync(fd,buf,n,buf.length-n,null)))n+=c;fs.closeSync(fd);if(n>max)process.exit(4);process.stdout.write(buf.subarray(0,n));";
  try {
    const { stdout } = await run(process.execPath, ["-e", reader, file, String(max)], { timeout, maxBuffer: max + 2048, encoding: "buffer", killSignal: "SIGKILL" });
    if (checkClientPath(root, rel) !== file) throw Error("file changed");
    return stdout;
  } catch { throw Error(`ملف مش متاح أوفلاين: ${path.basename(rel)}`); }
}

export function codexClientProfile(clientsRoot: string, extra: string[] = [], workspace?: string) {
  if (process.platform !== "darwin" || !fs.existsSync("/usr/bin/sandbox-exec")) throw Error("Client isolation needs the macOS sandbox.");
  const encode = (root: string) => JSON.stringify(root.normalize("NFC"));
  const codeHome = process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
  // Keep the CLI's session files available without opening the rest of the user's home to its shell.
  const allowed = [codeHome, ...(workspace ? [workspace] : [])].map(root => `(require-not (subpath ${encode(root)}))`).join("");
  return "(version 1)(allow default)" +
    `(deny file-read* file-write* (require-all (subpath ${encode(os.homedir())}) ${allowed}))` +
    [...new Set([clientsRoot, ...extra])].map(root => `(deny file-read* file-write* (subpath ${encode(root)}))`).join("");

}
