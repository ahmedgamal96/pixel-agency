import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { IconArrowUpRight } from "@tabler/icons-react";
import type { ScoutSkill, ScoutSource } from "../api/types";
import { Chip, dateTime, Empty, ErrorText, Loading, Panel, Text, useOffice, useRefresh } from "../components/ui";

const origin: Record<string, string> = { goal: "هدف الشركة", role: "دور الموظف", lesson: "درس", failed_check: "فحص ذاتي", ahmed: "طلب أحمد" };
const pinnedUrl = (s: ScoutSkill) => `https://github.com/${s.repo}/tree/${s.sha}${s.path ? "/" + s.path.split("/").map(encodeURIComponent).join("/") : ""}`;
function SkillLink({ skill }: { skill: ScoutSkill }) {
  return <a href={pinnedUrl(skill)} target="_blank" rel="noreferrer"><Text>{skill.repo + "@" + skill.sha.slice(0, 7)}</Text> <IconArrowUpRight size={14} /></a>;
}

export default function SkillDevelopment() {
  const { office, data } = useOffice(), refresh = useRefresh();
  const query = useQuery({ queryKey: ["skillDevelopment", office], queryFn: data.skillDevelopment });
  const [need, setNeed] = useState(""), [repo, setRepo] = useState(""), [folder, setFolder] = useState("skills");
  const [error, setError] = useState<unknown>(), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<ScoutSource>();
  const value = query.data;
  async function run(fn: () => Promise<void>) {
    setBusy(true); setMessage(""); setError(undefined);
    try { await fn(); await refresh("skillDevelopment", "board"); }
    catch (e) { setError(e); }
    finally { setBusy(false); }
  }
  function addNeed(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      const saved = await data.wantSkill(need);
      setNeed("");
      setMessage(`${saved.added ? "الاحتياج اتسجّل" : "الاحتياج موجود"} · مهمة المؤسّس #${saved.task}`);
    });
  }
  function saveSource(e: FormEvent) {
    e.preventDefault();
    void run(async () => { await data.skillSource({ repo, path: folder }); setRepo(""); });
  }
  return <div className="stack">
    <ErrorText error={query.error ?? error} />
    {message && <p className="notice" role="status">{message}</p>}
    {query.isPending ? <Loading /> : value && <>
      <div className="detail-grid">
        <Panel title="احتياجات الفريق">
          <form className="stack" onSubmit={addNeed}>
            <label>احتياج جديد<input dir="auto" required maxLength={500} value={need} onChange={e => setNeed(e.target.value)} /></label>
            <div className="actions"><button className="primary" disabled={busy}>ابعته للمؤسّس</button></div>
          </form>
          {value.needs.length ? <ul className="data-list">{value.needs.map((n, i) => <li key={i}><Text>{n.text}</Text><Chip>{origin[n.from] ?? n.from}</Chip></li>)}</ul> : <Empty>مفيش احتياجات مسجلة</Empty>}
        </Panel>
        <Panel title="مصادر GitHub الموثوقة">
          <ul className="data-list vertical">
            <li><span>كتالوج المكتب</span><Chip tone="working">متاح</Chip></li>
            {value.sources.map(s => <li key={s.repo + ":" + s.path}><div className="actions">
              <a href={`https://github.com/${s.repo}`} target="_blank" rel="noreferrer"><Text>{s.repo}</Text></a><bdi dir="ltr">{s.path || "/"}</bdi>
              {removing?.repo === s.repo && removing.path === s.path ? <>
                <button type="button" disabled={busy} onClick={() => void run(async () => { await data.skillSource(s, true); setRemoving(undefined); })}>أكد الإزالة</button>
                <button type="button" onClick={() => setRemoving(undefined)}>إلغاء</button>
              </> : <button type="button" onClick={() => setRemoving(s)}>شيل المصدر</button>}
            </div></li>)}
          </ul>
          <form className="stack" onSubmit={saveSource}>
            <div className="form-grid">
              <label>مستودع GitHub<input value={repo} required dir="ltr" placeholder="owner/repo" onChange={e => setRepo(e.target.value)} /></label>
              <label>مجلد المهارات<input value={folder} dir="ltr" onChange={e => setFolder(e.target.value)} /></label>
            </div>
            <div className="actions"><button className="secondary" disabled={busy}>أضف مصدر</button></div>
          </form>
        </Panel>
      </div>
      <div className="detail-grid">
        <Panel title="اقتراحات آخر بحث" extra={value.scout && <time>{dateTime(value.scout.ts)}</time>}>
          {value.scout?.stoppedAt && <p className="notice">البحث وقف عند <bdi>{value.scout.stoppedAt}</bdi>. النتائج اللي اكتملت ظاهرة هنا.</p>}
          {value.scout?.candidates.length ? <ul className="data-list vertical">{value.scout.candidates.map(c => <li key={c.skill.hash} className="stack">
            <strong><Text>{c.skill.name}</Text></strong><Text>{c.skill.description}</Text><SkillLink skill={c.skill} />
            <bdi dir="auto">{c.matched.join(" · ")}</bdi><div className="tags"><Chip>{c.skill.license}</Chip>{!!c.skill.flags.length && <Chip tone="approval">{c.skill.flags.length} تنبيهات فحص</Chip>}</div>
          </li>)}</ul> : <Empty>مفيش اقتراحات من بحث مكتمل لسه</Empty>}
          {!!value.scout?.refused.length && <details><summary>نتائج الفحص</summary><ul>{value.scout.refused.map((r, i) => <li key={i} dir="auto">{r.name} · {r.reason}</li>)}</ul></details>}
        </Panel>
        <div className="stack">
          <Panel title="تحديثات المصدر">{value.scout?.updates.length ? <ul className="data-list">{value.scout.updates.map(u => <li key={u.name}><Text>{u.name}</Text><SkillLink skill={u.skill} /></li>)}</ul> : <Empty>مفيش تحديثات مرصودة</Empty>}</Panel>
          <Panel title="مستني موافقتك">{value.pending.length ? <ul className="data-list">{value.pending.map(p => <li key={p.id}><Link to={`/approvals?item=proposal-${p.id}`}><Text>{p.scouting?.name ?? p.skillSource?.repo ?? p.reason}</Text></Link></li>)}</ul> : <Empty>مفيش اقتراحات معلّقة</Empty>}</Panel>
          <Panel title="التدريب حسب المهارة">{value.training.length ? <ul className="data-list">{value.training.map(t => <li key={t.employee + t.skill}><Text>{t.name}</Text><Chip tone="trainee"><bdi dir="ltr">{t.skill}</bdi></Chip></li>)}</ul> : <Empty>مفيش تدريب منتظر اعتماد</Empty>}</Panel>
        </div>
      </div>
    </>}
  </div>;
}
