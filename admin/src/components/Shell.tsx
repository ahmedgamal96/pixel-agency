import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { NavLink, Outlet, useLocation, useSearchParams } from "react-router-dom";
import { IconArrowUpRight, IconBriefcase, IconCalendarClock, IconChartLine, IconClipboardCheck, IconHome, IconMoon, IconPlugConnected, IconSparkles, IconSun, IconUsersGroup } from "@tabler/icons-react";
import { api } from "../api/client";
import type { Budget, Office } from "../api/types";
import { Chip, dateTime, ErrorText, fullDate, liveOffice, Loading, OfficeContext, Text, useOffice } from "./ui";
import { useApprovals } from "../pages/Approvals";
import ar from "../ar.json";

const sections = [
  ["home", "/", IconHome], ["approvals", "/approvals", IconClipboardCheck],
  ["team", "/team", IconUsersGroup], ["skills", "/skills", IconSparkles],
  ["tools", "/tools", IconPlugConnected], ["schedules", "/schedules", IconCalendarClock],
  ["quality", "/quality", IconChartLine], ["clients", "/clients", IconBriefcase],
] as const;

function Plan({ name, windows }: { name: string; windows: [string, Budget | null | undefined][] }) {
  return <div className="plan" aria-label={`استهلاك ${name}`}>
    <strong dir="ltr">{name}</strong>
    {windows.map(([title, window]) => <div key={title} className="plan-window">
      <div><bdi dir="auto">{title}</bdi><span dir="ltr">{window ? `${window.pct}%` : "—"}</span></div>
      {window ? <progress aria-label={`${name} · ${title}`} max={100} value={window.pct} title={window.resetsAt ? `التجديد ${dateTime(window.resetsAt)}` : undefined} /> : <div className="progress-empty" />}
      {window && window.resetsAt > 0 && <small>التجديد {dateTime(window.resetsAt)}</small>}
    </div>)}
  </div>;
}

function Workspace({ selected, offices, setOffice, online }: { selected: Office; offices: Office[]; setOffice: (id: string) => void; online: boolean }) {
  const { data, office } = useOffice();
  const { items, board } = useApprovals();
  const quota = useQuery({ queryKey: ["quota"], queryFn: data.quota, refetchInterval: 60000 });
  const [theme, setTheme] = useState(() => localStorage.getItem("po.admin.theme") === "dark" ? "dark" : "light");
  const location = useLocation();
  const home = location.pathname === "/";
  const counts: Partial<Record<(typeof sections)[number][0], number>> = {
    approvals: items().length, team: board.data?.tasks.filter(t => t.status === "blocked").length,
  };
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("po.admin.theme", theme);
  }, [theme]);
  const claude = quota.data?.claude, codex = quota.data?.codex;
  return <div className="shell">
    <a href="#main" className="skip">روح للمحتوى</a>
    <aside className="sidebar">
      <div className="brand"><span className="brand-mark" aria-hidden="true"><IconChartLine size={22} stroke={1.8} /></span><div className="min-width">
        <strong><Text>{selected.name}</Text></strong><p>لوحة تحكم المكتب</p>
      </div></div>
      {offices.length > 1 && <label>المكتب<select value={office} onChange={e => setOffice(e.target.value)}>{offices.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>}
      <nav aria-label="أقسام لوحة التحكم">{sections.map(([key, to, Icon]) =>
        <NavLink key={key} to={to} end={key === "home"}><Icon size={18} aria-hidden="true" /><span>{ar.sections[key]}</span>
          {!!counts[key] && <span className="nav-counter" title={key === "team" ? "مهام واقفة" : "موافقات معلقة"}>{counts[key]}</span>}
        </NavLink>
      )}</nav>
      <a className="button secondary live-link" href={liveOffice(office)}>افتح المكتب الحي <IconArrowUpRight size={16} /></a>
    </aside>
    <main id="main" tabIndex={-1}>
      <header className="topbar">
        <div className="topbar-title">
          {home ? <h1>أهلًا يا أحمد</h1> : <strong><Text>{selected.name}</Text></strong>}
          <div className="topbar-status">{home && <time>{fullDate.format(Date.now())}</time>}<Chip tone={online ? "connected" : "blocked"} dot>{online ? "متصل" : "الاتصال مقطوع"}</Chip></div>
        </div>
        <div className="quota-row">
          <Plan name="Claude" windows={[["5 ساعات", claude?.fiveHour], ["أسبوع", claude?.week]]} />
          <Plan name="Codex" windows={[["أساسي", codex?.primary], ["إضافي", codex?.secondary]]} />
        </div>
        <button className="icon-button" type="button" aria-label={theme === "light" ? "الوضع الداكن" : "الوضع الفاتح"} onClick={() => setTheme(theme === "light" ? "dark" : "light")}>
          {theme === "light" ? <IconMoon size={18} /> : <IconSun size={18} />}
        </button>
      </header>
      <Outlet context={theme} />
    </main>
  </div>;
}
export default function Shell({ online }: { online: boolean }) {
  const query = useQuery({ queryKey: ["offices"], queryFn: api.offices });
  const [params, setParams] = useSearchParams();
  const fromUrl = params.get("office");
  const [id, setId] = useState(() => fromUrl || localStorage.getItem("po.office") || "");
  const offices = query.data ?? [];
  const selected = offices.find(o => o.id === (fromUrl || id)) ?? offices[0];
  useEffect(() => {
    if (fromUrl && offices.some(o => o.id === fromUrl)) {
      setId(fromUrl); localStorage.setItem("po.office", fromUrl);
    }
  }, [fromUrl, offices]);
  if (!selected) return <main className="standalone">{query.isPending ? <Loading /> : <ErrorText error={query.error ?? new Error("مفيش مكتب متظبط")} />}</main>;
  return <OfficeContext.Provider value={selected.id}><Workspace selected={selected} offices={offices} online={online} setOffice={office => {
    setId(office); localStorage.setItem("po.office", office);
    setParams(prev => { const next = new URLSearchParams(prev); next.set("office", office); return next; });
  }} /></OfficeContext.Provider>;
}
