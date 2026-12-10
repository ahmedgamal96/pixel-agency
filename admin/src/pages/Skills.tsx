import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import SkillDevelopment from "./SkillDevelopment";
import { IconPlus, IconArrowUpRight } from "@tabler/icons-react";
import { Chip, Empty, employeeName, ErrorText, Loading, PageHead, Panel, Text, useCore } from "../components/ui";

export default function Skills() {
  const { office, data, employees } = useCore();
  const skills = useQuery({ queryKey: ["skills", office], queryFn: data.skills });
  const [search, setSearch] = useState("");
  const [params, setParams] = useSearchParams();
  const development = params.get("tab") === "development";
  function show(development: boolean) {
    setParams(previous => {
      const next = new URLSearchParams(previous);
      if (development) next.set("tab", "development");
      else next.delete("tab");
      return next;
    });
  }
  const rows = skills.data?.filter(s => `${s.name} ${s.description}`.toLowerCase().includes(search.trim().toLowerCase())) ?? [];
  return <>
    <PageHead title="المهارات"><Link className="button primary" to="/skills/new"><IconPlus size={17} /> مهارة جديدة</Link></PageHead>
    <div className="actions" aria-label="أقسام المهارات">
      <button aria-pressed={!development} onClick={() => show(false)}>مكتبة المهارات</button>
      <button aria-pressed={development} onClick={() => show(true)}>تطوير المهارات</button>
    </div>
    {development ? <SkillDevelopment /> : <Panel>
      <div className="toolbar"><label className="inline-label">ابحث في المكتبة<input type="search" value={search} onChange={e => setSearch(e.target.value)} dir="auto" /></label></div>
      <ErrorText error={skills.error} />
      {skills.isPending ? <Loading /> : !rows.length ? <Empty>مفيش مهارات مطابقة</Empty> : <div className="table-wrap">
        <table><thead><tr><th>المهارة</th><th>الفريق</th><th>المعايير</th><th>الفحص</th><th>دروس جديدة</th><th>التفاصيل</th></tr></thead>
          <tbody>{rows.map(s => <tr key={s.name}>
            <td><strong><Text>{s.name}</Text></strong><p className="muted"><Text>{s.description}</Text></p></td>
            <td>{s.holders.length ? <Text>{s.holders.map(id => employeeName(employees.data, id)).join("، ")}</Text> : "—"}</td><td>{s.criteria}</td>
            <td><Chip tone={s.lint.length ? "approval" : "working"}>{s.lint.length ? `${s.lint.length} ملاحظات` : "سليم"}</Chip></td>
            <td>{s.lessons}</td><td><Link to={`/skills/${encodeURIComponent(s.name)}`}>افتح <IconArrowUpRight size={14} /></Link></td>
          </tr>)}</tbody>
        </table>
      </div>}
    </Panel>}
  </>;
}
