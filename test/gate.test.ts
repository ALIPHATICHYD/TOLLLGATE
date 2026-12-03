import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Server } from "node:http";

// Offline: mock registry, dummy keys. No chain access is needed for anything before settlement.
const SELLER = "4FmiTW2L4RvCsSVTjFAavYvrgnPLGNj43eiwPYmbhNqtAcMbWW";
const BUYER = "3kBx2h5Y2veb4hZvAE2c1Zr6DYJwWbPr9xQJJBPWyFnXHF9UuN";
process.env.REGISTRY_MODE = "mock";
process.env.SELLER_ADDRESS = SELLER;
process.env.SPONSOR_ADDRESS = "4UC8o4m8AgTxt5VBFMdLwMCwwJQVJwjesNzW7RPXkACynrULmd";
process.env.SPONSOR_PRIVATE_KEY = "1".repeat(64);
process.env.DAILY_BUDGET_MICROCCD = "100000";

let server: Server;
let url: string;
let ledger: import("../src/ledger.js").Ledger;
let bindingFacilitator: typeof import("../src/gate.js").bindingFacilitator;

beforeAll(async () => {
  const express = (await import("express")).default;
  const { Ledger } = await import("../src/ledger.js");
  const reg = await import("../src/registry.js");
  const gate = await import("../src/gate.js");
  bindingFacilitator = gate.bindingFacilitator;
  reg.mockAgents["pocketmoney"] = { owner: BUYER, name: "Pocketmoney" };
  reg.mockAgents["broke"] = { owner: BUYER, name: "Broke" };
  reg.mockAgents["revoked"] = { verified: false, active: false, reason: "agent is not Active in the Agent Registry" };
  ledger = new Ledger(":memory:");
  const app = express();
  app.use(...gate.tollgate(ledger, { "GET /data": { description: "d" } }));
  app.get("/data", (_q, r) => r.json({ ok: true }));
  await new Promise<void>((res) => (server = app.listen(0, () => res())));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server?.close());

describe("tollgate", () => {
  it("refuses an agent with no badge (403) and records it", async () => {
    const r = await fetch(`${url}/data`);
    expect(r.status).toBe(403);
    expect((await r.json()).error).toBe("agent_unverified");
    expect(ledger.list()[0]).toMatchObject({ decision: "deny", badge: null });
  });

  it("refuses an unknown badge", async () => {
    const r = await fetch(`${url}/data`, { headers: { "X-Agent-Badge": "nobody" } });
    expect(r.status).toBe(403);
  });

  it("refuses a revoked agent", async () => {
    const r = await fetch(`${url}/data`, { headers: { "X-Agent-Badge": "revoked" } });
    expect(r.status).toBe(403);
    expect((await r.json()).reason).toMatch(/not Active/);
  });

  it("quotes a verified agent an x402 price with sponsored fees", async () => {
    const r = await fetch(`${url}/data`, { headers: { "X-Agent-Badge": "pocketmoney" } });
    expect(r.status).toBe(402);
    const header = r.headers.get("payment-required");
    const req = header ? JSON.parse(Buffer.from(header, "base64").toString()) : await r.json();
    const accept = req.accepts[0];
    expect(accept.payTo).toBe(SELLER);
    expect(accept.amount).toBe("50000");
    expect(accept.extra.feePayer).toBe(process.env.SPONSOR_ADDRESS);
  });

  it("enforces the daily budget before quoting", async () => {
    ledger.append({ badge: "broke", owner: BUYER, payer: BUYER, route: "GET /data", decision: "paid", reason: "", amount: "60000", txHash: "x" });
    const r = await fetch(`${url}/data`, { headers: { "X-Agent-Badge": "broke" } });
    expect(r.status).toBe(403);
    expect((await r.json()).error).toBe("budget_exceeded");
  });

  it("honours the API owner's blocklist", async () => {
    ledger.block("pocketmoney", "abuse report");
    const r = await fetch(`${url}/data`, { headers: { "X-Agent-Badge": "pocketmoney" } });
    expect(r.status).toBe(403);
    ledger.unblock("pocketmoney");
  });

  it("rejects a payment signed by someone other than the badge owner", async () => {
    let innerCalled = false;
    const inner = { getSupported: async () => ({ kinds: [], extensions: [], signers: {} }), verify: async () => ((innerCalled = true), { isValid: true }), settle: async () => ({ success: true, transaction: "t", network: "ccd:x" as const }) };
    const ctx = { route: "GET /data", badge: "pocketmoney", status: {} as never, allowedPayers: [BUYER] };
    const f = bindingFacilitator(inner as never, () => ctx);
    const thief = { payload: { signedTransaction: { header: { sender: SELLER } } } };
    const v = await f.verify(thief as never, {} as never);
    expect(v.isValid).toBe(false);
    expect(v.invalidReason).toBe("payer_not_bound_to_agent");
    expect(innerCalled).toBe(false);
    const ok = await f.verify({ payload: { signedTransaction: { header: { sender: BUYER } } } } as never, {} as never);
    expect(ok.isValid).toBe(true);
  });
});
