/** An anonymous scraper: no badge, then a made-up badge. Both are refused before any price is quoted. */
const base = process.env.TOLLGATE_URL ?? "http://localhost:4020";
for (const [label, headers] of [
  ["no badge", {}],
  ["fake badge", { "X-Agent-Badge": process.env.FAKE_BADGE ?? "3kBx2h5Y2veb4hZvAE2c1Zr6DYJwWbPr9xQJJBPWyFnXHF9UuN" }],
] as const) {
  const res = await fetch(`${base}/api/fx/ngn`, { headers });
  const body = await res.json();
  console.log(`🕵️  scraper (${label}) → ${res.status} ${body.error}: ${body.reason}`);
}
