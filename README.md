# Tollgate

**A bouncer and a till for AI agents.** Put Tollgate in front of any API. When an agent calls it, Tollgate:

1. **Checks who is behind the agent.** The agent sends its *Verified by Concordium* badge. Tollgate checks it live in the Concordium **Agent Registry** (CIS-8004) through the hosted **Agent Registry MCP server**: registered, Active, Agent Card hash intact, accountable owner.
2. **Applies the API owner's policy.** That's a blocklist plus a per-agent daily budget. The budget is enforced by Tollgate until Protocol-Level Locks ship, and by the protocol after that.
3. **Charges per call with x402 on Concordium.** Fees are covered by **sponsored transactions**, so the agent's owner never needs CCD for gas.
4. **Binds payment to identity.** The account that signs the payment must be the badge's accountable owner, or the wallet bound to the badge. A copied badge id is useless without the owner's key.
5. **Leaves a record.** Every allow or deny decision becomes a **hash-chained receipt**. The chain head is **anchored on Concordium** (RegisterData), so the log can't be quietly rewritten. This supports EU AI Act Article 12 record keeping, with a lawful route from any call back to an accountable owner.

The demo buyer is **Pocketmoney**, an agent we already run (a capped-allowance spending agent). It's now registered in the Agent Registry and paying on Concordium. It also checks the *seller's* badge before it pays. Agents check each other.

![Dashboard](docs/dashboard.png)

## Concordium components used

| Component | Where |
|---|---|
| Agent Registry (CIS-8004) + Verified by Concordium badge | Both agents are registered. Every call is gated on a live badge check (`src/registry.ts`, `src/gate.ts`) |
| Agent Registry MCP server | `check_badge` and `agent_by_token_address` over MCP JSON-RPC, with the REST `/v1/check-badge` as fallback |
| x402 payments | `@x402/concordium` exact scheme: server, in-process facilitator, buyer client |
| Sponsored transactions | Tollgate's facilitator co-signs each V1 transaction as sponsor and pays the fee |
| Concordium ID (via the registry) | The badge owner's account carries a Concordium ID credential, which gives the lawful disclosure route |
| On-chain data registration | The receipt-chain head is anchored with RegisterData (`src/anchor.ts`) |

## How a call flows

```
Pocketmoney ──GET /api/fx/ngn (X-Agent-Badge)──▶ Tollgate
                                                  │ badge check via Agent Registry MCP ──▶ Concordium testnet
                                                  │ blocklist + daily budget
   ◀── 403 (unverified / revoked / over budget) ──┤  → deny receipt
   ◀── 402 PaymentRequired (payTo, price, feePayer=sponsor)
   signs V1 sponsored transfer ──PAYMENT-SIGNATURE──▶ Tollgate
                                                  │ payer == badge owner?  (else deny receipt)
                                                  │ facilitator verifies 9 rules, co-signs, submits, waits for finality
   ◀── 200 + data + PAYMENT-RESPONSE (tx hash) ───┘  → paid receipt → every N receipts: anchor head on-chain
```

## Run it

You need Node 20+ and three Concordium **testnet** accounts with faucet CCD (Concordium Wallet → Activity → Request CCD):

| Account | Role | Register in the Agent Registry? |
|---|---|---|
| seller | receives payments, writes anchors | yes, as "Tollgate" (owner = this account) |
| sponsor | pays transaction fees for buyers | no |
| buyer | Pocketmoney's wallet | yes, as "Pocketmoney" (owner = this account) |

Register agents at <https://agent-registry.concordium.com> (testnet) and copy each badge id.

```bash
npm install
cp .env.example .env        # fill in addresses, private keys, badges
npm run probe -- <badge>    # confirm the registry sees your badge the way Tollgate will
npm start                   # gateway + dashboard on http://localhost:4020
npm run agent:unverified    # anonymous scraper: refused, no price quoted
npm run agent               # Pocketmoney: verified, pays, gets data, stops at its budget
npm run anchor              # anchor the receipt-chain head now
npm test                    # offline tests (mock registry)
```

Revoke Pocketmoney in the Agent Registry app, run `npm run agent` again, and the next call is refused within seconds.

## Path to mainnet

See [docs/path-to-mainnet.md](docs/path-to-mainnet.md).

## Honest limits

- Budgets are enforced by Tollgate, not the protocol. Protocol-Level Locks are on Concordium's roadmap, and when they ship, the budget moves on-chain.
- The demo prices in test CCD. Switching to a PLT stablecoin (for example USDR or EURR) is a config change in the x402 route (`asset`).
- Tollgate never reveals who owns an agent. It shows the owner *account*. Getting from an account to a person requires Concordium's identity disclosure process: a legal order, the identity provider, and the Privacy Guardians.

MIT licence.
