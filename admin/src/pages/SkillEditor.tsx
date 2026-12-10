import { useEffect, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { IconChevronRight } from "@tabler/icons-react";
import type { SkillDetail } from "../api/types";
import { officeApi } from "../api/client";
import { dateTime, Empty, ErrorText, Loading, PageHead, Panel, useOffice, useRefresh } from "../components/ui";

const standard = ["متى تستخدمها", "المدخلات المطلوبة", "الخطوات", "قالب المخرج", "معايير الجودة", "أخطاء شائعة", "أمثلة"];
function initial(source: string) {
  const front = /^---\n([\s\S]*?)\n---\s*\n/.exec(source);
  const body = source.slice(front?.[0].length ?? 0);
  const sections = [...body.matchAll(/^##\s+([^\n]+?)\s*$/gm)];
  const values = Object.fromEntries(sections.map((s, i) => [s[1], body.slice(s.index + s[0].length, sections[i + 1]?.index ?? body.length).trim()]));
  return { front: front?.[1] ?? "name: \ndescription: \npass: 80", intro: body.slice(0, sections[0]?.index ?? body.length).trim(), values };
}

function Editor({ id, skill }: { id?: string; skill?: SkillDetail }) {
  const { office, data } = useOffice(), refresh = useRefresh();
  const [start] = useState(() => initial(skill?.content.replace(/\r\n/g, "\n") ?? ""));
  const [front, setFront] = useState(start.front), [values, setValues] = useState(start.values);
  const [reason, setReason] = useState(""), [queued, setQueued] = useState<number>(), [error, setError] = useState<unknown>();
  const [lint, setLint] = useState<string[]>([]), [checked, setChecked] = useState(""), [lintError, setLintError] = useState<unknown>();
  const [saving, setSaving] = useState(false);
  const sections = [...new Set([...standard, ...Object.keys(values)])];
  const content = `---\n${front}\n---\n\n${start.intro ? start.intro + "\n\n" : ""}${sections.map(s => `## ${s}\n${values[s] ?? ""}`).join("\n\n")}\n`;
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      void data.lint(content).then(result => {
        if (active) { setLint(result.lint); setChecked(content); setLintError(undefined); }
      }).catch(error => { if (active) setLintError(error); });
    }, 280);
    return () => { active = false; clearTimeout(timer); };
  }, [content, office]); // Each office has its own validators and catalogue.
  async function submit(e: FormEvent) {
    e.preventDefault(); setSaving(true); setError(undefined);
    try {
      const name = id ?? /^name:\s*([^\r\n]+)/m.exec(front)?.[1]?.trim().replace(/^["']|["']$/g, "") ?? "";
      const result = await data.proposeSkill(name, content, reason);
      setQueued(result.ids[0]); await refresh("proposals");
    } catch (e) { setError(e); }
    finally { setSaving(false); }
  }
  return <>
    <form className="skill-grid" onSubmit={submit}>
      <div className="stack">
        <Panel title="تعريف المهارة"><label>بيانات SKILL.md<textarea rows={4} dir="auto" value={front} onChange={e => setFront(e.target.value)} /></label></Panel>
        {sections.map(s => <Panel key={s}><label><strong>{s}</strong><textarea aria-label={s} dir="auto" rows={s === "معايير الجودة" ? 5 : 3} value={values[s] ?? ""} onChange={e => setValues({ ...values, [s]: e.target.value })} /></label></Panel>)}
      </div>
      <div className="stack skill-side">
        <Panel title="فحص المهارة">
          <ErrorText error={lintError} />
          {checked !== content ? <p role="status" className="muted">جاري الفحص…</p> : lint.length ? <ul className="lint-list">{lint.map((x, i) => <li key={i} dir="auto">{x}</li>)}</ul> : <p className="notice">الفحص سليم</p>}
          <label>سبب التغيير<textarea value={reason} required dir="auto" rows={3} maxLength={2000} onChange={e => setReason(e.target.value)} /></label>
          <ErrorText error={error} />
          {queued ? <p role="status"><Link to={`/approvals?item=proposal-${queued}`}>اقتراح #{queued} مستني الموافقة</Link></p> : <button className="primary" disabled={saving || checked !== content || !!lint.length}>ابعت للموافقة</button>}
        </Panel>
        {skill && <>
          <Panel title="دروس المهارة">{skill.lessons.length ? <ul className="data-list vertical">{skill.lessons.map((l, i) => <li key={i}><span dir="auto">{l.note}</span><time>{dateTime(l.ts)} · {l.absorbed ? "اتدمج" : "جديد"}</time></li>)}</ul> : <Empty>مفيش دروس مسجلة</Empty>}</Panel>
          <Panel title="أمثلة معتمدة">{skill.examples.length ? <ul>{skill.examples.map(example => <li key={example} dir="auto"><a target="_blank" rel="noreferrer" href={officeApi(office, `/office-skills/${encodeURIComponent(id!)}/examples/${encodeURIComponent(example)}`)}>{example}</a></li>)}</ul> : <Empty>مفيش أمثلة معتمدة</Empty>}</Panel>
          <Panel title="حالات الامتحان">{skill.cases.length ? skill.cases.map(c => <details key={c.id}><summary dir="auto">{c.title}</summary><p dir="auto">{c.brief}</p><ul>{c.required.map(r => <li key={r} dir="auto">{r}</li>)}</ul></details>) : <Empty>مفيش حالات امتحان</Empty>}</Panel>
        </>}
      </div>
    </form>
  </>;
}
export default function SkillEditor() {
  const { id } = useParams(), { office, data } = useOffice();
  const skill = useQuery({ queryKey: ["skill", office, id], queryFn: () => data.skill(id!), enabled: !!id });
  return <><Link to="/skills"><IconChevronRight size={16} /> المهارات</Link><PageHead title={id ?? "مهارة جديدة"} />
    {id && !skill.data ? skill.isPending ? <Loading /> : <ErrorText error={skill.error} /> : <Editor key={id ?? "new"} id={id} skill={skill.data} />}
  </>;
}
