import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { IconArrowUpRight, IconClipboardCheck, IconHelpCircle, IconRocket, IconUsersGroup } from "@tabler/icons-react";
import { ApiError, officeApi } from "../api/client";
import type { Action, Employee, Proposal, Task } from "../api/types";
import { Chip, dateTime, Empty, employeeName, ErrorText, label, Loading, PageHead, Panel, Text, useCore, useOffice, useRefresh } from "../components/ui";
import ar from "../ar.json";

type Item =
  | { kind: "action"; action: Action }
  | { kind: "proposal"; proposals: Proposal[] }
  | { kind: "task" | "brief"; task: Task };
const stamp = (item: Item) => item.kind === "action" ? item.action.decided ?? item.action.created :
  item.kind === "proposal" ? item.proposals[0].decided ?? item.proposals[0].created : item.task.updated;
const idOf = (item: Item) => item.kind === "action" ? item.action.id : item.kind === "proposal" ? item.proposals[0].id : item.task.id;
const itemKey = (item: Item) => `${item.kind}-${idOf(item)}`;

export function assembleApprovals(actions: Action[], proposals: Proposal[], tasks: Task[], history = false): Item[] {
  const out: Item[] = actions.filter(a => (a.status !== "pending") === history).map(action => ({ kind: "action", action }));
  const groups = new Map<string, Proposal[]>();
  for (const p of proposals.filter(x => (x.status !== "pending") === history)) {
    const key = p.group === undefined ? `proposal-${p.id}` : `group-${p.group}`;
    const group = groups.get(key) ?? [];
    group.push(p);
    groups.set(key, group);
  }
  for (const group of groups.values()) out.push({ kind: "proposal", proposals: group });
  for (const task of tasks) {
    const brief = task.method?.brief;
    if (task.exam) continue;
    if (!history && task.status === "review") out.push({ kind: "task", task });
    if (!history && task.stage === "brief" && brief?.questions.length) out.push({ kind: "brief", task });
    if (history && (task.method?.approvedAt || task.method?.sendBacks?.length) && task.status !== "review") out.push({ kind: "task", task });
    if (history && brief?.answers.length) out.push({ kind: "brief", task });
  }
  return out.sort((a, b) => stamp(b) - stamp(a));
}
export function useApprovals() {
  const { office, data, board, employees } = useCore();
  const actions = useQuery({ queryKey: ["actions", office], queryFn: data.actions });
  const proposals = useQuery({ queryKey: ["proposals", office], queryFn: data.proposals });
  const items = (history = false) => assembleApprovals(actions.data ?? [], proposals.data ?? [], board.data?.tasks ?? [], history);
  return { items, actions, proposals, board, employees };
}

function summary(item: Item) {
  if (item.kind === "action") return { title: item.action.summary, type: ({
    "meta.publish": "طلب نشر", "meta.reply": "طلب رد", manual: "طلب تنفيذ"
  } as Record<string, string>)[item.action.kind] ?? item.action.kind, icon: IconRocket, tone: "approval" };
  if (item.kind === "proposal") {
    const p = item.proposals[0];
    return { title: item.proposals.length > 1 ? `اقتراح فريق · ${item.proposals.length} أدوار` : p.hire ? `${p.hire.name} · ${p.hire.role}` : p.skill?.name ?? p.scouting?.name ?? p.skillSource?.repo ?? p.client?.name ?? p.exam?.skill ?? p.retrain?.skill ?? p.reason,
      type: label(ar.proposal, p.kind), icon: IconUsersGroup, tone: "limit" };
  }
  return { title: item.task.title, type: item.kind === "brief" ? "سؤال قبل البدء" : "مراجعة مهمة", icon: item.kind === "brief" ? IconHelpCircle : IconClipboardCheck, tone: item.kind === "brief" ? "trainee" : "working" };
}
function proposalStatus(item: Item) {
  if (item.kind === "proposal") return item.proposals.map(p => label(ar.decisions, p.status)).filter((x, i, all) => all.indexOf(x) === i).join(" · ");
  if (item.kind === "action") return label(ar.decisions, item.action.status);
  if (item.kind === "brief") return "اتجاوب عليه";
  return label(ar.decisions, item.task.status);
}
function ProposalDetails({ p, employees }: { p: Proposal; employees?: Employee[] }) {
  const { office } = useOffice();
  const role = p.hire ?? p.change;
  return <div className="detail-block">
    <strong dir="auto">{[p.hire?.name ?? (p.target && employeeName(employees, p.target)), role?.role, role?.department].filter(Boolean).join(" · ") || label(ar.proposal, p.kind)}</strong>
    <p dir="auto">{p.reason}</p>
    {role?.prompt && <details><summary>وصف الدور</summary><p className="preserve" dir="auto">{role.prompt}</p></details>}
    {role && <div className="tags">{[role.model, role.fallbackModel, ...role.capabilities ?? [], ...role.skills ?? []].filter(Boolean).map((value, i) => <Chip key={i}><bdi dir="auto">{value}</bdi></Chip>)}</div>}
    {role?.schedules?.map((s, i) => <p key={i} dir="auto">{s.title} · {s.when} · {s.detail}</p>)}
    {p.skill && <details><summary>مسودة المهارة</summary><pre dir="auto">{p.skill.content}</pre>{p.skill.before && <details><summary>النسخة الحالية</summary><pre dir="auto">{p.skill.before}</pre></details>}</details>}
    {p.client && <>
      <p dir="auto">{p.client.name} · {p.client.folder} · {p.client.kind === "leads" ? "Leads" : "عميل"}</p>
      <div className="tags">{p.client.services.map(s => <Chip key={s}>{s}</Chip>)}</div>
      <p dir="auto">KPIs · {p.client.kpis.join("، ") || "مش معروف — اسأل أحمد"}</p>
      <ul>{p.client.team.map(t => <li key={t.employee} dir="auto">{employeeName(employees, t.employee)} · {t.role}</li>)}</ul>
    </>}
    {p.clientPrefs && <p dir="auto">{p.clientPrefs.text}</p>}
    {p.skillSource && <p dir="auto"><bdi>{p.skillSource.repo}</bdi> · <bdi>{p.skillSource.path || "/"}</bdi>{p.skillSource.note && <> · {p.skillSource.note}</>}</p>}
    {p.scouting && <>
      <p dir="auto"><bdi>{p.scouting.source.repo}@{p.scouting.source.sha.slice(0, 7)}</bdi> · {p.scouting.source.license}</p>
      {!!p.scouting.assign.length && <p dir="auto">التدريب · {p.scouting.assign.map(id => employeeName(employees, id)).join("، ")}</p>}
      {!!p.scouting.cases?.length && <p>الامتحان · {p.scouting.cases.length} حالات</p>}
      {!!p.scouting.flags.length && <ul>{p.scouting.flags.map(f => <li key={f.file + f.flag}><bdi>{f.flag} · {f.file}</bdi></li>)}</ul>}
      {!!p.scouting.scripts.length && <details><summary>ملفات Scripts في أرشيف المصدر</summary><ul>{p.scouting.scripts.map(file => <li key={file}><bdi>{file}</bdi></li>)}</ul></details>}
      {!!p.scouting.conflicts?.length && <p className="notice">أقسام محتاجة مراجعتك · {p.scouting.conflicts.join("، ")}</p>}
      {p.scouting.changes?.map(c => <details key={c.heading}><summary dir="auto">{c.heading}</summary><pre dir="auto">{c.before || "—"}</pre><pre dir="auto">{c.after || "—"}</pre></details>)}
      <a href={officeApi(office, `/org/proposals/${p.id}/skill-document`)} download>حمّل نسخة المهارة للمراجعة</a>
      <details><summary>نص نسخة المكتب</summary><pre dir="auto">{p.scouting.adapted}</pre></details>
    </>}
    {p.exam?.cases.map(c => <details key={c.id}><summary>{c.title}</summary><p dir="auto">{c.brief}</p><ul>{c.required.map(point => <li dir="auto" key={point}>{point}</li>)}</ul></details>)}
    {p.result && <p className="muted" dir="auto">{p.result}</p>}
  </div>;
}

export function ApprovalCard({ item, employees, history = false, compact = false, focused = false, conflicted = false, onConflict }: {
  item: Item; employees?: Employee[]; history?: boolean; compact?: boolean; focused?: boolean; conflicted?: boolean; onConflict?: (item: Item) => void;
}) {
  const { office, data } = useOffice(), refresh = useRefresh();
  const [form, setForm] = useState("");
  const [value, setValue] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<unknown>();
  const [closed, setClosed] = useState(false);
  const a = summary(item), Icon = a.icon;
  const action = item.kind === "action" ? item.action : null;
  const [pageId, instagramId] = action?.account?.split(":") ?? [];
  const isProposal = item.kind === "proposal";
  const task = item.kind === "task" || item.kind === "brief" ? item.task : null;
  const owner = action?.by ?? (isProposal ? item.proposals[0].by : task?.owner);
  function edit(verb: string, initial = "") { setForm(verb); setValue(initial); setError(undefined); }
  async function send(verb: string, note = "") {
    setPending(true); setError(undefined); setMessage("");
    try {
      if (item.kind === "action") {
        if (verb === "edit") await data.editAction(item.action, note);
        else await data.decide(item.action, verb, note);
      } else if (item.kind === "proposal") {
        const result = await data.decideProposal(item.proposals[0], item.proposals.length > 1, verb, note);
        if (result.result?.startsWith("failed:")) throw new Error(result.result);
        if (result.refused?.length) setError(new Error(result.refused.map(x => `#${x.id} · ${x.error}`).join("\n")));
      } else if (item.kind === "brief") await data.answer(item.task, note);
      else await data.review(item.task, verb === "approve" ? "done" : verb === "sendback" ? "todo" : "blocked", note);
      setForm("");
      setMessage(verb === "edit" ? "اتحفظ التعديل" : "اتسجل القرار");
      if (verb !== "edit") setClosed(true);
      await refresh("board", "actions", "proposals", "employees", "quality", "skills", "exams", "skillDevelopment");
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && (item.kind !== "proposal" || /اتقرر|already.decided|already.closed/i.test(e.message)) && !/جودة|criteria|self.check|معايير/i.test(e.message)) {
        setMessage("اتقرر خلاص");
        onConflict?.(item);
        setClosed(true);
        setForm("");
        void refresh("board", "actions", "proposals");
      } else setError(e);
    } finally { setPending(false); }
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (value.trim()) await send(form, value.trim());
  }
  return <article className={`approval-card ${focused ? "focused" : ""}`}>
    <div className={`approval-icon tone-${a.tone}`}><Icon size={21} aria-hidden="true" /></div>
    <div className="approval-content">
      {(action?.clientName || task?.clientName) && <Text>{action?.clientName ?? task?.clientName ?? ""}</Text>}
      <div className="card-meta"><Chip tone={a.tone}>{a.type}</Chip>{owner && <Text>{employeeName(employees, owner)}</Text>}<span>{dateTime(stamp(item))}</span></div>
      <h3><Text>{a.title}</Text></h3>
      {history && <Chip>{proposalStatus(item)}</Chip>}
      {!compact && <>
        {isProposal && item.proposals.map(p => <ProposalDetails p={p} key={p.id} employees={employees} />)}
        {action && <>
          {pageId && <div className="tags" aria-label="حسابات الطلب"><Chip>Facebook <bdi dir="ltr">{pageId}</bdi></Chip>{instagramId && <Chip>Instagram <bdi dir="ltr">{instagramId}</bdi></Chip>}</div>}
          <p dir="auto" className="preserve">{action.preview.text}</p>
          {action.at && <p className="muted">التنفيذ بعد {dateTime(action.at)}</p>}
          <div className="attachments">{action.preview.images.map((_image, i) => {
            const href = officeApi(office, `/actions/${action.id}/image/${i}`);
            return <a key={i} href={href} target="_blank" rel="noreferrer" aria-label={`افتح المرفق ${i + 1}`}><img loading="lazy" src={href} alt={`مرفق ${i + 1}`} /></a>;
          })}</div>
          {(action.note || action.error || action.result?.text) && <p className="detail-block" dir="auto">{action.note || action.error || action.result?.text}</p>}
        </>}
        {item.kind === "brief" && <><ul>{item.task.method?.brief?.questions.map((q, i) => <li key={i} dir="auto">{q}</li>)}</ul>
          {history && item.task.method?.brief?.answers.map((answer, i) => <p key={i} dir="auto">{answer}</p>)}</>}
        {item.kind === "task" && <><p dir="auto" className="preserve">{item.task.detail}</p>
          {item.task.method?.output && <a href={officeApi(office, `/board/tasks/${item.task.id}/output`)} download>حمّل المخرج <IconArrowUpRight size={14} /></a>}
          {item.task.method?.checks.at(-1) && <p className="muted">المراجعة الذاتية · {item.task.method.checks.at(-1)?.score}%</p>}</>}
      </>}
      {compact && action?.preview.images.length ? <div className="attachments"><img loading="lazy" src={officeApi(office, `/actions/${action.id}/image/0`)} alt="أول مرفق في الطلب" /></div> : null}
      {compact ? <Link to={`/approvals?${task ? "task=" + task.id : "item=" + itemKey(item)}`}>راجع التفاصيل <IconArrowUpRight size={14} /></Link> :
        !history && !closed && !conflicted && <div className="actions">
          {item.kind === "brief" ? <button className="primary" onClick={() => edit("answer")} disabled={pending}>جاوب</button> : <>
            <button className="primary" type="button" onClick={() => void send("approve")} disabled={pending}>وافق</button>
            <button type="button" onClick={() => edit("reject")} disabled={pending}>ارفض</button>
            {!isProposal && <button type="button" onClick={() => edit("sendback")} disabled={pending}>رجّع للتعديل</button>}
            {action && ["meta.publish", "meta.reply", "manual"].includes(action.kind) && <button type="button" onClick={() => edit("edit", action.preview.text.split("\n\n→ ").at(-1)?.replace(/^(Facebook|Instagram):\n/, "").split(/\n\n(?:Facebook|Instagram):\n/)[0])} disabled={pending}>عدّل النص</button>}
          </>}
        </div>}
      {form && !closed && <form className="stack" onSubmit={submit}>
        <label>{form === "answer" ? "إجابتك" : form === "edit" ? "النص الجديد" : "ملاحظتك"}
          <textarea required dir="auto" rows={3} value={value} maxLength={form === "answer" ? 4000 : 2000} onChange={e => setValue(e.target.value)} autoFocus />
        </label>
        <div className="actions"><button className="primary" disabled={pending}>احفظ</button><button type="button" onClick={() => setForm("")}>إلغاء</button></div>
      </form>}
      {(message || conflicted) && <p className="notice" role="status">{conflicted ? "اتقرر خلاص" : message}</p>}
      <ErrorText error={error} />
    </div>
  </article>;
}

export default function Approvals() {
  const [url] = useSearchParams();
  const [history, setHistory] = useState(false), [kind, setKind] = useState("");
  const model = useApprovals();
  const { office, data } = useOffice();
  const clients = useQuery({ queryKey: ["clients", office], queryFn: data.clients });
  const [client, setClient] = useState("");
  const [conflicts, setConflicts] = useState<Item[]>([]);
  const selectedTask = url.get("task") ?? "";
  const selected = url.get("item") ?? "";
  const source = model.items(history);
  const conflictsHere = history ? [] : conflicts.filter(x => !source.some(current => itemKey(current) === itemKey(x)));
  const items = [...source, ...conflictsHere].filter(x => (!kind || x.kind === kind) && (!client ||
    (x.kind === "action" ? x.action.client === client : x.kind === "proposal" ? x.proposals.some(p => p.clientPrefs?.id === client) : x.task.client === client)));
  const focused = (x: Item) => itemKey(x) === selected || (!!selectedTask && String(x.kind === "action" ? x.action.task : x.kind === "proposal" ? "" : x.task.id) === selectedTask);
  const sorted = [...items].sort((a, b) => Number(focused(b)) - Number(focused(a)));
  return <>
    <PageHead title="الموافقات" />
    <Panel>
      <div className="toolbar">
        <div className="actions" aria-label="حالة الموافقات"><button aria-pressed={!history} onClick={() => setHistory(false)}>مستني قرار</button><button aria-pressed={history} onClick={() => setHistory(true)}>السجل</button></div>
        <label className="inline-label">النوع<select value={kind} onChange={e => setKind(e.target.value)}><option value="">الكل</option><option value="action">طلبات التنفيذ</option><option value="proposal">الاقتراحات</option><option value="task">مراجعات المهام</option><option value="brief">أسئلة الشغل</option></select></label>
        {!!clients.data?.clients.length && <label className="inline-label">العميل<select aria-label="العميل" value={client} onChange={e => setClient(e.target.value)}>
          <option value="">كل العملاء</option>{clients.data.clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select></label>}
      </div>
      <ErrorText error={model.actions.error ?? model.proposals.error ?? model.board.error} />
      {model.board.isPending || model.actions.isPending ? <Loading /> : !sorted.length ? <Empty>مفيش موافقات في القائمة دي</Empty> : <div className="stack">
        {sorted.map(item => <ApprovalCard key={itemKey(item)} item={item} employees={model.employees.data} history={history} focused={focused(item)} conflicted={!history && conflicts.some(x => itemKey(x) === itemKey(item))} onConflict={x => setConflicts(prev => [...prev, x])} />)}
      </div>}
    </Panel>
  </>;
}
