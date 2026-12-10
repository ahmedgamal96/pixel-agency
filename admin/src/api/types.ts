export interface Employee {
  id: string; name: string; role: string; department: string | null; color: string; status: string;
  look?: Record<string, string>; model: string | null; primaryModel: string | null; fallbackModel: string | null;
  clients?: string[];
  engine: string; trainee: boolean; founder: boolean; capabilities: string[]; skills: string[]; task: number | null;
}
export interface Detail extends Employee {
  prompt: string; configuredModel: string | null; projectSkills: { name: string }[];
}
export interface Office { id: string; name: string; renderStyle: "smooth" | "pixel" }
export interface Task {
  id: number; title: string; detail: string; owner: string; status: string; created: number; updated: number; skill?: string;
  client?: string; clientName?: string;
  stage?: string; limitWaitUntil?: number; exam?: unknown;
  method?: { output?: string; brief?: { questions: string[]; answers: string[]; askedAt: number }; approvedAt?: number; sendBacks?: number[]; checks: { score: number; passed: boolean }[] };
  notes: { ts: number; text: string; by: string }[];
}
export interface Action {
  id: number; by: string; task?: number; kind: string; summary: string; status: string; created: number; decided?: number;
  client?: string; clientName?: string;
  at?: number; note?: string; error?: string; account?: string; approvalRef?: string; preview: { text: string; images: string[] };
  result?: { text: string; links: string[] };
}
export interface Proposal {
  id: number; kind: string; by: string; target?: string; status: string; created: number; decided?: number;
  group?: number; reason: string; result?: string;
  hire?: { name: string; role: string; department: string; prompt: string; model?: string; fallbackModel?: string; skills?: string[]; capabilities: string[]; schedules: Schedule[] };
  change?: { role?: string; department?: string; prompt?: string; model?: string; fallbackModel?: string; skills?: string[]; capabilities?: string[]; schedules?: Schedule[] };
  skill?: { name: string; content: string; before?: string };
  exam?: { skill: string; cases: ExamCase[] }; retrain?: { skill: string };
  client?: { name: string; folder: string; kind: string; services: string[]; kpis: string[]; team: { employee: string; role: string }[] };
  clientPrefs?: { id: string; text: string };
  scouting?: ScoutProposal; skillSource?: ScoutSource;
}
export interface Schedule { id: string; owner: string; title: string; detail: string; enabled: boolean; review: boolean; when: string; lastRun?: number; nextRun?: number | null }
export interface Budget { pct: number; resetsAt: number; windowMin?: number }
export interface Quota { claude: { fiveHour: Budget | null; week: Budget | null } | null; codex: { primary: Budget | null; secondary: Budget | null } | null }
export interface Event { id: number; ts: number; kind: string; empName?: string; emp?: string; data?: Record<string, unknown> }
export interface Skill { name: string; description: string; criteria: number; lint: string[]; holders: string[]; lessons: number }
export interface Lesson { ts: number; skill?: string; task?: number; note: string; absorbed?: boolean; employee?: string }
export interface ExamCase { id: string; title: string; brief: string; required: string[] }
export interface Exam { id: number; employee: string; skill: string; score: number; passed: boolean; ts: number; cases: { id: string; score: number; missingPoints: string[] }[] }
export interface SkillDetail { content: string; lessons: Lesson[]; examples: string[]; cases: ExamCase[] }
export interface Capability { id: string; title: string; description: string; available: boolean; external: boolean; why?: string; holders: string[] }
export interface Integration { id: string; name: string; description?: string; added: boolean; ok?: boolean; error?: string }
export interface QualityRow { employee: string; skill?: string; finished: number; firstPass: number; sentBack: number; lastExam?: number }
export interface Quality { rows: QualityRow[]; trends: { end: number; rows: QualityRow[] }[]; lessons: { skill: string; count: number }[] }
export interface ModelSelection { platform: string | null; models: { id: string; name: string; provider: string }[]; employees: { id: string; manual: string | null; primary: string | null }[] }

export interface ScoutSource { repo: string; path: string; note?: string; added?: string }
export interface ScoutSkill { hash: string; repo: string; sha: string; path: string; name: string; description: string; license: string | null; flags: { file: string; flag: string }[]; scripts: string[] }
export interface ScoutProposal { name: string; source: ScoutSkill; adapted: string; assign: string[]; cases?: ExamCase[]; flags: ScoutSkill["flags"]; scripts: string[]; matched: string[]; conflicts?: string[]; changes?: { heading: string; before: string; after: string }[] }
export interface SkillDevelopment {
  sources: ScoutSource[]; daily: string | false; needs: { text: string; from: string; weight: number }[]; pending: Proposal[];
  scout: { ts: number; candidates: { skill: ScoutSkill; score: number; matched: string[] }[]; updates: { name: string; from: string; to: string; skill: ScoutSkill }[];
    refused: { name: string; reason: string }[]; stoppedAt?: string; retryAfter?: number; requests: number } | null;
  training: { employee: string; skill: string; name: string }[];
}

export interface Client {
  id: string; name: string; folder: string; kind: "client" | "leads"; status: string; services: string[]; kpis: string[];
  open: number; waiting: number; team: { id: string; name: string; role: string }[]; lastDelivery?: ClientDelivery;
}
export interface ClientDelivery { task: number; path: string; at: number; approved?: number }
export interface ClientDetail extends Client {
  summary: string; preferences: string; lessons: string; deliveries: ClientDelivery[]; tasks: Task[];
  map: { brief: string[]; assets: string[]; designs: string[]; reports: string[]; ads: string[]; deliver: Record<string, string> };
}
