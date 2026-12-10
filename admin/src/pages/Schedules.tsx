import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { IconPlus } from "@tabler/icons-react";
import type { Schedule } from "../api/types";
import { Chip, dateTime, Empty, employeeName, ErrorText, Loading, PageHead, Panel, Text, useCore, useRefresh } from "../components/ui";

const days: Record<string, string> = { sun: "الأحد", mon: "الاثنين", tue: "الثلاثاء", wed: "الأربعاء", thu: "الخميس", fri: "الجمعة", sat: "السبت" };
function describe(when: string) {
  const [kind, dayOrTime, time] = when.trim().toLowerCase().split(/\s+/);
  if (kind === "weekly") return `كل ${days[dayOrTime]} · ${time}`;
  return `${kind === "daily" ? "كل يوم" : "من الأحد للخميس"} · ${dayOrTime}`;
}

export default function Schedules() {
  const { office, data, employees } = useCore(), refresh = useRefresh();
  const schedules = useQuery({ queryKey: ["schedules", office], queryFn: data.schedules });
  const [edit, setEdit] = useState<Schedule | null>(null), [saving, setSaving] = useState(false), [error, setError] = useState<unknown>();
  const list = schedules.data ?? [];
  async function write(draft: Schedule, close = false) {
    setSaving(true); setError(undefined);
    try {
      // Read again before the existing whole-list update to keep new schedules made elsewhere.
      const { list: current, revision } = await data.scheduleSnapshot();
      const found = current.find(s => s.id === draft.id);
      if (draft.id && !found) throw new Error("الموعد ده اتمسح. افتح القائمة وجرب تاني.");
      const next = found ? current.map(s => s.id === draft.id ? { ...draft, lastRun: found.lastRun } : s) : [...current, draft];
      await data.saveSchedules(next, revision);
      if (close) setEdit(null);
      await refresh("schedules");
    } catch (e) { setError(e); }
    finally { setSaving(false); }
  }
  function submit(e: FormEvent) { e.preventDefault(); if (edit) void write(edit, true); }
  return <>
    <PageHead title="المواعيد"><button className="primary" disabled={!employees.data?.length || saving} onClick={() => {
      setError(undefined);
      setEdit({ id: "", owner: employees.data?.[0]?.id ?? "", title: "", detail: "", when: "weekdays 10:00", review: true, enabled: true });
    }}><IconPlus size={17} /> أضف موعد</button></PageHead>
    {edit && <Panel title={edit.id ? "عدّل الموعد" : "موعد جديد"}>
      <form className="stack" onSubmit={submit}>
        <div className="form-grid">
          <label>اسم المهمة<input value={edit.title} required maxLength={160} dir="auto" onChange={e => setEdit({ ...edit, title: e.target.value })} autoFocus /></label>
          <label>المسؤول<select value={edit.owner} onChange={e => setEdit({ ...edit, owner: e.target.value })}>{employees.data?.map(emp => <option key={emp.id} value={emp.id}>{emp.name}</option>)}</select></label>
        </div>
        <label>التكرار<input value={edit.when} required dir="ltr" aria-describedby="when-forms" onChange={e => setEdit({ ...edit, when: e.target.value })} />
          <small id="when-forms"><bdi>daily 10:00</bdi> · <bdi>weekdays 10:00</bdi> · <bdi>weekly sun 10:00</bdi></small>
        </label>
        <label>تفاصيل المهمة<textarea value={edit.detail} rows={3} dir="auto" onChange={e => setEdit({ ...edit, detail: e.target.value })} /></label>
        <label className="check"><input type="checkbox" checked={edit.review} onChange={e => setEdit({ ...edit, review: e.target.checked })} /> تحتاج موافقة قبل الإغلاق</label>
        <ErrorText error={error} />
        <div className="actions"><button className="primary" disabled={saving}>احفظ</button><button type="button" onClick={() => { setEdit(null); setError(undefined); }}>إلغاء</button></div>
      </form>
    </Panel>}
    <Panel title="المواعيد المتكررة">
      <ErrorText error={schedules.error ?? (!edit ? error : undefined)} />
      {schedules.isPending ? <Loading /> : !list.length ? <Empty>مفيش مواعيد متكررة</Empty> : <div className="table-wrap"><table>
        <thead><tr><th>المهمة</th><th>المسؤول</th><th>التكرار</th><th>التنفيذ الجاي</th><th>الحالة</th><th>الإجراء</th></tr></thead>
        <tbody>{list.map(s => <tr key={s.id}><td><Text>{s.title}</Text></td><td><Text>{employeeName(employees.data, s.owner)}</Text></td><td>{describe(s.when)}</td><td>{s.nextRun ? dateTime(s.nextRun) : "—"}</td><td><Chip tone={s.enabled ? "working" : "idle"}>{s.enabled ? "شغّال" : "متوقف"}</Chip></td>
          <td><div className="actions"><button disabled={saving} onClick={() => { setError(undefined); setEdit(s); }}>عدّل</button><button disabled={saving} onClick={() => void write({ ...s, enabled: !s.enabled })}>{s.enabled ? "وقّف" : "فعّل"}</button></div></td></tr>)}</tbody>
      </table></div>}
    </Panel>
  </>;
}
