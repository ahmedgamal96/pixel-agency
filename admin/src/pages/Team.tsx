import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { IconArrowUpRight } from "@tabler/icons-react";
import Portrait from "../components/Portrait";
import { Chip, Empty, employeeState, ErrorText, label, Loading, PageHead, Status, Text, useCore } from "../components/ui";
import ar from "../ar.json";

export default function Team() {
  const { office, data, employees, board } = useCore();
  const list = employees.data ?? [];
  const clients = useQuery({ queryKey: ["clients", office], queryFn: data.clients });
  const [client, setClient] = useState("");
  const [dept, setDept] = useState(""), [status, setStatus] = useState("");
  const { data: quality } = useQuery({ queryKey: ["quality", office], queryFn: data.quality });
  const departments = [...new Set(list.flatMap(e => e.department ? [e.department] : []))].sort();
  const taskOf = (id: string | number | null, owner: string) => board.data?.tasks.find(k => k.id === id) ??
    board.data?.tasks.find(k => k.owner === owner && (k.status === "review" || k.status === "blocked" || (k.limitWaitUntil ?? 0) > Date.now()));
  const filtered = list.filter(e => (!client || e.clients?.includes(client)) && (!dept || (e.department ?? "__none") === dept) && (!status || (status === "trainee" ? e.trainee : employeeState(e, taskOf(e.task, e.id)) === status)));
  return <>
    <PageHead title="الفريق" />
    <div className="toolbar filters">
      <label className="inline-label"><span>القسم</span><select aria-label="القسم" onChange={e => setDept(e.target.value)} value={dept}><option value="">كل الأقسام</option>
        {departments.map(d => <option key={d}>{d}</option>)}{list.some(e => !e.department) && <option value="__none">بدون قسم</option>}
      </select></label>
      <label className="inline-label"><span>الحالة</span><select aria-label="الحالة" onChange={e => setStatus(e.target.value)} value={status}><option value="">كل الحالات</option>
        {["working", "approval", "limit", "blocked", "trainee", "idle"].map(s => <option value={s} key={s}>{label(ar.employeeStatus, s)}</option>)}
      </select></label>
      {!!clients.data?.clients.length && <label className="inline-label">العميل<select aria-label="العميل" value={client} onChange={e => setClient(e.target.value)}>
        <option value="">كل العملاء</option>{clients.data.clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select></label>}
    </div>
    <ErrorText error={employees.error} />
    {employees.isPending ? <Loading /> : !filtered.length ? <Empty>مفيش موظفين مطابقين</Empty> : <div className="team-grid">
      {filtered.map(e => {
        const row = quality?.rows.find(r => !r.skill && r.employee === e.id);
        return <article className="panel employee-card" key={e.id}>
          <div className="employee-card-head"><Portrait employee={e} /><div className="min-width">
            <h2><Text>{e.name}</Text></h2><p className="muted"><Text>{[e.role, e.department].filter(Boolean).join(" · ")}</Text></p>
            <div className="tags"><Status employee={e} task={taskOf(e.task, e.id)} />{e.trainee && <Chip tone="trainee">متدرّب</Chip>}</div>
          </div></div>
          <dl><div><dt>الموديل الحالي</dt><dd><Text>{e.model ?? e.engine}</Text></dd></div>
            <div><dt>الاحتياطي</dt><dd><Text>{e.fallbackModel || "حسب إعداد المكتب"}</Text></dd></div>
            <div><dt>اتقبل من أول مرة</dt><dd>{row?.finished ? `${Math.round(row.firstPass / row.finished * 100)}%` : "—"}</dd></div>
          </dl>
          <Link className="button secondary" to={`/team/${encodeURIComponent(e.id)}`}>افتح التفاصيل <IconArrowUpRight size={15} /></Link>
        </article>;
      })}
    </div>}
  </>;
}
