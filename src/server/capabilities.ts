import type { EmployeeConfig } from "./employee.js";

// What an employee may be given besides its instructions: Ahmed's Chrome, and each integration of the Integration Market.
// The founder picks from this list for every hire; nothing here names a role or a department.

export interface Capability { id: string; title: string; description: string; external: boolean; available: boolean; why?: string }

export const HR_CAPABILITY = "org.hr";
export const hasHrCapability = (cfg: Pick<EmployeeConfig, "capabilities">) => cfg.capabilities?.includes(HR_CAPABILITY) === true;
export const canStaffOffice = (cfg: Pick<EmployeeConfig, "founder" | "capabilities">) => cfg.founder === true || hasHrCapability(cfg);
export const canManageQuality = (cfg: Pick<EmployeeConfig, "founder">) => cfg.founder === true;

export function listCapabilities(ctx: { integrations: Array<{ id: string; name: string; connected: boolean; writes: boolean }>; extra?: Capability[] }): Capability[] {
  return [
    { id: "chrome", title: "يتحكم في Chrome بتاع أحمد", description: "Drives Ahmed's own Chrome (his signed-in sites) through Claude in Chrome. Claude engine only.", external: true, available: true },
    ...ctx.integrations.map((i): Capability => ({
      id: `integration:${i.id}`,
      title: `يستخدم ${i.name}${i.writes ? "" : " (قراية بس)"}`,
      description: `The ${i.name} integration from the Integration Market${i.writes ? "" : ", read only"}.`,
      external: i.writes,
      available: i.connected,
      ...(i.connected ? {} : { why: `${i.name} is not connected in the Integration Market` }),
    })),
    { id: HR_CAPABILITY, title: "التوظيف ومراجعة أداء الفريق", description: "Read team performance and draft hiring or role changes for the owner's approval.", external: false, available: true },
    ...(ctx.extra ?? []),
  ];
}

const META_IDS = new Set(metaCapabilities(false).map((c) => c.id));
const INTEGRATION = /^integration:([a-z0-9][a-z0-9_.-]*)$/i;

// Sets what the capability ids give: Chrome, the integrations, and the list itself. Ids not of a known kind throw.
export function applyCapabilities(cfg: EmployeeConfig, ids: string[]): EmployeeConfig {
  const integrations: string[] = [];
  let chrome = false;
  for (const id of ids) {
    if (id === "chrome") { chrome = true; continue; }
    if (id === HR_CAPABILITY || META_IDS.has(id)) continue; // Internal tools check these capability IDs directly.
    const m = INTEGRATION.exec(id);
    if (!m) throw new Error(`unknown capability ${id}`);
    integrations.push(m[1]);
  }
  return { ...cfg, chrome: chrome || undefined, integrations: integrations.length ? integrations : undefined, capabilities: ids.length ? [...ids] : undefined };
}

// The Meta capabilities (Phase 4): the office holds the token in meta.json; without it they are listed but not available.
export function metaCapabilities(ready: boolean): Capability[] {
  const why = ready ? {} : { why: "This office needs a unique Meta account in meta/<office-id>.json (docs/AGENCY.md §10, then npm run meta:check)" };
  return [
    { id: "meta.publish", title: "النشر على فيسبوك وإنستجرام", description: "Publish posts (text, one image or a carousel) to the Facebook Page and Instagram, now or at a set time, each one after Ahmed approves it.", external: true, available: ready, ...why },
    { id: "meta.inbox", title: "الرسايل والكومنتات على فيسبوك وإنستجرام", description: "Read Messenger and Instagram DMs and the comments on the office's posts, and answer them, each answer after Ahmed approves it. Give it to one employee: that one gets a task when customers write.", external: true, available: ready, ...why },
    { id: "meta.insights", title: "أرقام أداء فيسبوك وإنستجرام", description: "Read the reach and engagement of the posts the office published, and the followers. Read only: no approval needed.", external: false, available: ready, ...why },
  ];
}
