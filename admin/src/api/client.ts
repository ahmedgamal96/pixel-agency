import type { Action, Capability, Client, ClientDetail, Detail, Employee, Event, Exam, Integration, Lesson, ModelSelection, Office, Proposal, Quality, Quota, Schedule, ScoutSource, Skill, SkillDetail, SkillDevelopment, Task } from "./types";

export class ApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = "ApiError"; }
}
export const officeApi = (office: string, path: string) => `/api/offices/${encodeURIComponent(office)}${path}`;
let session: Promise<void> | undefined;

function openSession() {
  session ??= fetch("/api/admin/session", { method: "POST", headers: { "x-pixel-admin": "1" }, credentials: "same-origin" })
    .then(async response => {
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new ApiError(response.status, data?.error || response.statusText);
      }
    }).catch(error => { session = undefined; throw error; });
  return session;
}
type RequestOptions = { method?: string; body?: unknown; owner?: boolean; headers?: Record<string, string> };
export async function request<T>(path: string, { method, body, owner, headers }: RequestOptions = {}): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin", headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
  const previous = owner ? openSession() : undefined;
  await previous;
  let response = await fetch(path, init);
  if (response.status === 403 && owner) {
    if (session === previous) session = undefined;
    await openSession();
    response = await fetch(path, init);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, data?.error || response.statusText || "تعذر الاتصال بالمكتب");
  return data as T;
}
export const api = {
  offices: () => request<Office[]>("/api/offices"),
  integrations: () => request<{ integrations: Integration[] }>("/api/integrations"),
  at: (office: string) => {
    const get = <T>(path: string, owner = false) => request<T>(officeApi(office, path), { owner });
    const save = <T>(path: string, body: unknown, method = "PUT", owner = false) => request<T>(officeApi(office, path), { method, body, owner });
    return {
      board: () => get<{ tasks: Task[] }>("/board"),
      employees: () => get<Employee[]>("/employees"),
      employee: (id: string) => get<Detail>(`/employees/${encodeURIComponent(id)}/detail`),
      employeeQuality: (id: string) => get<{ lessons: Lesson[]; exams: Exam[] }>(`/employees/${encodeURIComponent(id)}/quality`, true),
      editEmployee: (id: string, body: { prompt: string; model: string }) => save<Detail>(`/employees/${encodeURIComponent(id)}`, body),
      models: () => get<ModelSelection>("/model-selection"),
      proposals: () => get<Proposal[]>("/org/proposals"),
      actions: () => get<Action[]>("/actions", true),
      schedules: () => get<Schedule[]>("/schedules"),
      scheduleSnapshot: async () => {
        const response = await fetch(officeApi(office, "/schedules"));
        if (!response.ok) throw new ApiError(response.status, response.statusText);
        return { list: await response.json() as Schedule[], revision: response.headers.get("x-schedule-revision") };
      },
      saveSchedules: (list: Schedule[], revision: string | null) => request<Schedule[]>(officeApi(office, "/schedules"), {
        method: "PUT", body: list, headers: revision ? { "x-schedule-revision": revision } : undefined,
      }),
      capabilities: () => get<Capability[]>("/capabilities"),
      quota: () => get<Quota>("/quota"),
      goal: () => get<{ text: string }>("/company/goal"),
      setGoal: (text: string) => save<{ text: string }>("/company/goal", { text }),
      events: () => get<{ events: Event[] }>("/activity?limit=10"),
      skills: () => get<Skill[]>("/office-skills"),
      clients: () => get<{ configured: boolean; clients: Client[] }>("/clients", true),
      client: (id: string) => get<ClientDetail>("/clients/" + encodeURIComponent(id), true),
      clientRoot: (path: string, force: boolean) => save("/settings/clients-root", { path, force }, "PUT", true),
      clientState: (id: string, body: { status?: string; preference?: string }) => save("/clients/" + encodeURIComponent(id), body, "PUT", true),
      skillDevelopment: () => get<SkillDevelopment>("/skill-development", true),
      wantSkill: (text: string) => save<{ added: boolean; task: number }>("/skill-development/want", { text }, "POST", true),
      skillSource: (source: ScoutSource, remove = false) => save<ScoutSource[]>("/skill-development/sources", { ...source, remove }, "PUT", true),
      skill: (id: string) => get<SkillDetail>(`/office-skills/${encodeURIComponent(id)}`),
      lint: (content: string) => save<{ lint: string[] }>("/office-skills/lint", { content }, "POST"),
      proposeSkill: (name: string, content: string, reason: string) => save<{ ids: number[] }>("/office-skills/proposals", { name, content, reason }, "POST", true),
      exams: () => get<{ results: Exam[] }>("/exams", true),
      quality: () => get<Quality>("/quality?days=30"),
      meta: () => get<{ configured: boolean; lines: string[] }>("/meta/check", true),
      review: (task: Task, status: "done" | "todo" | "blocked", note?: string) => save<Task>(`/board/tasks/${task.id}`, { status, note, expectedReview: task.updated }),
      answer: (task: Task, answer: string) => save<Task>(`/board/tasks/${task.id}/brief-answer`, { answer, askedAt: task.method?.brief?.askedAt }, "POST", true),
      decide: (action: Action, verb: string, note?: string) => save<Action>(`/actions/${action.id}/${verb}`, { note, ref: action.approvalRef }, "POST", true),
      editAction: (action: Action, text: string) => save<Action>(`/actions/${action.id}/preview`, { text, ref: action.approvalRef }, "PUT", true),
      decideProposal: (p: Proposal, group: boolean, verb: string, note?: string) =>
        save<{ refused?: { id: number; error: string }[]; result?: string }>(`/org/${group ? "groups/" + p.group : "proposals/" + p.id}/${verb}`, { note }, "POST", true),
    };
  },
};
