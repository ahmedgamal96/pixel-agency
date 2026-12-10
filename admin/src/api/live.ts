import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

const refresh: Record<string, string[]> = {
  board: ["clients", "client", "board", "proposals", "quality", "skills", "skill", "employeeQuality", "exams", "schedules"],
  activity: ["events", "actions", "proposals", "exams", "quality", "employeeQuality", "skillDevelopment"],
  skill_scout: ["skillDevelopment"],
  clients: ["clients", "client"], roster: ["employees", "capabilities", "employee", "models"],
  status: ["employees", "employee"], usage: ["employees", "employee"], result: ["employees", "employee"],
  model_selection: ["models", "employees", "employee"], render_style: ["offices"],
};

export function connectLive(url: string, onOnline: (online: boolean) => void, onMessage: (message: string) => void, connect = (url: string) => new WebSocket(url)) {
  let retry = 1000;
  let stopped = false;
  let socket: WebSocket;
  let timer: ReturnType<typeof setTimeout>;
  const open = () => {
    socket = connect(url);
    socket.onopen = () => { retry = 1000; onOnline(true); };
    socket.onmessage = e => { if (typeof e.data === "string") onMessage(e.data); };
    socket.onerror = () => socket.close();
    socket.onclose = () => {
      if (stopped) return;
      onOnline(false);
      timer = setTimeout(open, retry);
      retry = Math.min(30000, retry * 2);
    };
  };
  open();
  return () => {
    stopped = true;
    clearTimeout(timer);
    socket.onclose = null;
    socket.close();
  };
}

export function useLive() {
  const [online, setOnline] = useState(false);
  const query = useQueryClient();
  useEffect(() => connectLive(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`, setOnline, raw => {
    try {
      const m = JSON.parse(raw);
      if (m.type === "init") {
        void query.invalidateQueries();
      } else if (m.type === "quota") {
        query.setQueryData(["quota"], m.quota);
      } else if (m.type === "offices") {
        void query.invalidateQueries({ queryKey: ["offices"] });
      } else {
        for (const key of refresh[m.type] ?? []) {
          void query.invalidateQueries({ queryKey: m.office && key !== "offices" ? [key, m.office] : [key] });
        }
      }
    } catch { /* Ignore a malformed frame. */ }
  }), [query]);
  return online;
}
