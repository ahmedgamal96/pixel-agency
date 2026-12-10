import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { IconArrowUpRight, IconChevronRight } from "@tabler/icons-react";
import Portrait from "../components/Portrait";
import { Chip, dateTime, Empty, ErrorText, label, liveOffice, Loading, PageHead, Panel, Status, Text, useCore, useRefresh } from "../components/ui";
import type { Detail, ModelSelection } from "../api/types";
import ar from "../ar.json";

function Instructions({ employee, models, save }: { employee: Detail; models?: ModelSelection; save: (prompt: string, model: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false), [prompt, setPrompt] = useState(""), [model, setModel] = useState("");
  const [pending, setPending] = useState(false), [error, setError] = useState<unknown>();
  async function submit(e: FormEvent) {
    e.preventDefault(); setPending(true); setError(undefined);
    try { await save(prompt, model); setEditing(false); }
    catch (error) { setError(error); }
    finally { setPending(false); }
  }
  return <Panel title="تعليمات الدور" extra={!editing && <button onClick={() => { setPrompt(employee.prompt); setModel(employee.configuredModel ?? ""); setEditing(true); }}>عدّل التعليمات والموديل</button>}>
    {editing ? <form className="stack" onSubmit={submit}>
      <label>التعليمات<textarea rows={8} dir="auto" required maxLength={20000} value={prompt} onChange={e => setPrompt(e.target.value)} /></label>
      <label>الموديل<select dir="ltr" value={model} onChange={e => setModel(e.target.value)}>
        <option value="">اختيار المكتب</option>
        {model && !models?.models.some(m => m.id === model) && <option value={model}>{model}</option>}
        {models?.models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select></label>
      <ErrorText error={error} /><div className="actions"><button className="primary" disabled={pending}>احفظ</button><button type="button" onClick={() => setEditing(false)}>إلغاء</button></div>
    </form> : <p className="preserve" dir="auto">{employee.prompt || "مفيش تعليمات مكتوبة"}</p>}
  </Panel>;
}

export default function Employee() {
  const { id = "" } = useParams(), { office, data, board, employees } = useCore(), refresh = useRefresh();
  const info = useQuery({ queryKey: ["employee", office, id], queryFn: () => data.employee(id) });
  const quality = useQuery({ queryKey: ["employeeQuality", office, id], queryFn: () => data.employeeQuality(id) });
  const schedules = useQuery({ queryKey: ["schedules", office], queryFn: data.schedules });
  const models = useQuery({ queryKey: ["models", office], queryFn: data.models });
  const caps = useQuery({ queryKey: ["capabilities", office], queryFn: data.capabilities });
  const emp = info.data, founder = employees.data?.find(e => e.founder);
  if (!emp) return <><Link to="/team"><IconChevronRight size={16} /> الفريق</Link>{info.isPending ? <Loading /> : <ErrorText error={info.error} />}</>;
  const tasks = (board.data?.tasks ?? []).filter(t => t.owner === id).sort((a, b) => b.updated - a.updated);
  const ownSchedules = (schedules.data ?? []).filter(s => s.owner === id);
  return <>
    <Link to="/team"><IconChevronRight size={16} /> الفريق</Link>
    <PageHead title={emp.name}><div className="actions"><a className="button secondary" href={liveOffice(office, { open: id })}>شوف في المكتب <IconArrowUpRight size={15} /></a>
      {founder && founder.id !== id && <a className="button" href={liveOffice(office, { open: founder.id, message: `عايز أراجع دور ${emp.name} (${emp.role}). اقترح التغيير للموافقة: ` })}>اطلب تعديل من المؤسس</a>}
    </div></PageHead>
    <Panel>
      <div className="employee-card-head"><Portrait employee={emp} /><div className="min-width">
        <h2><Text>{[emp.role, emp.department].filter(Boolean).join(" · ") || emp.name}</Text></h2>
        <div className="tags"><Status employee={emp} task={tasks.find(t => t.id === emp.task)} />{emp.trainee && <Chip tone="trainee">متدرّب</Chip>}
          <Chip><bdi dir="auto">{emp.model ?? emp.engine}</bdi></Chip>{emp.fallbackModel && <Chip tone="limit">احتياطي · <bdi dir="auto">{emp.fallbackModel}</bdi></Chip>}
        </div>
      </div></div>
    </Panel>
    <div className="detail-grid">
      <Instructions key={id} employee={emp} models={models.data} save={async (prompt, model) => { await data.editEmployee(id, { prompt, model }); await refresh("employee", "employees", "models"); }} />
      <Panel title="المهارات والصلاحيات">
        <div className="tags">{emp.skills.map(s => <Link className="chip" key={s} to={`/skills/${encodeURIComponent(s)}`}><bdi>{s}</bdi></Link>)}</div>
        {emp.projectSkills?.length ? <ul>{emp.projectSkills.map(s => <li key={s.name} dir="auto">{s.name}</li>)}</ul> : null}
        {emp.capabilities.length ? <ul>{emp.capabilities.map(c => <li key={c} dir="auto">{caps.data?.find(cap => cap.id === c)?.title ?? c}</li>)}</ul> : <Empty>مفيش صلاحيات إضافية</Empty>}
        <Link to="/tools">الأدوات والربط <IconArrowUpRight size={14} /></Link>
      </Panel>
    </div>
    <div className="detail-grid">
      <Panel title="آخر الدروس"><ErrorText error={quality.error} />{quality.data?.lessons.length ? <ul className="data-list">{quality.data.lessons.map((l, i) => <li key={i}><span className="preserve" dir="auto">{l.note}</span><time>{dateTime(l.ts)}</time></li>)}</ul> : <Empty>مفيش دروس مسجلة</Empty>}</Panel>
      <Panel title="نتائج الامتحانات">{quality.data?.exams.length ? <ul className="data-list">{quality.data.exams.map(e => <li key={e.id}><Text>{e.skill}</Text><Chip tone={e.passed ? "trainee" : "blocked"}>{e.score}%</Chip><time>{dateTime(e.ts)}</time></li>)}</ul> : <Empty>مفيش امتحانات مكتملة</Empty>}</Panel>
      <Panel title="المواعيد">{ownSchedules.length ? <ul className="data-list">{ownSchedules.map(s => <li key={s.id}><Text>{s.title}</Text><time>{s.nextRun ? dateTime(s.nextRun) : "متوقف"}</time></li>)}</ul> : <Empty>مفيش مواعيد للموظف</Empty>}<Link to="/schedules">إدارة المواعيد <IconArrowUpRight size={14} /></Link></Panel>
      <Panel title="آخر المهام">{tasks.length ? <ul className="data-list">{tasks.slice(0, 10).map(t => <li key={t.id}><a href={liveOffice(office, { task: String(t.id) })}><Text>{`#${t.id} · ${t.title}`}</Text></a><Chip>{label(ar.taskStatus, t.status)}</Chip></li>)}</ul> : <Empty>مفيش مهام للموظف</Empty>}</Panel>
    </div>
  </>;
}
