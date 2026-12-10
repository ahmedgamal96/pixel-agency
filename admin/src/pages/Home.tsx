import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useOutletContext } from "react-router-dom";
import { IconArrowUpRight, IconPencil } from "@tabler/icons-react";
import { ApprovalCard, useApprovals } from "./Approvals";
import { Chip, clock, employeeName, Empty, ErrorText, label, liveOffice, Panel, Status, Text, today, useOffice, useRefresh } from "../components/ui";
import ar from "../ar.json";

export default function Home() {
  const { office, data } = useOffice();
  const theme = useOutletContext<string>();
  const { items, board, employees, actions, proposals } = useApprovals();
  const goal = useQuery({ queryKey: ["goal", office], queryFn: data.goal });
  const quality = useQuery({ queryKey: ["quality", office], queryFn: data.quality });
  const events = useQuery({ queryKey: ["events", office], queryFn: data.events });
  const [edit, setEdit] = useState(false), [draft, setDraft] = useState(""), [saving, setSaving] = useState(false), [error, setError] = useState<unknown>();
  const refresh = useRefresh();
  const list = items();
  const tasks = (board.data?.tasks ?? []).filter(k => today(k.created) || today(k.updated));
  const working = employees.data?.filter(e => e.status === "working") ?? [];
  const total = (quality.data?.rows ?? []).filter(r => !r.skill).reduce((sum, r) => [sum[0] + r.finished, sum[1] + r.firstPass], [0, 0]);
  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true); setError(undefined);
    try { await data.setGoal(draft); setEdit(false); await refresh("goal"); }
    catch (error) { setError(error); }
    finally { setSaving(false); }
  }
  return <>
    <Panel className="goal">
      {edit ? <form className="stack" onSubmit={save}>
        <label>هدف الشركة<textarea rows={3} required maxLength={20000} value={draft} dir="auto" onChange={e => setDraft(e.target.value)} autoFocus /></label>
        <div className="actions"><button className="primary" disabled={saving}>احفظ الهدف</button><button type="button" onClick={() => setEdit(false)}>إلغاء</button></div>
      </form> : <div className="goal-row"><div><p className="muted">هدف الشركة</p><h2 dir="auto">{goal.data?.text || "حدد هدف الشركة"}</h2></div>
        <button className="secondary" onClick={() => { setDraft(goal.data?.text ?? ""); setEdit(true); }}><IconPencil size={16} /> عدّل الهدف</button>
      </div>}
      <ErrorText error={error ?? goal.error} />
    </Panel>
    <div className="kpis" aria-label="أرقام النهارده">
      <Panel><div className="muted">مهام النهارده</div><strong className="kpi-number">{board.data ? tasks.length : "—"}</strong><div className="tags">{Object.entries(ar.taskStatus).map(([key, name]) => {
        const n = tasks.filter(k => k.status === key).length;
        return n ? <Chip key={key}>{n} {name}</Chip> : null;
      })}</div></Panel>
      <Panel className="attention"><div>مستني موافقتك</div><strong className="kpi-number">{actions.data && proposals.data ? list.length : "—"}</strong><Link to="/approvals">راجع الطلبات <IconArrowUpRight size={14} /></Link></Panel>
      <Panel><div className="muted">شغّالين دلوقتي</div><strong className="kpi-number">{employees.data ? working.length : "—"}</strong><Link to="/team">عرض الفريق <IconArrowUpRight size={14} /></Link></Panel>
      <Panel><div className="muted">اتقبل من أول مرة · 30 يوم</div><strong className="kpi-number">{total[0] ? `${Math.round(total[1] / total[0] * 100)}%` : "—"}</strong>{total[0] > 0 && <div className="muted">{total[1]} من {total[0]} مهام اتراجعت</div>}</Panel>
    </div>
    <div className="home-grid">
      <Panel title="مستني موافقتك" extra={<Link to="/approvals">كل الموافقات <IconArrowUpRight size={15} /></Link>}>
        <ErrorText error={actions.error ?? proposals.error ?? board.error} />
        <div className="stack">{list.slice(0, 5).map((item, i) => <ApprovalCard key={i} item={item} employees={employees.data} compact />)}</div>
        {!list.length && !actions.isPending && <Empty>مفيش موافقات مستنياك</Empty>}
      </Panel>
      <div className="stack">
        <Panel title="المكتب الحي" extra={<a href={liveOffice(office)}>افتح المكتب <IconArrowUpRight size={15} /></a>}>
          <iframe className="office-preview" title="معاينة المكتب الحي" src={"/office-preview.html?" + new URLSearchParams({ office, theme: theme ?? "light" })} tabIndex={-1} loading="lazy" />
        </Panel>
        <Panel title="شغّالين دلوقتي"><ErrorText error={employees.error} />{working.length ? <ul className="data-list">{working.map(e => <li key={e.id}><Link to={`/team/${encodeURIComponent(e.id)}`}><Text>{e.name}</Text></Link><Status employee={e} /></li>)}</ul> : <Empty>مفيش حد شغّال دلوقتي</Empty>}</Panel>
      </div>
    </div>
    <Panel title="آخر نشاط">
      <ErrorText error={events.error} />
      {events.data?.events.length ? <ul className="data-list">{events.data.events.slice(0, 10).map((e, i) => <li key={e.id ?? `${e.ts}-${i}`}>
        <span><bdi dir="auto">{label(ar.events, e.kind)}</bdi>{(e.empName || e.emp) && <> · <bdi dir="auto">{e.empName || employeeName(employees.data, e.emp!)}</bdi></>}</span><time dir="auto">{clock.format(e.ts)}</time>
      </li>)}</ul> : <Empty>مفيش نشاط مسجّل لسه</Empty>}
    </Panel>
  </>;
}
