import { CONCORDIUM_TESTNET_CAIP2 } from "@x402/concordium";

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") throw new Error(`Missing env var ${name} (see .env.example)`);
  return v;
}
const opt = (name: string, fallback = "") => process.env[name] ?? fallback;

export const config = {
  port: Number(opt("PORT", "4020")),
  publicUrl: opt("PUBLIC_URL", "http://localhost:4020"),
  network: CONCORDIUM_TESTNET_CAIP2 as `${string}:${string}`,
  networkName: "testnet" as const,
  grpc: { host: opt("CCD_GRPC_HOST", "grpc.testnet.concordium.com"), port: Number(opt("CCD_GRPC_PORT", "20000")), useTls: opt("CCD_GRPC_TLS", "true") !== "false" },

  /** Hosted Agent Registry MCP server (also serves REST under /v1). */
  registryBase: opt("REGISTRY_BASE", "https://agent-registry-mcp.concordium.com"),
  /** "live" talks to the registry; "mock" uses test/fixtures for offline development only. */
  registryMode: opt("REGISTRY_MODE", "live") as "live" | "mock",
  badgeCacheMs: Number(opt("BADGE_CACHE_MS", "5000")),

  /** Seller: receives payments, owns the Tollgate agent in the registry, writes audit anchors. */
  seller: {
    get address() { return env("SELLER_ADDRESS"); },
    get key() { return opt("SELLER_PRIVATE_KEY"); },
    badge: opt("TOLLGATE_BADGE"),
  },
  /** Sponsor: the x402 facilitator account that pays transaction fees for buyers. */
  sponsor: {
    get address() { return env("SPONSOR_ADDRESS"); },
    get key() { return env("SPONSOR_PRIVATE_KEY"); },
  },

  /** Price per call in microCCD (1 CCD = 1,000,000). */
  priceMicroCcd: opt("PRICE_MICROCCD", "50000"),
  /** Per-agent daily budget in microCCD, enforced at the gate until Protocol-Level Locks ship. */
  dailyBudgetMicroCcd: BigInt(opt("DAILY_BUDGET_MICROCCD", "200000")),
  /** Anchor the receipt-chain head on-chain every N receipts (0 = manual only). */
  anchorEvery: Number(opt("ANCHOR_EVERY", "10")),
  dbPath: opt("DB_PATH", "tollgate.db"),
};
