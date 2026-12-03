/**
 * Agent Registry lookups through Concordium's hosted Agent Registry MCP server.
 *
 * Tollgate asks the registry, not the caller, whether an agent is real:
 *  - is the badge a registered CIS-8004 agent?
 *  - is it Active (not revoked)?
 *  - does its Agent Card still match the hash on-chain?
 *  - which account is accountable for it (owner), and which wallet may pay for it?
 *
 * Primary path: MCP `tools/call` → `check_badge` (+ `agent_by_token_address` for owner/wallet).
 * Fallback path: the same server's REST endpoint `/v1/check-badge/{badge}`.
 */
import { config } from "./config.js";

export type BadgeStatus = {
  badge: string;
  verified: boolean; // registered + Active + card hash matches
  active: boolean;
  owner?: string; // accountable owner account (base58)
  agentWallet?: string; // optional wallet bound with proof of control
  name?: string;
  agentUri?: string;
  reason?: string; // why verification failed
  source: "mcp" | "rest" | "mock";
  checkedAt: number;
  raw?: unknown;
};

const cache = new Map<string, BadgeStatus>();
let rpcId = 0;
let toolArgCache: Record<string, string> | undefined;

/** Call a tool on the hosted MCP server (stateless streamable-HTTP JSON-RPC). */
export async function mcpCall(name: string, args: Record<string, unknown>): Promise<unknown> {
  const body = await mcpRpc("tools/call", { name, arguments: args });
  const result = body as { content?: { type: string; text?: string }[]; structuredContent?: unknown; isError?: boolean };
  if (result?.isError) throw new Error(`MCP ${name} error: ${result.content?.map((c) => c.text).join(" ")}`);
  if (result?.structuredContent) return result.structuredContent;
  const text = result?.content?.find((c) => c.type === "text")?.text;
  if (!text) return result;
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

export async function mcpRpc(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  const res = await fetch(`${config.registryBase}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  if (!res.ok) throw new Error(`MCP HTTP ${res.status}`);
  const ct = res.headers.get("content-type") ?? "";
  const raw = await res.text();
  // Streamable HTTP may answer as SSE: take the last `data:` line.
  const json = ct.includes("event-stream")
    ? JSON.parse(raw.split("\n").filter((l) => l.startsWith("data:")).pop()!.slice(5))
    : JSON.parse(raw);
  if (json.error) throw new Error(`MCP ${method}: ${json.error.message ?? JSON.stringify(json.error)}`);
  return json.result;
}

/**
 * Work out each tool's badge/token argument name from tools/list, so we don't
 * hard-code a schema that may change.
 */
async function badgeArgFor(tool: string): Promise<string> {
  if (!toolArgCache) {
    toolArgCache = {};
    try {
      const list = (await mcpRpc("tools/list")) as { tools: { name: string; inputSchema?: { properties?: Record<string, unknown>; required?: string[] } }[] };
      for (const t of list.tools) {
        const props = Object.keys(t.inputSchema?.properties ?? {});
        const req = t.inputSchema?.required ?? props;
        const pick = req.find((p) => /badge|token|address|id/i.test(p) && !/network/i.test(p)) ?? req.find((p) => !/network/i.test(p));
        if (pick) toolArgCache[t.name] = pick;
      }
    } catch {
      /* fall through to defaults */
    }
  }
  return toolArgCache[tool] ?? "badge";
}

/** Pull the fields we need out of whatever shape the registry returns. */
export function normalise(badge: string, raw: unknown, source: BadgeStatus["source"]): BadgeStatus {
  const flat: Record<string, unknown> = {};
  const walk = (o: unknown, depth = 0) => {
    if (!o || typeof o !== "object" || depth > 4) return;
    for (const [k, v] of Object.entries(o)) {
      const key = k.toLowerCase().replace(/[_-]/g, "");
      if (!(key in flat)) flat[key] = v;
      if (v && typeof v === "object") walk(v, depth + 1);
    }
  };
  walk(raw);
  const str = (...keys: string[]) => {
    for (const k of keys) {
      const v = flat[k];
      if (typeof v === "string" && v) return v;
      if (v && typeof v === "object" && typeof (v as { address?: unknown }).address === "string") return (v as { address: string }).address;
    }
    return undefined;
  };
  const status = str("status", "state");
  const active = flat.active === true || flat.isactive === true || /^active$/i.test(status ?? "");
  const explicit = [flat.verified, flat.valid, flat.ok, flat.pass, flat.passed, flat.badgevalid].find((v) => typeof v === "boolean") as boolean | undefined;
  const cardOk = [flat.cardhashmatches, flat.hashmatches, flat.cardmatches, flat.metadatahashmatches].find((v) => typeof v === "boolean") as boolean | undefined;
  const verified = explicit ?? (active && cardOk !== false);
  const reason = !verified
    ? str("reason", "error", "message") ?? (!active ? "agent is not Active in the Agent Registry" : cardOk === false ? "Agent Card does not match on-chain hash" : "badge check failed")
    : undefined;
  return {
    badge,
    verified,
    active,
    owner: str("owner", "owneraccount", "owneraddress", "accountableowner"),
    agentWallet: str("agentwallet", "wallet"),
    name: str("name", "agentname"),
    agentUri: str("agenturi", "uri"),
    reason,
    source,
    checkedAt: Date.now(),
    raw,
  };
}

async function checkLive(badge: string): Promise<BadgeStatus> {
  try {
    const arg = await badgeArgFor("check_badge");
    const check = await mcpCall("check_badge", { [arg]: badge, network: config.networkName });
    let status = normalise(badge, check, "mcp");
    if (!status.owner) {
      // check_badge may only answer pass/fail; fetch the agent record for owner + wallet.
      try {
        const a = await badgeArgFor("agent_by_token_address");
        const agent = await mcpCall("agent_by_token_address", { [a]: badge, network: config.networkName });
        const extra = normalise(badge, agent, "mcp");
        status = { ...status, owner: extra.owner, agentWallet: status.agentWallet ?? extra.agentWallet, name: status.name ?? extra.name, raw: { check, agent } };
      } catch {
        /* owner stays unknown; payment binding will then refuse */
      }
    }
    return status;
  } catch (mcpErr) {
    const res = await fetch(`${config.registryBase}/v1/check-badge/${encodeURIComponent(badge)}?network=${config.networkName}`);
    if (res.status === 404) return { badge, verified: false, active: false, reason: "badge not found in the Agent Registry", source: "rest", checkedAt: Date.now() };
    if (!res.ok) throw new Error(`registry unreachable (MCP: ${(mcpErr as Error).message}; REST: HTTP ${res.status})`);
    return normalise(badge, await res.json(), "rest");
  }
}

/** Offline fixtures, only used when REGISTRY_MODE=mock (tests and UI work without network). */
export const mockAgents: Record<string, Partial<BadgeStatus>> = process.env.MOCK_AGENTS ? JSON.parse(process.env.MOCK_AGENTS) : {};

export async function checkBadge(badge: string, opts: { fresh?: boolean } = {}): Promise<BadgeStatus> {
  const hit = cache.get(badge);
  if (!opts.fresh && hit && Date.now() - hit.checkedAt < config.badgeCacheMs) return hit;
  let status: BadgeStatus;
  if (config.registryMode === "mock") {
    const m = mockAgents[badge];
    status = m
      ? { badge, verified: true, active: true, source: "mock", checkedAt: Date.now(), ...m }
      : { badge, verified: false, active: false, reason: "badge not found in the Agent Registry", source: "mock", checkedAt: Date.now() };
  } else {
    status = await checkLive(badge);
  }
  cache.set(badge, status);
  return status;
}

export function clearBadgeCache() {
  cache.clear();
}
