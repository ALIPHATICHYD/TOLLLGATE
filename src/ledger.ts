/**
 * Tollgate's ledger: a hash-chained receipt log plus per-agent spend and the API owner's blocklist.
 *
 * Every decision (deny, paid) becomes a receipt whose hash covers the previous receipt's hash,
 * so editing or deleting any past row breaks every hash after it. The chain head is periodically
 * anchored on Concordium (see anchor.ts), which makes the log tamper-evident to outsiders too.
 *
 * Receipts hold no personal data: badge id, accountable owner *account address*, decision, amount, tx hash.
 * The route from an account back to a real person exists only through Concordium's identity
 * disclosure process (identity provider + Privacy Guardians, under a legal order). Tollgate cannot
 * do it and does not try.
 */
import Database from "better-sqlite3";
import { createHash } from "node:crypto";

export type Decision = "paid" | "deny";
export type Receipt = {
  seq: number;
  ts: string;
  badge: string | null;
  owner: string | null;
  payer: string | null;
  route: string;
  decision: Decision;
  reason: string;
  amount: string; // microCCD
  txHash: string | null;
  prevHash: string;
  hash: string;
};
export type Anchor = { seq: number; head: string; txHash: string; ts: string };

export const GENESIS = "0".repeat(64);

export function receiptHash(r: Omit<Receipt, "hash">): string {
  const canonical = JSON.stringify([r.seq, r.ts, r.badge, r.owner, r.payer, r.route, r.decision, r.reason, r.amount, r.txHash, r.prevHash]);
  return createHash("sha256").update(canonical).digest("hex");
}

export class Ledger {
  db: Database.Database;
  constructor(path: string) {
    this.db = new Database(path);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS receipts (
        seq INTEGER PRIMARY KEY, ts TEXT NOT NULL, badge TEXT, owner TEXT, payer TEXT, route TEXT NOT NULL,
        decision TEXT NOT NULL, reason TEXT NOT NULL, amount TEXT NOT NULL, tx_hash TEXT, prev_hash TEXT NOT NULL, hash TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS anchors (seq INTEGER PRIMARY KEY, head TEXT NOT NULL, tx_hash TEXT NOT NULL, ts TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS blocked (badge TEXT PRIMARY KEY, reason TEXT, ts TEXT NOT NULL);
    `);
  }

  head(): { seq: number; hash: string } {
    const row = this.db.prepare("SELECT seq, hash FROM receipts ORDER BY seq DESC LIMIT 1").get() as { seq: number; hash: string } | undefined;
    return row ?? { seq: 0, hash: GENESIS };
  }

  append(r: Omit<Receipt, "seq" | "ts" | "prevHash" | "hash">): Receipt {
    const tx = this.db.transaction(() => {
      const h = this.head();
      const base = { ...r, seq: h.seq + 1, ts: new Date().toISOString(), prevHash: h.hash };
      const full: Receipt = { ...base, hash: receiptHash(base) };
      this.db
        .prepare(`INSERT INTO receipts VALUES (@seq,@ts,@badge,@owner,@payer,@route,@decision,@reason,@amount,@txHash,@prevHash,@hash)`)
        .run(full);
      return full;
    });
    return tx();
  }

  list(limit = 100): Receipt[] {
    return (this.db.prepare("SELECT * FROM receipts ORDER BY seq DESC LIMIT ?").all(limit) as Record<string, unknown>[]).map(toReceipt);
  }

  /** Recompute the whole chain. Returns the first broken seq, if any. */
  verify(): { ok: boolean; count: number; brokenAt?: number } {
    const rows = (this.db.prepare("SELECT * FROM receipts ORDER BY seq ASC").all() as Record<string, unknown>[]).map(toReceipt);
    let prev = GENESIS;
    for (const r of rows) {
      const { hash, ...rest } = r;
      if (r.prevHash !== prev || receiptHash(rest) !== hash) return { ok: false, count: rows.length, brokenAt: r.seq };
      prev = hash;
    }
    return { ok: true, count: rows.length };
  }

  /** microCCD this agent has paid since UTC midnight. */
  spentToday(badge: string): bigint {
    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    const rows = this.db.prepare("SELECT amount FROM receipts WHERE badge = ? AND decision = 'paid' AND ts >= ?").all(badge, since.toISOString()) as { amount: string }[];
    return rows.reduce((a, r) => a + BigInt(r.amount), 0n);
  }

  agents() {
    return this.db
      .prepare(
        `SELECT badge, MAX(owner) owner, COUNT(*) calls, SUM(decision='paid') paid, SUM(decision='deny') denied,
                MAX(ts) last_seen FROM receipts WHERE badge IS NOT NULL GROUP BY badge ORDER BY last_seen DESC`,
      )
      .all();
  }

  block(badge: string, reason: string) {
    this.db.prepare("INSERT OR REPLACE INTO blocked VALUES (?,?,?)").run(badge, reason, new Date().toISOString());
  }
  unblock(badge: string) {
    this.db.prepare("DELETE FROM blocked WHERE badge = ?").run(badge);
  }
  isBlocked(badge: string): string | undefined {
    return (this.db.prepare("SELECT reason FROM blocked WHERE badge = ?").get(badge) as { reason: string } | undefined)?.reason;
  }
  blocked() {
    return this.db.prepare("SELECT * FROM blocked").all();
  }

  addAnchor(a: Anchor) {
    this.db.prepare("INSERT OR REPLACE INTO anchors VALUES (@seq,@head,@txHash,@ts)").run(a);
  }
  anchors(): Anchor[] {
    return (this.db.prepare("SELECT * FROM anchors ORDER BY seq DESC").all() as Record<string, string | number>[]).map((r) => ({
      seq: Number(r.seq),
      head: String(r.head),
      txHash: String(r.tx_hash),
      ts: String(r.ts),
    }));
  }
  lastAnchor(): Anchor | undefined {
    return this.anchors()[0];
  }
}

function toReceipt(r: Record<string, unknown>): Receipt {
  return {
    seq: Number(r.seq),
    ts: String(r.ts),
    badge: (r.badge as string) ?? null,
    owner: (r.owner as string) ?? null,
    payer: (r.payer as string) ?? null,
    route: String(r.route),
    decision: r.decision as Decision,
    reason: String(r.reason),
    amount: String(r.amount),
    txHash: (r.tx_hash as string) ?? null,
    prevHash: String(r.prev_hash),
    hash: String(r.hash),
  };
}
