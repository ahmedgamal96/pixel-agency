import { randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { Request, Response } from "express";

const cookie = "pixel_admin";
const secret = randomBytes(32);
const loopback = (address = "") => {
  const ip = address.replace(/^::ffff:/i, "");
  return ip === "::1" || (isIP(ip) === 4 && ip.startsWith("127."));
};

export function dashboardLocal(req: Request): boolean {
  if (!loopback(req.socket.remoteAddress)) return false;
  try {
    const host = new URL(`http://${req.get("host")}`);
    return host.hostname === "localhost" || loopback(host.hostname.replace(/^\[|\]$/g, ""));
  } catch { return false; }
}

function dashboardOrigin(req: Request): boolean {
  if (!dashboardLocal(req)) return false;
  const origin = req.get("origin");
  if (origin) {
    try { return new URL(origin).origin === new URL(`http://${req.get("host")}`).origin; }
    catch { return false; }
  }
  return (req.method === "GET" || req.method === "HEAD") && req.get("sec-fetch-site") === "same-origin";
}

export function openDashboardSession(req: Request, res: Response) {
  if (!dashboardOrigin(req) || req.get("x-pixel-admin") !== "1") {
    res.status(403).json({ error: "Open the dashboard directly on this Mac." });
    return;
  }
  res.set("Cache-Control", "no-store");
  res.cookie(cookie, secret.toString("hex"), { httpOnly: true, sameSite: "strict", path: "/api" });
  res.json({ ok: true });
}

export function dashboardAuthorized(req: Request): boolean {
  if (!dashboardOrigin(req)) return false;
  const raw = req.get("cookie")?.split(";").map(part => part.trim()).find(part => part.startsWith(cookie + "="))?.slice(cookie.length + 1);
  return !!raw && /^[a-f0-9]{64}$/.test(raw) && timingSafeEqual(Buffer.from(raw, "hex"), secret);
}
