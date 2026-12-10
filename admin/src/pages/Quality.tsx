import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError } from "../api/client";
import type { Employee, Quality as Stats } from "../api/types";
import { Chip, dateTime, Empty, employeeName, ErrorText, Loading, PageHead, Panel, rangeDate, Text, useCore } from "../components/ui";

const hues = ["--status-ink-working", "--status-ink-limit", "--status-ink-trainee", "--status-ink-approval", "--status-ink-blocked"];
function Trend({ quality, employees }: { quality: Stats; employees?: Employee[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const ids = [...new Set(quality.trends.flatMap(w => w.rows.map(r => r.employee)))];
  useEffect(() => {
    const canvas = ref.current, ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || !ids.length) return;
    const draw = () => {
      const width = canvas.clientWidth;
      if (width < 1) return;
      const height = 195, dpr = window.devicePixelRatio || 1;
      canvas.width = width * dpr; canvas.height = height * dpr;
      ctx.scale(dpr, dpr);
      const style = getComputedStyle(canvas);
      const left = 39, top = 12, inner = width - 55, chart = height - 40;
      ctx.font = "12px IBM Plex Sans Arabic";
      ctx.textAlign = "right";
      for (const n of [0, 25, 50, 75, 100]) {
        const y = top + (100 - n) / 100 * chart;
        ctx.strokeStyle = style.getPropertyValue("--c-border");
        ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(left + inner, y); ctx.stroke();
        ctx.fillStyle = style.getPropertyValue("--c-text-muted"); ctx.fillText(n + "%", left - 6, y + 4);
      }
      const xAt = (i: number) => left + i * inner / Math.max(1, quality.trends.length - 1);
      ctx.textAlign = "center";
      quality.trends.forEach((w, i) => ctx.fillText(String(i + 1), xAt(i), height - 6));
      ids.forEach((id, i) => {
        ctx.fillStyle = ctx.strokeStyle = style.getPropertyValue(hues[i % hues.length]);
        ctx.lineWidth = 2;
        let old: { x: number; y: number } | undefined;
        quality.trends.forEach((w, j) => {
          const r = w.rows.find(row => row.employee === id);
          if (!r) { old = undefined; return; }
          const x = xAt(j), y = top + (1 - r.firstPass / r.finished) * chart;
          if (old) { ctx.beginPath(); ctx.moveTo(old.x, old.y); ctx.lineTo(x, y); ctx.stroke(); }
          ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
          old = { x, y };
        });
      });
    };
    draw();
    const resize = new ResizeObserver(draw);
    resize.observe(canvas);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => { resize.disconnect(); theme.disconnect(); };
  }, [quality]);
  if (!ids.length) return <Empty>مفيش مهام اتراجعت الفترة دي</Empty>;
  return <>
    <canvas ref={ref} className="trend" aria-label="نسبة القبول من أول مرة في آخر 4 أسابيع" role="img" />
    <ul className="chart-key">{ids.map((id, i) => <li key={id}><span className="chart-dot" style={{ background: `var(${hues[i % hues.length]})` }} /><Text>{employeeName(employees, id)}</Text></li>)}</ul>
    <details><summary>بيانات الرسم</summary><div className="table-wrap"><table><thead><tr><th>الموظف</th>{quality.trends.map(w => <th key={w.end}>{rangeDate.format(w.end)}</th>)}</tr></thead>
      <tbody>{ids.map(id => <tr key={id}><td><Text>{employeeName(employees, id)}</Text></td>{quality.trends.map(w => {
        const r = w.rows.find(x => x.employee === id);
        return <td key={w.end}>{r ? `${Math.round(r.firstPass / r.finished * 100)}%` : "—"}</td>;
      })}</tr>)}</tbody></table></div></details>
  </>;
}
export default function Quality() {
  const { office, data, employees } = useCore();
  const summary = useQuery({ queryKey: ["quality", office], queryFn: data.quality });
  const exams = useQuery({ queryKey: ["exams", office], queryFn: data.exams, enabled: !!summary.data });
  const last = new Map([...exams.data?.results ?? []].sort((a, b) => a.ts - b.ts).map(e => [e.employee, e]));
  const back = new Map<string, number>();
  for (const r of summary.data?.rows ?? []) if (r.skill && r.sentBack) back.set(r.skill, (back.get(r.skill) ?? 0) + r.sentBack);
  const most = Math.max(1, ...back.values());
  const unavailable = summary.error instanceof ApiError && summary.error.status === 404;
  return <>
    <PageHead title="الجودة"><Chip>آخر 30 يوم</Chip></PageHead>
    {unavailable ? <Panel><Empty>تحتاج مرحلة الجودة</Empty></Panel> : <ErrorText error={summary.error} />}
    {summary.isPending && <Loading />}
    {summary.data && <>
      <div className="detail-grid">
        <Panel title="اتقبل من أول مرة · 4 أسابيع"><Trend quality={summary.data} employees={employees.data} /></Panel>
        <Panel title="المهام اللي اترجّعت حسب المهارة">
          {back.size ? <ul className="bars">{[...back].sort((a, b) => b[1] - a[1]).map(([skill, n]) => <li key={skill}><Text>{skill}</Text><progress aria-label={skill} value={n} max={most} /><strong>{n}</strong></li>)}</ul> : <Empty>مفيش مهام اترجّعت</Empty>}
        </Panel>
      </div>
      <div className="detail-grid">
        <Panel title="آخر امتحان لكل موظف"><ErrorText error={exams.error} />{last.size ? <div className="table-wrap"><table>
          <thead><tr><th>الموظف</th><th>المهارة</th><th>النتيجة</th><th>التاريخ</th></tr></thead>
          <tbody>{[...last.values()].sort((a, b) => b.ts - a.ts).map(e => <tr key={e.employee}><td><Text>{employeeName(employees.data, e.employee)}</Text></td><td><Text>{e.skill}</Text></td><td><Chip tone={e.passed ? "trainee" : "blocked"}>{e.score}%</Chip></td><td>{dateTime(e.ts)}</td></tr>)}</tbody>
        </table></div> : <Empty>مفيش امتحانات مكتملة</Empty>}</Panel>
        <Panel title="المهارات اللي سجلت دروس جديدة">{summary.data.lessons.length ? <ul className="data-list">{summary.data.lessons.map(l => <li key={l.skill}><Text>{l.skill}</Text><Chip>{l.count}</Chip></li>)}</ul> : <Empty>مفيش دروس جديدة</Empty>}</Panel>
      </div>
    </>}
  </>;
}
