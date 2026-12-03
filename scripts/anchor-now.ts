/** Anchor the current receipt-chain head on-chain now. */
import { config } from "../src/config.js";
import { Ledger } from "../src/ledger.js";
import { anchorHead, explorerTx } from "../src/anchor.js";
const a = await anchorHead(new Ledger(config.dbPath));
console.log(a ? `anchored seq ${a.seq} head ${a.head}\n${explorerTx(a.txHash)}` : "nothing new to anchor");
