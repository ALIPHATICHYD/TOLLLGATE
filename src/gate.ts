/**
 * Tollgate: drop-in Express middleware that only serves accountable agents and charges them per call.
 *
 *   1. Identity  — the agent names its Verified by Concordium badge (X-Agent-Badge). Tollgate checks it
 *                  live against the Agent Registry over MCP: registered, Active, card hash intact.
 *   2. Policy    — API-owner blocklist and a per-agent daily budget (app-enforced until
 *                  Protocol-Level Locks ship, then protocol-enforced).
 *   3. Payment   — x402 on Concordium with sponsored transactions: the agent signs a transfer,
 *                  Tollgate's facilitator co-signs as sponsor and pays the fee.
 *   4. Binding   — the paying account must be the badge's accountable owner (or its bound agentWallet),
 *                  so a stolen badge id is useless without the owner's key.
 *   5. Record    — every allow/deny decision becomes a hash-chained receipt, anchored on-chain.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { NextFunction, Request, RequestHandler, Response } from "express";
import { x402Facilitator } from "@x402/core/facilitator";
import type { FacilitatorClient } from "@x402/core/server";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactConcordiumScheme as FacilitatorScheme } from "@x402/concordium/exact/facilitator";
import { ExactConcordiumScheme as ServerScheme } from "@x402/concordium/exact/server";
import { toConcordiumFacilitatorSigner } from "@x402/concordium";
import { config } from "./config.js";
import { checkBadge, type BadgeStatus } from "./registry.js";
import type { Ledger, Receipt } from "./ledger.js";
import { anchorHead } from "./anchor.js";

export const BADGE_HEADER = "x-agent-badge";

type CallCtx = {
  route: string;
  badge: string;
  status: BadgeStatus;
  allowedPayers: string[];
  payer?: string;
  txHash?: string;
  amount?: string;
  denyReason?: string;
};
const als = new AsyncLocalStorage<CallCtx>();

export type GateEvents = { onReceipt?: (r: Receipt) => void };

/** Read the sender out of an x402 Concordium payload without trusting the client's own `sender` field. */
export function payerOf(payload: unknown): string | undefined {
  const p = (payload as { payload?: { signedTransaction?: { header?: { sender?: string } }; sender?: string } })?.payload;
  return p?.signedTransaction?.header?.sender ?? p?.sender;
}

/**
 * Wrap the in-process facilitator so verification also enforces "payer == accountable owner".
 * Exported for tests.
 */
export function bindingFacilitator(inner: FacilitatorClient, getCtx: () => CallCtx | undefined = () => als.getStore()): FacilitatorClient {
  return {
    async getSupported() {
      return inner.getSupported();
    },
    async verify(payload, requirements) {
      const ctx = getCtx();
      const payer = payerOf(payload);
      if (ctx && (!payer || !ctx.allowedPayers.includes(payer))) {
        ctx.denyReason = `payer ${payer ?? "unknown"} is not the accountable owner or bound wallet of badge ${ctx.badge}`;
        return { isValid: false, invalidReason: "payer_not_bound_to_agent", invalidMessage: ctx.denyReason, payer };
      }
      const res = await inner.verify(payload, requirements);
      if (!res.isValid && ctx) ctx.denyReason = `payment rejected: ${res.invalidReason ?? "invalid"}`;
      return res;
    },
    async settle(payload, requirements) {
      const res = await inner.settle(payload, requirements);
      const ctx = getCtx();
      if (ctx) {
        if (res.success) {
          ctx.txHash = res.transaction;
          ctx.payer = res.payer ?? payerOf(payload);
          ctx.amount = requirements.amount;
        } else ctx.denyReason = `settlement failed: ${res.errorReason ?? "unknown"}`;
      }
      return res;
    },
  };
}

export function tollgate(ledger: Ledger, routes: Record<string, { description: string; priceMicroCcd?: string }>, events: GateEvents = {}): RequestHandler[] {
  const record = (r: Parameters<Ledger["append"]>[0]) => {
    const receipt = ledger.append(r);
    events.onReceipt?.(receipt);
    if (config.anchorEvery > 0 && receipt.seq % config.anchorEvery === 0) {
      anchorHead(ledger).catch((e) => console.error("[anchor] failed:", e.message));
    }
    return receipt;
  };

  const deny = (req: Request, res: Response, code: number, error: string, reason: string, badge?: string, status?: BadgeStatus) => {
    record({ badge: badge ?? null, owner: status?.owner ?? null, payer: null, route: `${req.method} ${req.path}`, decision: "deny", reason, amount: "0", txHash: null });
    res.status(code).json({
      error,
      reason,
      howToFix:
        error === "agent_unverified"
          ? "Register your agent in the Concordium Agent Registry (https://agent-registry.concordium.com), then send its badge in the X-Agent-Badge header."
          : undefined,
    });
  };

  // --- 1 + 2: identity and policy, before any price is quoted -------------------------------
  const gate: RequestHandler = async (req: Request, res: Response, next: NextFunction) => {
    const key = `${req.method} ${req.path}`;
    const route = routes[key];
    if (!route) return next();

    const badge = req.header(BADGE_HEADER)?.trim();
    if (!badge) return deny(req, res, 403, "agent_unverified", "no Verified by Concordium badge presented");

    const blocked = ledger.isBlocked(badge);
    if (blocked) return deny(req, res, 403, "agent_blocked", `blocked by API owner: ${blocked}`, badge);

    let status: BadgeStatus;
    try {
      status = await checkBadge(badge);
    } catch (e) {
      return res.status(503).json({ error: "registry_unavailable", reason: (e as Error).message });
    }
    if (!status.verified) return deny(req, res, 403, "agent_unverified", status.reason ?? "badge check failed", badge, status);
    const allowedPayers = [status.owner, status.agentWallet].filter((x): x is string => !!x);
    if (allowedPayers.length === 0) return deny(req, res, 403, "agent_unaccountable", "registry returned no accountable owner for this badge", badge, status);

    const price = BigInt(route.priceMicroCcd ?? config.priceMicroCcd);
    const spent = ledger.spentToday(badge);
    if (spent + price > config.dailyBudgetMicroCcd) {
      return deny(req, res, 403, "budget_exceeded", `daily budget reached (${fmtCcd(spent)} of ${fmtCcd(config.dailyBudgetMicroCcd)} CCD)`, badge, status);
    }

    const ctx: CallCtx = { route: key, badge, status, allowedPayers };
    res.on("finish", () => {
      if (ctx.txHash && res.statusCode < 400) {
        record({ badge, owner: status.owner ?? null, payer: ctx.payer ?? null, route: key, decision: "paid", reason: "verified agent, paid via x402", amount: ctx.amount ?? String(price), txHash: ctx.txHash });
      } else if (ctx.denyReason) {
        record({ badge, owner: status.owner ?? null, payer: ctx.payer ?? null, route: key, decision: "deny", reason: ctx.denyReason, amount: "0", txHash: null });
      }
      // A bare 402 (price quote, no payment attempted) is not a decision and is not recorded.
    });
    res.setHeader("X-Tollgate-Agent", status.name ?? badge);
    als.run(ctx, next);
  };

  // --- 3 + 4: x402 payment with sponsored fees, payer bound to the badge owner -----------------
  const facilitator = new x402Facilitator().register(
    config.network,
    new FacilitatorScheme({
      signer: toConcordiumFacilitatorSigner(config.sponsor.address, config.sponsor.key, { ...config.grpc }),
    }),
  );
  const server = new x402ResourceServer(bindingFacilitator(facilitator as unknown as FacilitatorClient)).register(config.network, new ServerScheme());
  const x402Routes = Object.fromEntries(
    Object.entries(routes).map(([k, r]) => [
      k,
      {
        accepts: [{ scheme: "exact", network: config.network, payTo: config.seller.address, price: { amount: r.priceMicroCcd ?? config.priceMicroCcd, asset: "CCD" }, maxTimeoutSeconds: 120 }],
        description: r.description,
        mimeType: "application/json",
      },
    ]),
  );
  const pay = paymentMiddleware(x402Routes as Parameters<typeof paymentMiddleware>[0], server) as RequestHandler;

  return [gate, pay];
}

export function fmtCcd(micro: bigint | string) {
  const n = Number(BigInt(micro)) / 1_000_000;
  return n.toLocaleString("en-GB", { maximumFractionDigits: 6 });
}
