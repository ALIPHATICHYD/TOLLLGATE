/**
 * Anchor the receipt-chain head on Concordium with a RegisterData transaction.
 *
 * The data blob is "TOLLGATE:v1:<seq>:<head-hash-hex>" (well under the 256-byte limit),
 * signed by the seller account. Anyone holding a copy of the receipts can recompute
 * the head at <seq> and compare it with the on-chain record on CCDExplorer.
 */
import { AccountAddress, DataBlob, TransactionExpiry, buildBasicAccountSigner } from "@concordium/web-sdk";
import { ConcordiumGRPCNodeClient, credentials } from "@concordium/web-sdk/nodejs";
import { Transaction } from "@concordium/web-sdk/transactions";
import { config } from "./config.js";
import type { Ledger } from "./ledger.js";

export function anchorPayload(seq: number, head: string): Uint8Array {
  return new TextEncoder().encode(`TOLLGATE:v1:${seq}:${head}`);
}

export async function anchorHead(ledger: Ledger): Promise<{ seq: number; head: string; txHash: string } | undefined> {
  const { seq, hash } = ledger.head();
  if (seq === 0 || ledger.lastAnchor()?.seq === seq) return undefined;
  if (!config.seller.key) throw new Error("SELLER_PRIVATE_KEY is not set, so the chain head can't be anchored");

  const client = new ConcordiumGRPCNodeClient(
    config.grpc.host,
    config.grpc.port,
    config.grpc.useTls ? credentials.createSsl() : credentials.createInsecure(),
  );
  const sender = AccountAddress.fromBase58(config.seller.address);
  const { nonce } = await client.getNextAccountNonce(sender);
  const bytes = anchorPayload(seq, hash);
  const data = new DataBlob(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const signable = Transaction.registerData({ data })
    .addMetadata({ sender, nonce, expiry: TransactionExpiry.futureMinutes(5) })
    .build();
  const signed = await Transaction.sign(signable, buildBasicAccountSigner(config.seller.key));
  const txHash = await client.sendTransaction(Transaction.finalize(signed));
  await client.waitForTransactionFinalization(txHash, 60_000);
  const record = { seq, head: hash, txHash: txHash.toString(), ts: new Date().toISOString() };
  ledger.addAnchor(record);
  return record;
}

export function explorerTx(txHash: string) {
  return `https://ccdexplorer.io/testnet/transaction/${txHash}`;
}
export function explorerAccount(address: string) {
  return `https://ccdexplorer.io/testnet/account/${address}`;
}
