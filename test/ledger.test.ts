import { describe, it, expect } from "vitest";
import { Ledger, GENESIS } from "../src/ledger.js";
import { anchorPayload } from "../src/anchor.js";

const base = { badge: "agentA", owner: "ownerA", payer: "ownerA", route: "GET /x", decision: "paid" as const, reason: "ok", amount: "50000", txHash: "ab" };

describe("receipt chain", () => {
  it("links each receipt to the previous hash", () => {
    const l = new Ledger(":memory:");
    const a = l.append(base);
    const b = l.append({ ...base, decision: "deny", amount: "0", txHash: null, reason: "budget" });
    expect(a.prevHash).toBe(GENESIS);
    expect(b.prevHash).toBe(a.hash);
    expect(l.verify()).toEqual({ ok: true, count: 2 });
  });

  it("detects a rewritten receipt", () => {
    const l = new Ledger(":memory:");
    l.append(base);
    l.append(base);
    l.append(base);
    l.db.prepare("UPDATE receipts SET amount = '1' WHERE seq = 2").run();
    expect(l.verify()).toMatchObject({ ok: false, brokenAt: 2 });
  });

  it("detects a deleted receipt", () => {
    const l = new Ledger(":memory:");
    l.append(base);
    l.append(base);
    l.append(base);
    l.db.prepare("DELETE FROM receipts WHERE seq = 2").run();
    expect(l.verify()).toMatchObject({ ok: false, brokenAt: 3 });
  });

  it("sums only today's paid calls toward the budget", () => {
    const l = new Ledger(":memory:");
    l.append(base);
    l.append(base);
    l.append({ ...base, decision: "deny", amount: "0" });
    l.append({ ...base, badge: "other" });
    expect(l.spentToday("agentA")).toBe(100000n);
  });

  it("fits the anchor in a RegisterData blob", () => {
    expect(anchorPayload(9999, "f".repeat(64)).byteLength).toBeLessThanOrEqual(256);
  });
});
