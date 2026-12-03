/**
 * Pocketmoney on Concordium: the buyer agent.
 *
 * Pocketmoney is an agent that spends from a capped allowance its owner gives it. Here it:
 *   1. discovers the seller (/.well-known/tollgate.json),
 *   2. checks the SELLER's Verified by Concordium badge in the Agent Registry and refuses to pay
 *      unless the payTo account is that badge's accountable owner (agents check each other),
 *   3. presents its own badge, pays per call with x402 (fees sponsored by the seller),
 *   4. stops itself when its allowance would be exceeded.
 *
 * Env: TOLLGATE_URL, BUYER_ADDRESS, BUYER_PRIVATE_KEY, BUYER_BADGE, ALLOWANCE_CCD (default 0.3), CALLS (default 6)
 */
import { AccountAddress, buildBasicAccountSigner } from "@concordium/web-sdk";
import { ExactConcordiumScheme } from "@x402/concordium/exact/client";
import { CONCORDIUM_TESTNET_CAIP2, getExplorerTxUrl } from "@x402/concordium";
import { wrapFetchWithPayment, x402Client, decodePaymentResponseHeader } from "@x402/fetch";
import { checkBadge } from "../src/registry.js";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`set ${k} in .env`);
  return v;
};
const base = process.env.TOLLGATE_URL ?? "http://localhost:4020";
const allowance = BigInt(Math.round(Number(process.env.ALLOWANCE_CCD ?? "0.3") * 1_000_000));
const calls = Number(process.env.CALLS ?? "6");
const myBadge = need("BUYER_BADGE");
const ccd = (m: bigint) => (Number(m) / 1e6).toString();
const say = (icon: string, msg: string) => console.log(`${icon}  ${msg}`);

async function main() {
  say("🤖", `Pocketmoney starting. Allowance ${ccd(allowance)} CCD, task: fetch NGN rates ${calls} times.`);

  // 1. Discover the seller.
  const seller = (await (await fetch(`${base}/.well-known/tollgate.json`)).json()) as { name: string; badge: string | null; payTo: string };
  say("🔎", `Seller: ${seller.name}`);

  // 2. Check the seller before paying it.
  if (!seller.badge) throw new Error("seller has no Verified by Concordium badge, refusing to pay");
  const sellerStatus = await checkBadge(seller.badge, { fresh: true });
  if (!sellerStatus.verified) throw new Error(`seller badge failed: ${sellerStatus.reason}`);
  if (sellerStatus.owner !== seller.payTo && sellerStatus.agentWallet !== seller.payTo) {
    throw new Error(`seller payTo ${seller.payTo} is not the accountable owner of its badge (${sellerStatus.owner}), refusing to pay`);
  }
  say("✅", `Seller badge verified in the Agent Registry. Owner ${short(sellerStatus.owner!)} == payTo.`);

  // 3. Wallet + x402 client. The policy is Pocketmoney's guardrail: only pay the verified
  //    seller, only in CCD, and never beyond the allowance.
  const signer = { accountAddress: AccountAddress.fromBase58(need("BUYER_ADDRESS")), signer: buildBasicAccountSigner(need("BUYER_PRIVATE_KEY")) };
  let spent = 0n;
  const client = new x402Client()
    .register(CONCORDIUM_TESTNET_CAIP2, new ExactConcordiumScheme(signer))
    .registerPolicy((_v, reqs) =>
      reqs.filter((r) => r.payTo === seller.payTo && (!r.asset || r.asset.toUpperCase() === "CCD") && spent + BigInt(r.amount) <= allowance),
    )
    .setSpendControls(false);
  const pay = wrapFetchWithPayment(fetch, client);

  for (let i = 1; i <= calls; i++) {
    let res: Response;
    try {
      res = await pay(`${base}/api/fx/ngn`, { headers: { "X-Agent-Badge": myBadge } });
    } catch (e) {
      say("🛑", `Call ${i}: stopped by my own allowance policy (${(e as Error).message}).`);
      break;
    }
    const body = (await res.json()) as Record<string, unknown>;
    if (res.ok) {
      const settle = res.headers.get("payment-response") ?? res.headers.get("x-payment-response");
      const info = settle ? decodePaymentResponseHeader(settle) : undefined;
      const amount = BigInt((info as { amount?: string })?.amount ?? "50000");
      spent += amount;
      const usd = (body.rates as Record<string, { parallel: number }>).USD.parallel;
      say("💸", `Call ${i}: paid ${ccd(amount)} CCD (fee sponsored). USD/NGN parallel = ${usd}. Spent ${ccd(spent)}/${ccd(allowance)}`);
      if (info?.transaction) say("  ", `   tx ${getExplorerTxUrl(CONCORDIUM_TESTNET_CAIP2, info.transaction)}`);
    } else {
      say("⛔", `Call ${i}: ${res.status} ${body.error}: ${body.reason}`);
      if (res.status === 403) break;
    }
  }
  say("🧾", `Done. Every decision above is a receipt on the seller's dashboard: ${base}/`);
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
main().catch((e) => {
  say("🛑", e.message);
  process.exit(1);
});
