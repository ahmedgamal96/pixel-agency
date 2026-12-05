import type { EmployeeConfig } from "./employee.js";

// What an employee may be given besides its instructions: Ahmed's Chrome, and each integration of the Integration Market.
// The founder picks from this list for every hire; nothing here names a role or a department.

export interface Capability { id: string; title: string; description: string; external: boolean; available: boolean; why?: string }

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
    ...(ctx.extra ?? []),
  ];
}

const INTEGRATION = /^integration:([a-z0-9][a-z0-9_.-]*)$/i;

// Sets what the capability ids give: Chrome, the integrations, and the list itself. Ids not of a known kind throw.
export function applyCapabilities(cfg: EmployeeConfig, ids: string[]): EmployeeConfig {
  const integrations: string[] = [];
  let chrome = false;
  for (const id of ids) {
    if (id === "chrome") { chrome = true; continue; }
    const m = INTEGRATION.exec(id);
    if (!m) throw new Error(`unknown capability ${id}`);
    integrations.push(m[1]);
  }
  return { ...cfg, chrome: chrome || undefined, integrations: integrations.length ? integrations : undefined, capabilities: ids.length ? [...ids] : undefined };
}
