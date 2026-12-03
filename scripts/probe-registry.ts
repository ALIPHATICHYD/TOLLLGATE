/**
 * Check the hosted Agent Registry MCP server from this machine:
 *   npm run probe                 → network status + check_badge schema
 *   npm run probe -- <badge>      → full badge check as Tollgate sees it
 */
import { mcpRpc, mcpCall, checkBadge } from "../src/registry.js";

const badge = process.argv[2];
const tools = (await mcpRpc("tools/list")) as { tools: { name: string; inputSchema?: unknown }[] };
console.log(`MCP tools (${tools.tools.length}):`, tools.tools.map((t) => t.name).join(", "));
for (const n of ["check_badge", "agent_by_token_address"]) {
  console.log(`\n${n} schema:`, JSON.stringify(tools.tools.find((t) => t.name === n)?.inputSchema));
}
try {
  console.log("\nnetwork_status:", JSON.stringify(await mcpCall("network_status", { network: "testnet" })).slice(0, 400));
  console.log("contract_info:", JSON.stringify(await mcpCall("contract_info", { network: "testnet" })).slice(0, 400));
} catch (e) {
  console.log("status calls failed:", (e as Error).message);
}
if (badge) {
  const s = await checkBadge(badge, { fresh: true });
  const { raw, ...rest } = s;
  console.log("\nTollgate view:", rest);
  console.log("raw:", JSON.stringify(raw, null, 2).slice(0, 2000));
}
