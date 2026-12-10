import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { Chip, dateTime, Empty, ErrorText, Loading, PageHead, Panel, Text, useOffice, useRefresh } from "../components/ui";

const statuses: Record<string, string> = { active: "نشط", paused: "متوقف", missing: "المجلد مش متاح" };
const keys: Record<string, string> = { brief: "البريف", assets: "الأصول", designs: "التصاميم", reports: "التقارير", ads: "الإعلانات", copy: "النصوص", other: "أخرى" };
function Status({ status }: { status: string }) {
  return <Chip tone={status === "active" ? "working" : status === "missing" ? "blocked" : "idle"}>{statuses[status] ?? status}</Chip>;
}

export default function Clients() {
  const { office, data } = useOffice(), refresh = useRefresh();
  const list = useQuery({ queryKey: ["clients", office], queryFn: data.clients });
  const [editing, edit] = useState(false), [folder, setFolder] = useState(""), [confirmed, confirmation] = useState(false);
  const [error, setError] = useState<unknown>(), [busy, setBusy] = useState(false);
  async function connect(e: FormEvent) {
    e.preventDefault(); setError(undefined); setBusy(true);
    try { await data.clientRoot(folder, confirmed); await refresh("clients"); edit(false); }
    catch (error) { setError(error); }
    finally { setBusy(false); }
  }
  return <>
    <PageHead title="العملاء"><button className="primary" onClick={() => edit(!editing)}>{list.data?.configured ? "غيّر مجلد العملاء" : "اربط مجلد العملاء"}</button></PageHead>
    <ErrorText error={list.error ?? error} />
    {editing && <Panel title="مجلد Active Clients"><form className="stack" onSubmit={connect}>
      <label>مسار المجلد<input required dir="ltr" value={folder} onChange={e => setFolder(e.target.value)} /></label>
      <label className="check"><input type="checkbox" checked={confirmed} onChange={e => confirmation(e.target.checked)} />أكّد إن ده المجلد المقصود لو خارج Drive for desktop</label>
      <div className="actions"><button className="primary" disabled={busy}>احفظ الربط</button><button type="button" onClick={() => edit(false)}>إلغاء</button></div>
    </form></Panel>}
    {list.isPending ? <Loading /> : list.data?.clients.length ? <div className="team-grid">{list.data.clients.map(c => <Panel key={c.id}>
      <div className="panel-head"><h2><Text>{c.name}</Text></h2><Status status={c.status} /></div>
      <p><Text>{c.folder}</Text></p>
      <div className="tags"><Chip>{c.open} مفتوحة</Chip><Chip tone="approval">{c.waiting} موافقة</Chip>{c.kind === "leads" && <Chip>Leads</Chip>}</div>
      {c.lastDelivery && <p className="muted"><Text>{c.lastDelivery.path}</Text></p>}
      <Link to={`/clients/${encodeURIComponent(c.id)}`}>افتح ملف العميل</Link>
    </Panel>)}</div> : <Empty>{list.data?.configured ? "المجلد مربوط. العملاء بيظهروا بعد اعتماد اقتراح المؤسّس." : "اربط مجلد Active Clients علشان تبدأ."}</Empty>}
  </>;
}

export function ClientPage() {
  const { id = "" } = useParams(), { office, data } = useOffice(), refresh = useRefresh();
  const query = useQuery({ queryKey: ["client", office, id], queryFn: () => data.client(id) });
  const [pref, setPref] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>();
  const client = query.data;
  async function save(body: { status?: string; preference?: string }) {
    setError(undefined); setBusy(true);
    try { await data.clientState(id, body); setPref(""); await refresh("client", "clients", "board"); }
    catch (e) { setError(e); }
    finally { setBusy(false); }
  }
  return <>
    <Link to="/clients">العملاء</Link><ErrorText error={query.error ?? error} />
    {client ? <>
      <PageHead title={client.name}><div className="actions"><Status status={client.status} /><button disabled={busy || client.status === "missing"} onClick={() => void save({ status: client.status === "active" ? "paused" : "active" })}>{client.status === "active" ? "وقّف الشغل" : "فعّل العميل"}</button></div></PageHead>
      <div className="detail-grid">
        <Panel title="خريطة الملفات"><ul className="data-list vertical">
          {Object.entries(client.map).filter(([key, value]) => key !== "deliver" && Array.isArray(value) && value.length).map(([key, vals]) => <li key={key}><strong>{keys[key]}</strong><bdi>{(vals as string[]).join(" · ")}</bdi></li>)}
          {Object.entries(client.map.deliver).map(([key, value]) => <li key={key}><strong>تسليم {keys[key]}</strong><bdi>{value}</bdi></li>)}
        </ul></Panel>
        <div className="stack">
          <Panel title="الفريق">{client.team.length ? <ul className="data-list">{client.team.map(e => <li key={e.id}><Link to={`/team/${encodeURIComponent(e.id)}`}><Text>{e.name}</Text></Link><Text>{e.role}</Text></li>)}</ul> : <Empty>مفيش فريق متعيّن</Empty>}</Panel>
          <Panel title="الشغل المفتوح">{client.tasks.length ? <ul className="data-list">{client.tasks.map(t => <li key={t.id}><a href={`/?office=${encodeURIComponent(office)}&task=${t.id}`}><Text>{t.title}</Text></a><Chip>{t.status}</Chip></li>)}</ul> : <Empty>مفيش مهام مفتوحة</Empty>}</Panel>
        </div>
      </div>
      <div className="detail-grid">
        <Panel title="التسليمات">{client.deliveries.length ? <ul className="data-list">{client.deliveries.map((d, i) => <li key={i}><Text>{d.path}</Text><Chip>{d.approved ? "اتعتمد" : "اتسلّم"}</Chip><time>{dateTime(d.at)}</time></li>)}</ul> : <Empty>مفيش تسليمات</Empty>}</Panel>
        <div className="stack">
          <Panel title="التفضيلات"><p className="preserve" dir="auto">{client.preferences || "مفيش تفضيلات"}</p><form className="stack" onSubmit={e => { e.preventDefault(); void save({ preference: pref }); }}>
            <label>أضف تفضيل<textarea dir="auto" rows={3} value={pref} maxLength={4000} onChange={e => setPref(e.target.value)} /></label>
            <div className="actions"><button disabled={busy || !pref.trim() || client.status !== "active"} className="secondary">احفظ التفضيل</button></div>
          </form></Panel>
          <Panel title="الدروس"><p className="preserve" dir="auto">{client.lessons || "مفيش دروس"}</p></Panel>
        </div>
      </div>
    </> : query.isPending && <Loading />}
  </>;
}
