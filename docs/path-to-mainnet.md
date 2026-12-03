# Tollgate: path to mainnet

## Who pays for it

The buyers are API and data providers who want to sell to AI agents, but only to accountable ones. Examples are market data, research APIs, and paywalled content. Today they choose between blocking all bots and serving anonymous scrapers for free. Tollgate gives them a third option: serve agents that a verified human stands behind, charge them per call, and keep evidence.

## What changes from testnet to mainnet

| Area | Testnet today | Mainnet |
|---|---|---|
| Network | `ccd:4221332d…` (testnet), `grpc.testnet.concordium.com` | `ccd:9dd9ca4d…`, `grpc.mainnet.concordium.software` (one env change; `@x402/concordium` supports both) |
| Registry | CIS-8004 testnet instance via the hosted MCP server | CIS-8004 mainnet (index 10082), same MCP server with `network=mainnet` |
| Price asset | test CCD | a regulated PLT stablecoin (USDR or EURR), set with `asset` in the route config |
| Sponsor | one hot key in env | a sponsor account in a wallet-as-a-service (Dfns) with spending limits, alerting, and a sponsorship budget per seller |
| Seller identity | personal testnet account | business sellers onboard with an **LEI** (company identity flow), so buyers can see a verified company is behind the API |
| Seller wallet | exported private key | Dfns or a WDK-based white-label wallet. Sellers never handle keys or crypto, and can cash out to fiat through an off-ramp |
| Budgets | app-enforced in Tollgate | **Protocol-Level Locks** once live, so the agent's spending limit is enforced by the chain, not by us |
| Receipts | SQLite + RegisterData anchor | Postgres, anchored every N receipts or every hour, with export bundles for auditors (receipts + anchor tx hashes) |

## Shipping plan

1. **Weeks 1–4: npm package.** Publish `tollgate` as Express and Hono middleware, plus a hosted facilitator so sellers don't run a sponsor themselves. Run a design-partner pilot with two or three data APIs.
2. **Months 2–3: hosted dashboard.** Multi-tenant SaaS: LEI onboarding, Dfns wallets, per-seller sponsorship budgets, and receipt export for EU AI Act Article 12 record keeping.
3. **Month 4 onward: network effects.** Agents' reputation scores are built from receipt history across sellers. A2A discovery (Tollgate publishes its Agent Card) means agents find and pay sellers with no integration work.

## Business model

Tollgate takes a percentage of each paid call, plus a monthly fee for the hosted dashboard. Fee sponsorship is priced into the take rate, since a Concordium transaction costs a fraction of a cent.

## Risks and mitigations

- **Agent adoption of badges.** Tollgate's 403 tells the agent exactly how to get verified, and the badge already works across chains (Ethereum, Solana and other supported chains).
- **Sponsor abuse.** Only verified, in-budget agents get a price quote, so the sponsor never pays for anonymous traffic.
- **Regulation.** Tollgate holds no personal data. Disclosure stays with Concordium's identity providers under legal order.
