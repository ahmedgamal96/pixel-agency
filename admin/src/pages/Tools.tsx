import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { IconArrowUpRight, IconPlugConnected } from "@tabler/icons-react";
import { api } from "../api/client";
import { Chip, Empty, employeeName, ErrorText, liveOffice, Loading, PageHead, Panel, Text, useCore } from "../components/ui";

export default function Tools() {
  const { office, data, employees } = useCore();
  const caps = useQuery({ queryKey: ["capabilities", office], queryFn: data.capabilities });
  const integrations = useQuery({ queryKey: ["integrations"], queryFn: api.integrations });
  const [checking, setChecking] = useState(false), [meta, setMeta] = useState<{ configured: boolean; lines: string[] }>(), [error, setError] = useState<unknown>();
  const [type, setType] = useState("");
  async function check() {
    setChecking(true); setError(undefined);
    try { setMeta(await data.meta()); }
    catch (e) { setError(e); }
    finally { setChecking(false); }
  }
  const rows = (caps.data ?? []).filter(c => !type || c.id.startsWith(type));
  return <>
    <PageHead title="الأدوات والربط"><a className="button secondary" href={liveOffice(office, { integrations: "1" })}><IconPlugConnected size={17} /> سوق الربط</a></PageHead>
    <Panel title="حساب Meta للمكتب" extra={<button onClick={() => void check()} disabled={checking}>{checking ? "جاري الفحص…" : "افحص الربط"}</button>}>
      <ErrorText error={error} />
      {meta ? !meta.configured ? <p className="notice">المكتب محتاج إعداد حساب Meta خاص بيه.</p> :
        <ul className="data-list vertical">{meta.lines.map(x => <li key={x}><bdi dir="auto">{x}</bdi></li>)}</ul> :
        <p className="muted">{caps.data?.find(c => c.id === "meta.publish")?.available ? "الحساب متظبط. شغّل الفحص لمراجعة الصلاحيات." : "مفيش حساب Meta متوصل للمكتب."}</p>}
    </Panel>
    <Panel title="الصلاحيات والأدوات">
      <div className="toolbar"><label className="inline-label">النوع<select value={type} onChange={e => setType(e.target.value)}><option value="">الكل</option><option value="meta.">Meta</option><option value="chrome">Chrome</option><option value="integration:">سوق الربط</option></select></label></div>
      <ErrorText error={caps.error ?? integrations.error} />
      {caps.isPending ? <Loading /> : !rows.length ? <Empty /> : <div className="tool-grid">
        {rows.map(c => {
          const entry = integrations.data?.integrations.find(i => `integration:${i.id}` === c.id);
          const hasError = entry?.added && entry.ok === false;
          return <article className="detail-block" key={c.id}>
            <div className="panel-head"><h3><Text>{c.title}</Text></h3><Chip tone={hasError ? "blocked" : c.available ? "working" : "approval"}>{hasError ? "خطأ" : c.available ? (c.id === "chrome" ? "متاح" : "متوصل") : "ناقصه صلاحية"}</Chip></div>
            <p dir="auto">{c.description}</p>
            {(entry?.error || c.why) && <p className="muted" dir="auto">{entry?.error || c.why}</p>}
            <p className="muted">الفريق · <bdi dir="auto">{c.holders.length ? c.holders.map(id => employeeName(employees.data, id)).join("، ") : "لسه مفيش حد عنده الصلاحية"}</bdi></p>
            {entry && <a href={liveOffice(office, { integrations: entry.id })}>{entry.added ? "إدارة الربط" : "وصّل"} <IconArrowUpRight size={14} /></a>}
            {c.id === "chrome" && <a href={liveOffice(office, { tools: "1" })}>إدارة Chrome في المكتب <IconArrowUpRight size={14} /></a>}
          </article>;
        })}
      </div>}
    </Panel>
  </>;
}
