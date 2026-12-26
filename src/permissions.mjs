const WORKER_ALLOW = ["read", "edit", "glob", "grep", "webfetch", "websearch", "skill", "execute"];
const WORKER_DENY = ["subagent", "question"];
const FILE_TOOLS = ["read", "edit", "glob", "grep", "webfetch", "websearch", "skill", "execute", "subagent", "question", "shell"];

export function buildPermissions(slot, { knownMcp = [], globalDenyRules = [] } = {}) {
  const rules = [];
  if (slot.toolsDenied) {
    for (const action of FILE_TOOLS) rules.push({ action, resource: "*", effect: "deny" });
    for (const server of knownMcp) rules.push({ action: `${server}_*`, resource: "*", effect: "deny" });
    rules.push({ action: "opencode_list_mcp_resources", resource: "*", effect: "deny" });
    rules.push({ action: "opencode_read_mcp_resource", resource: "*", effect: "deny" });
    return rules;
  }
  for (const action of WORKER_ALLOW) rules.push({ action, resource: "*", effect: "allow" });
  for (const action of WORKER_DENY) rules.push({ action, resource: "*", effect: "deny" });
  rules.push({ action: "shell", resource: "*", effect: "deny" });
  for (const pattern of slot.shell) rules.push({ action: "shell", resource: pattern, effect: "allow" });
  for (const server of slot.mcp) rules.push({ action: `${server}_*`, resource: "*", effect: "allow" });
  for (const server of knownMcp) {
    if (!slot.mcp.includes(server)) rules.push({ action: `${server}_*`, resource: "*", effect: "deny" });
  }
  for (const rule of globalDenyRules) rules.push({ ...rule });
  return rules;
}
