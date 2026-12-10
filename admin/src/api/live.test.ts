import { afterEach, describe, expect, it, vi } from "vitest";
import { connectLive } from "./live";
import { ApiError, request } from "./client";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("dashboard API", () => {
  it("keeps the status and body of a rejected request", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "اتقرر خلاص" }), { status: 409 })));
    const error = await request("/review").catch(e => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, message: "اتقرر خلاص" });
  });

  it("reconnects with backoff and stops cleanly", () => {
    vi.useFakeTimers();
    const sockets: Partial<WebSocket>[] = [];
    const connect = () => {
      const socket = { close: vi.fn() };
      sockets.push(socket);
      return socket as unknown as WebSocket;
    };
    const online = vi.fn(), message = vi.fn();
    const stop = connectLive("ws://test", online, message, connect);
    sockets[0].onopen?.call(sockets[0] as WebSocket, new Event("open"));
    sockets[0].onmessage?.call(sockets[0] as WebSocket, new MessageEvent("message", { data: "{}" }));
    sockets[0].onclose?.call(sockets[0] as WebSocket, new CloseEvent("close"));
    expect(online.mock.calls).toEqual([[true], [false]]);
    expect(message).toHaveBeenCalledWith("{}");
    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(2);
    sockets[1].onclose?.call(sockets[1] as WebSocket, new CloseEvent("close"));
    vi.advanceTimersByTime(1999);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);
    stop();
    vi.advanceTimersByTime(30000);
    expect(sockets).toHaveLength(3);
  });
});
