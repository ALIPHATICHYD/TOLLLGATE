/**
 * Demo seller: a "naira FX feed" API with Tollgate in front of it, plus the owner dashboard.
 */
import express from "express";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { config } from "./config.js";
import { Ledger, type Receipt } from "./ledger.js";
import { tollgate, fmtCcd, BADGE_HEADER } from "./gate.js";
import { checkBadge } from "./registry.js";
import { anchorHead, explorerTx, explorerAccount } from "./anchor.js";

const ledger = new Ledger(config.dbPath);
const app = express();
app.use(express.json());
app.set("trust proxy", true);

// Live receipt stream for the dashboard.
const listeners = new Set<express.Response>();
const broadcast = (r: Receipt) => {
  for (const l of listeners) l.write(`data: ${JSON.stringify(r)}\n\n`);
};

const paidRoutes = {
  "GET /api/fx/ngn": { description: "Live NGN exchange rates (official and parallel market), per call" },
};

// ---- Tollgate in front of the paid API --------------------------------------------------------
app.use(...tollgate(ledger, paidRoutes, { onReceipt: broadcast }));

app.get("/api/fx/ngn", (_req, res) => {
  // Demo data with small jitter so successive calls visibly differ.
  const j = () => 1 + (Math.random() - 0.5) * 0.004;
  res.json({
    base: "NGN",
    asOf: new Date().toISOString(),
    rates: {
      USD: { official: +(1468.2 * j()).toFixed(2), parallel: +(1492.5 * j()).toFixed(2) },
      GBP: { official: +(1936.8 * j()).toFixed(2), parallel: +(1975.0 * j()).toFixed(2) },
      EUR: { official: +(1702.4 * j()).toFixed(2), parallel: +(1731.0 * j()).toFixed(2) },
    },
    note: "Demo dataset served by Tollgate on Concordium testnet",
  });
});

// ---- Discovery: who is this seller, and how do I pay it? --------------------------------------
app.get("/.well-known/tollgate.json", (_req, res) => {
  res.json({
    name: "Tollgate demo: NGN FX feed",
    badge: config.seller.badge || null,
    payTo: config.seller.address,
    sponsor: config.sponsor.address,
    network: config.network,
    badgeHeader: "X-Agent-Badge",
    pricing: Object.fromEntries(Object.keys(paidRoutes).map((k) => [k, { microCcd: config.priceMicroCcd, ccd: fmtCcd(config.priceMicroCcd) }])),
    dailyBudgetCcd: fmtCcd(config.dailyBudgetMicroCcd),
  });
});

// ---- Dashboard API ----------------------------------------------------------------------------
const adminOnly: express.RequestHandler = (req, res, next) => {
  const token = process.env.ADMIN_TOKEN;
  if (token && req.header("x-admin-token") !== token) return res.status(401).json({ error: "admin token required" });
  next();
};

app.get("/api/receipts", (_req, res) => res.json(ledger.list(200)));
app.get("/api/receipts/verify", (_req, res) => res.json({ ...ledger.verify(), head: ledger.head(), lastAnchor: ledger.lastAnchor() ?? null }));
app.get("/api/agents", (_req, res) => res.json({ agents: ledger.agents(), blocked: ledger.blocked() }));
app.get("/api/anchors", (_req, res) => res.json(ledger.anchors().map((a) => ({ ...a, explorer: explorerTx(a.txHash) }))));
app.get("/api/badge/:badge", async (req, res) => {
  try {
    const s = await checkBadge(req.params.badge, { fresh: true });
    res.json({ ...s, ownerExplorer: s.owner ? explorerAccount(s.owner) : null, spentTodayCcd: fmtCcd(ledger.spentToday(req.params.badge)) });
  } catch (e) {
    res.status(503).json({ error: (e as Error).message });
  }
});
app.get("/api/config", (_req, res) =>
  res.json({
    network: config.network,
    seller: config.seller.address,
    sellerExplorer: explorerAccount(config.seller.address),
    sponsor: config.sponsor.address,
    sponsorExplorer: explorerAccount(config.sponsor.address),
    badge: config.seller.badge,
    priceCcd: fmtCcd(config.priceMicroCcd),
    dailyBudgetCcd: fmtCcd(config.dailyBudgetMicroCcd),
    anchorEvery: config.anchorEvery,
    badgeHeader: BADGE_HEADER,
  }),
);
app.post("/api/anchor", adminOnly, async (_req, res) => {
  try {
    const a = await anchorHead(ledger);
    res.json(a ? { ...a, explorer: explorerTx(a.txHash) } : { message: "nothing new to anchor" });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});
app.post("/api/block", adminOnly, (req, res) => {
  const { badge, reason } = req.body ?? {};
  if (!badge) return res.status(400).json({ error: "badge required" });
  ledger.block(badge, reason || "blocked by API owner");
  res.json({ ok: true });
});
app.delete("/api/block/:badge", adminOnly, (req, res) => {
  ledger.unblock(String(req.params.badge));
  res.json({ ok: true });
});
app.get("/api/events", (req, res) => {
  res.set({ "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
  res.flushHeaders();
  listeners.add(res);
  req.on("close", () => listeners.delete(res));
});

const here = path.dirname(fileURLToPath(import.meta.url));
app.use(express.static(path.join(here, "..", "public")));

app.listen(config.port, () => {
  console.log(`Tollgate listening on ${config.publicUrl}`);
  console.log(`  paid route : GET /api/fx/ngn  (${fmtCcd(config.priceMicroCcd)} CCD per call, sponsored fees)`);
  console.log(`  dashboard  : ${config.publicUrl}/`);
  console.log(`  registry   : ${config.registryMode === "mock" ? "MOCK (offline)" : config.registryBase}`);
});
