import { createContext, useContext, type PropsWithChildren, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api/client";
import type { Employee, Task } from "../api/types";
import ar from "../ar.json";

export const OfficeContext = createContext("");
export function useOffice() {
  const office = useContext(OfficeContext);
  return { office, data: api.at(office) };
}
export function useCore() {
  const { office, data } = useOffice();
  const board = useQuery({ queryKey: ["board", office], queryFn: data.board });
  const employees = useQuery({ queryKey: ["employees", office], queryFn: data.employees });
  return { office, data, board, employees };
}
export function useRefresh() {
  const q = useQueryClient(), { office } = useOffice();
  return (...keys: string[]) => Promise.all(keys.map(key => q.invalidateQueries({ queryKey: [key, office] })));
}
export const rangeDate = new Intl.DateTimeFormat("ar-EG-u-nu-latn", { dateStyle: "medium", timeZone: "Africa/Cairo" });
export const fullDate = new Intl.DateTimeFormat("ar-EG-u-nu-latn", { weekday: "long", month: "long", day: "numeric", timeZone: "Africa/Cairo" });
export const clock = new Intl.DateTimeFormat("ar-EG-u-nu-latn", { hour: "numeric", minute: "2-digit", timeZone: "Africa/Cairo" });
export const dateTime = (ts: number) => `${rangeDate.format(ts)} · ${clock.format(ts)}`;
export const today = (ts: number) => rangeDate.format(ts) === rangeDate.format(Date.now());
export const label = (dict: Record<string, string>, value: string) => dict[value] ?? value;
export const employeeName = (list: Employee[] | undefined, id: string) => list?.find(e => e.id === id)?.name ?? id;
export const errText = (error: unknown) => error instanceof Error ? error.message : "حصل خطأ";
export const liveOffice = (office: string, params: Record<string, string> = {}) => "/?" + new URLSearchParams({ office, ...params });
export function employeeState(emp: Employee, task?: Task) {
  if (task?.limitWaitUntil && task.limitWaitUntil > Date.now()) return "limit";
  if (task?.status === "review" || emp.status === "waiting" || emp.status === "waiting_input") return "approval";
  if (task?.status === "blocked" || emp.status === "sick") return "blocked";
  if (emp.status === "working" || emp.status === "thinking") return "working";
  return "idle";
}
export function Text({ children }: { children: string }) {
  return <bdi className="ellipsis" dir="auto" title={children}>{children}</bdi>;
}
export function Chip({ children, tone = "idle", dot = false }: PropsWithChildren<{ tone?: string; dot?: boolean }>) {
  return <span className={`chip tone-${tone}`}>{dot && <i aria-hidden="true" />}{children}</span>;
}
export function Status({ employee, task }: { employee: Employee; task?: Task }) {
  const state = employeeState(employee, task);
  return <Chip tone={state} dot>{label(ar.employeeStatus, state)}</Chip>;
}
export function Panel({ title, extra, children, className = "" }: PropsWithChildren<{ title?: string; extra?: ReactNode; className?: string }>) {
  return <section className={`panel ${className}`}>{(title || extra) && <div className="panel-head"><h2>{title}</h2>{extra}</div>}{children}</section>;
}
export function Empty({ children = "مفيش بيانات لسه" }: PropsWithChildren) { return <p className="empty">{children}</p>; }
export function ErrorText({ error }: { error: unknown }) { return error ? <p className="notice error" role="alert" dir="auto">{errText(error)}</p> : null; }
export function Loading() { return <p className="empty" role="status">جاري التحميل…</p>; }
export function PageHead({ title, children }: PropsWithChildren<{ title: string }>) {
  return <header className="page-heading"><h1>{title}</h1>{children}</header>;
}
