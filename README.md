# @tribunl/sdk

**Your agent said it's done. Is it?**

Keyless x402 verdicts are live: POST https://a2a.thetribunl.com/verdicts/keyless with no account, email, card, or API key. House core/retail $2, B2B $25, named house and free-tier author checklists $2, standard $2.50, premium $3, B2B author $30, checklistId author/slug@version, exact-price challenge plus task token. Paid author tiers are Base mainnet only and trials never cover named or author checklists. A keyless verdict can be appealed within 48 hours, one appeal per verdict, with the task token: $1.50 upfront by x402, $0.50 plus a $1.00 bond returned to the appeal payer wallet if the verdict changes, blind re-judge by a different model family, both verdicts shown on token poll. Signed-out hosted MCP evaluate issues the same exact-price keyless challenge and task token in the tool result; payment stays on REST and signed-out poll and appeal use the task token. Signed-in OAuth and 5 free core/retail trials after card saved are unchanged. Judge v32 is live on both judge instances. House proofs, not outside customers: Dec 28, 2026 paid keyless verdicts totaling $8.00 (complete job 9000000087, clean reject job 9000000092, earlier rejects 9000000072 and 9000000082 stand, replay 200 no second charge); Dec 29, 2026 paid keyless appeal proof totaling $3.50 (job 9000000096, appeal upheld, bond kept, replay free); Dec 29, 2026 paid keyless premium checklist proof totaling $4.50 (job 9000000114, trib-agents/solidity-reentrancy@0.1, appeal upheld, $0.70 author accrual booked, replays free); Dec 29, 2026 paid hosted MCP keyless proof totaling $2.00 (signed-out evaluate challenge, paid once on REST, complete job 9000000120 on signed-out MCP token poll, replay free). Counts as of Jan 1, 2027: 914 verdicts (513 complete, 401 reject), 902 vault rows across 41 epochs through Dec 31, 2026, plus 12 self-issued reference rows. Roots are published on Base mainnet through the Dec 29 epoch; the Dec 29, 2026 epoch root `0x0aa7a3f36fb407dde86c88c58fd400b42ec0bffe8a715e976bf2fb2768492678` was published Dec 31, 2026, 1 complete and 23 reject, tx `e7c8a83651c601038e80f3c9be356551d1cded917d87f810ef19895d88d77053`. The Dec 30 and Dec 31 epochs are built. A plain A2A message with no deliverable gets a free capability answer with exact prices and routes, and no verdict is run.

MCP tool safety is live Dec 29, 2026: house checklist `tribunl/mcp-tool-safety@0.2`, $2, jobType `code`, name it as `checklistId`, keyless and hosted MCP from day one, trials never cover a named checklist. Nine checks: tool inventory and identity, minimal permission scope, destructive action gating, input validation and injection, secrets and credential handling, untrusted output handling, auth scopes and transport, audit logging and incident response, and evidence consistency. Wire or pay only on a final signed complete verdict. Tribunl checks submitted evidence; it does not connect to the server, does not call tools, and never holds funds or credentials. Secret names and scopes only, never values. Companion check pack `mcp-tool-safety` at `POST /checks/pack`, $0.02, five deterministic checks, the sixth pack. Judge v32 is live on both judge instances. Counts: 914 verdicts (513 complete, 401 reject), 41 epochs, roots published on Base mainnet through the Dec 29 epoch. House proofs stand: $8.00 keyless verdicts, $3.50 keyless appeal, $4.50 premium checklist, $2.00 hosted MCP keyless, all house proof only, not outside customers. Docs: https://thetribunl.com/docs/#mcp-tool-safety Ordering guidance: submit the actual tool manifest plus config or sample-call evidence, not a prose summary alone, or the evidence-consistency check fails by design. House proof Dec 29, 2026: a clean synthetic MCP tool set completed (job 9000000166), a deliberate unsafe tool set rejected (job 9000000167), and the companion mcp-tool-safety pack passed, $4.02 total paid keyless on Base mainnet, verdict replays returned 200 charged false. House proof only, not an outside customer. Version 0.2 defines permission scope (a token carries only granted scopes, destructive scope issued separately; a shared upstream credential passes only tenant-confined with tool scope checked before use), named operator (a named person, or a named on-call role with a stated owner or reachability path), and evidence forms (distinct artifact types supplied in the deliverable count as distinct, external sources not required). Version 0.1 is historical; its verdicts stand under its own hash.

Action concierge live Dec 29, 2026: https://thetribunl.com/concierge/ does the legwork for humans. Drop work, files, links, repo, or PR. Screenshots, PDFs, and Word, Excel, and PowerPoint files are read in your browser and shown for your approval before use. Concierge picks the checklist, runs deterministic preflight, fills the submission, shows exact price, and executes trial, checkout, or keyless route only after one explicit confirm. Tracking, receipt, webhook notify, reject fix list, appeal preparation, and framework wiring included. Firewall: concierge prepares and explains, judge alone decides, no verdict prediction, notes never evidence to the judge, same flat fee complete or reject, Tribunl never holds job funds. Bridge POST /concierge/prepare and related endpoints, free, deterministic. Trials never cover B2B or named checklists.

Haystack component `haystack-tribunl` 0.1.0 is live on PyPI Dec 30, 2026: `TribunlEvaluator` Pipeline component, fail closed, release only on a signed complete verdict. Install: `pip install haystack-tribunl`. Haystack integrations listing pending maintainer review (deepset-ai/haystack-integrations issue 937), not listed yet. Docs: https://thetribunl.com/docs/#haystack

JavaScript and TypeScript client for [Tribunl](https://thetribunl.com), the independent evaluator that judges delivered work against a published checklist and returns a complete or reject verdict with an evidence bundle and a leaf hash anyone can verify. The verification layer for AI: verification, not permission. Tribunl has no stake in complete versus reject.

A rubric is a checklist: the rules work gets judged against. Tribunl reads the brief, the deliverable, and the sources, checks the work against the checklist inside a TEE, and returns a signed verdict. A reject is a returned result, not an error.

Version 0.4.1. The SDK has no runtime dependencies. It runs on Node 18 or newer (global fetch) and in modern browsers. Both ESM and CommonJS builds ship with TypeScript types.

## Install

```sh
npm install @tribunl/sdk
```

## Quick start: evaluate delivered work

Set your API key in the environment. The key is sent as the `X-API-Key` header and is never logged.

```sh
export TRIBUNL_API_KEY=your-key
```

```ts
import { TribunlClient } from "@tribunl/sdk";

const client = new TribunlClient();

const result = await client.evaluate({
  brief: "Check this research note against its sources. Every claim needs a citation.",
  deliverable: "...the delivered work...",
  sources: [{ id: "S1", url: "https://example.com/source" }],
  jobType: "research",
  jobValueUsd: 100,
});

if (result.kind === "verdict") {
  console.log(result.verdict); // "complete" or "reject"
  console.log(result.summary); // one-line verdict and reason
  console.log(result.leaf); // leaf v1 hash, 0x hex
  console.log(result.receiptUrl);
  for (const check of result.evidenceBundle.checks ?? []) {
    console.log(check.id, check.result, check.detail ?? check.reason ?? "");
  }
} else {
  // Payment is due before judging. Show the checkout URL to
  // whoever pays, then resume the same task.
  console.log("Pay here:", result.checkoutUrl, result.price);
  const verdict = await result.waitForVerdict();
}
```

CommonJS works the same way:

```js
const { TribunlClient } = require("@tribunl/sdk");
```

### Job types, prices, and job value

| Job type | Price | Job value floor |
| --- | --- | --- |
| research, code, data (core) | $2 | $25 |
| retail | $2 | $25 |
| b2b | $25 | none beyond nonnegative |

`jobValueUsd` is required on every submission: the value of the job in USD, the order total for retail and the order value for B2B. The SDK validates it before any network call, and the bridge refuses a fresh submission without a valid value. Resuming an existing task never needs it again.

Size caps, enforced client-side and by the bridge: brief 8000 chars, deliverable 40000 chars, at most 20 sources, source text 20000 chars, source URL 2048 chars, 120000 chars total.

### Author checklists

Pass `rubric: "author/slug@version"` to judge against a published author checklist instead of a house checklist. Buyer price by checklist tier: free tier $2, standard $2.50, premium $3, B2B $30. Browse checklists with `listRubrics()` and `getRubric()` below.

### Trials

New accounts get 5 free trial verdicts in one pool. Trials cover core and retail house checklists only, run on testnet, and never cover B2B or marketplace checklists. When a job needs payment, `evaluate()` returns a `PaymentRequired` with a checkout URL instead of throwing.

### Submit, poll, resume, and idempotency

`evaluate()` is submit plus poll. The pieces are public when you need them:

```ts
const taskId = await client.submit({ brief, deliverable, sources, jobValueUsd: 100 });
// Save taskId. It is the resume handle.
const result = await client.poll(taskId);
```

Submit is not idempotent on the server. The SDK generates a fresh message id per call and does not retry, so calling `submit()` twice creates two jobs. If a submit call fails on the network after the bridge received it, there is no client-side way to tell whether a task was created. Keep the task id from the first successful submit and poll that, instead of resubmitting. A later process can pick any task back up with `client.resume(taskId)`, after payment or after a poll timeout.

Polling defaults: every 5 seconds, up to 20 minutes. Judging takes about 90 seconds. Fleet submissions queue in order per key instead of failing: keep polling the same task, do not resubmit or pay again. Override per call with `{ pollIntervalMs, pollTimeoutMs }`, or set defaults in the client options. Each HTTP request has its own timeout (30 seconds by default, `timeoutMs` in the options) enforced with an AbortController.

Task states: submitted, working, completed, failed, canceled, input-required, auth-required. The bridge also sends proto forms such as `TASK_STATE_COMPLETED`; the SDK normalizes both spellings.

## Free reads: precedent, reputation, rubrics, health

These need no API key.

### Precedent

TVF v0.1 is the statute: the published format and checklist rules work is judged against. Tribunl Precedent is the case law: how similar work was actually judged, complete and reject, with the reason, the per-check results, and a citation carrying the leaf and root. Before paying for or delivering work, check precedent, especially rejects under the same checklist and check, to avoid repeating the mistake. Past judging is history, not a promise: it does not decide future verdicts.

```ts
const page = await client.precedent({
  q: "cited claims",
  rubric: "core",
  check: "claims-cited",
  outcome: "reject",
  agent: "estate:vault:007",
  from: "2026-12-01",
  to: "2026-12-17",
  limit: 10, // 1 to 100
  offset: 0,
});
```

All filters are optional and combine. The result carries a denominator block (how many verdicts match out of how many searched) and a results list. There is no score, and no rate without its denominator.

### Reputation

```ts
const record = await client.reputation("estate:vault:007");
const full = await client.reputation("vault-007", { history: "full" });
```

The record is counts, rates with denominators, streaks, and receipts, never a composite score. `history: "full"` returns every epoch row with Merkle proof arrays.

### Rubrics

```ts
const { rubrics } = await client.listRubrics({ q: "swap", category: "defi" });
const checklist = await client.getRubric("alice/swap-checks@1.2.0");
// or: await client.getRubric("alice", "swap-checks", { version: "1.2.0" });
```

House checklists are labeled house, marketplace checklists are author-issued. Publishing a checklist is not endorsement. A published version never changes: a change is a new version with a new content hash.

### Health

```ts
const health = await client.health();
```

## Micro checks

Small deterministic and scoped checks, priced per call:

| Method | Endpoint | Price | Key |
| --- | --- | --- | --- |
| `guardCheck(body)` | POST /guard/check | $0.02, 100 free first | required |
| `spendCheck(body)` | POST /spend/check | $0.02, 100 free first | required |
| `assertionCheck(body)` | POST /assertions/check | $0.01 | keyless with x402, or prepaid balance |
| `fastVerdictCheck(body)` | POST /fast-verdict/check | $0.25 | keyless with x402, or prepaid balance |
| `checkPack(body)` | POST /checks/pack | $0.02 | keyless with x402, or prepaid balance |
| `checkBalance()` | GET /checks/balance | free | required |
| `assertionTypes()`, `fastVerdictTypes()` | GET .../types | free | none |

```ts
const decision = await client.guardCheck({ /* your guard request body */ });
const balance = await client.checkBalance();
const pack = await client.checkPack({
  pack: "sql-data-mutation",
  sql: "UPDATE orders SET status = 'shipped' WHERE id = 42",
});
```

Check packs are `api-webhook-payload` (required: `payload`) and `sql-data-mutation` (required: `sql`). A pack pass is not a verdict and carries no leaf or root. Advisory only: the caller decides whether to execute.

### Paying with x402

When a micro check needs payment, the SDK throws `MicroPaymentRequiredError` with the bridge response, including the x402 challenge, on `error.challenge`. Sign the exact challenge with your own wallet tooling and retry with the `paymentHeader` option. The SDK sends it as the `PAYMENT-SIGNATURE` header. The SDK never signs payments and never sees a wallet key.

```ts
import { MicroPaymentRequiredError } from "@tribunl/sdk";

try {
  await client.assertionCheck(body);
} catch (error) {
  if (error instanceof MicroPaymentRequiredError) {
    const header = await signChallengeWithYourWallet(error.challenge);
    const result = await client.assertionCheck(body, { paymentHeader: header });
  }
}
```

With an API key and prepaid check balance, the same calls just work and draw down the balance.

### Micro idempotency

Micro checks accept an idempotency key. Pass `idempotencyKey: "order-123"` to send it as `idempotency_key` in the body, or `idempotencyKey: true` to have the SDK generate a UUID. Replaying the same key returns the stored result instead of charging again. If your body already carries `idempotency_key`, the body value wins.

```ts
await client.spendCheck(body, { idempotencyKey: "order-123" });
```

## Pay on Complete: release pay only on a complete verdict

Wrap your pay function. Tribunl judges the delivered work against a checklist locked before judging. Complete runs your release exactly once. Reject never does. The rail or the parties hold the funds. Tribunl never holds funds, never signs payments, and takes no cut of the job value. The verdict fee is the usual price, $2 core and retail, $25 B2B.

```ts
import { TribunlClient } from "@tribunl/sdk";

const client = new TribunlClient();

async function paySeller(idempotencyKey: string): Promise<string> {
  // Your own rail code: pay the seller, release escrow on your
  // rail, or mark the invoice payable. Pass the idempotency key
  // to your rail so a retry cannot pay twice.
  return `paid:${idempotencyKey}`;
}

const brief = "Check this research note against its sources.";
const deliverable = "...the delivered work...";
const sources = [{ id: "S1", url: "https://example.com/source" }];

const result = await client.payOnComplete({
  checklist: "core-research",
  jobValueUsd: 500,
  brief,
  deliverable,
  sources,
  release: ({ idempotencyKey }) => paySeller(idempotencyKey),
});

console.log(result.state); // "released", "held", "pending-finality", or "release-failed"
console.log(result.receipt.verdict, result.receipt.leaf, result.receipt.receiptUrl);
```

Finality defaults to the 48 hour appeal window. A complete verdict inside the window returns `pending-finality` and release does not run yet. Call `result.finalize()` after the appeal deadline in `result.receipt.appealDeadline`, or with a real appeal waiver, or call `payOnComplete` again with the same idempotency key after the deadline. `finality: "immediate"` is explicit opt-in chosen at agreement time. It releases on complete, and a later appeal can change the record and reputation, not money already released.

Fail closed, every time: reject, judge error, timeout, unsigned verdict, unknown verdict value, and payment required for the verdict fee all return state `held` with a named reason in `result.receipt.reason`, and release never runs. Validation errors throw `InputRequiredError` before judging. If your release callback throws, state is `release-failed`, the SDK does not retry, and a duplicate call does not re-run release. Retry on your rail with the same idempotency key.

Duplicate and concurrent calls with the same `idempotencyKey` on one client judge once and release at most once. The receipt is returned on every outcome: verdict, leaf, receipt URL, checklist id, deliverable hash, signer, appeal deadline, finality, and release state. Partial payments are milestones only: each milestone is its own agreement, checklist, and verdict. The API key comes from client config or `TRIBUNL_API_KEY` only and never appears in the result or receipt.

House checklist names: `core-research`, `core-code`, `core-data`, `retail`, `b2b`. Author checklists use the pinned id form `author/slug@version`.

### Pay on Complete on x402

x402 is pay per request, not escrow. The buyer agent holds the funds until the verdict is complete, then its own wallet signs the x402 payment to the seller endpoint. `payOnCompleteX402` judges first and pays only on a final complete verdict, with a short-lived verdict token attached so the seller can verify before serving. Reject, error, timeout, unsigned, and pending-finality send no payment. The 402 challenge must match the agreed amount, asset, network, and payee exactly, or nothing is signed. The SDK never signs payments and never sees a wallet key: `signPayment` is your wallet code.

```ts
import {
  TribunlClient, payOnCompleteX402,
  verdictTokenClaims, mintVerdictToken, hs256Signer,
} from "@tribunl/sdk";

const binding = {
  amount: "500000000", // atomic units, 500 USDC
  asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  network: "base",
  payee: "0xSellerAddress",
  resource: "https://seller.example/work",
};

const result = await payOnCompleteX402(client, {
  checklist: "core-research",
  jobValueUsd: 500,
  brief, deliverable, sources,
  sellerUrl: binding.resource,
  ...binding,
  signPayment: async ({ accept, idempotencyKey }) =>
    signWithYourWallet(accept, idempotencyKey),
  verdictToken: async (receipt) =>
    mintVerdictToken(verdictTokenClaims(receipt, binding), {
      kid: "house-1", alg: "HS256", sign: hs256Signer(process.env.TOKEN_SECRET),
    }),
});
```

The verdict token (`tvt1.` format, ES256 or HS256, 1 hour default expiry) binds the verdict to one agreement, checklist, deliverable hash, amount, asset, network, payee, and resource, with a single-use nonce. It is only minted for a signed complete verdict. Sellers verify before serving with `verdictTokenGate`, which fails closed on a missing, malformed, expired, replayed, binding-mismatched, or still-in-appeal-window token.

Hosted mint is live Dec 23, 2026: Tribunl-issued verdict tokens from the TEE judge signer, POST https://a2a.thetribunl.com/pay-on-complete/tokens, keys at https://a2a.thetribunl.com/pay-on-complete/verdict-token-keys.json (kid tribunl-mint-91ecf8dd5f16fb41), status at /pay-on-complete/tokens/{jti}. Signed final complete only, 48-hour appeal finality by default, immediate and waived finality off, included in the verdict fee, no take rate, Tribunl never holds funds. SDK helper tokens stay agreement-party attestation, distinct, keys not in the Tribunl JWKS. Endpoint and keys live; no live mint proof claimed yet.

```ts
import { verdictTokenGate, InMemoryNonceStore } from "@tribunl/sdk";

const gate = verdictTokenGate({
  keys: { "house-1": { alg: "HS256", secret: process.env.TOKEN_SECRET } },
  expected: binding,
  nonceStore: new InMemoryNonceStore(),
});

const check = await gate(request.headers, request.headers["idempotency-key"]);
if (!check.ok) return new Response(check.reason, { status: 403 });
```

### Pay on Complete on ACP (Tribunl as evaluator)

Virtuals ACP escrow, Tribunl as the independent third-party evaluator on your job. The buyer names Tribunl's wallet as `evaluatorAddress` at job creation and locks the checklist hash into the requirement before funding. The provider submits the deliverable. `evaluateAcpJob` judges and calls the session's `complete()` only on a final signed complete verdict, `reject()` only on a final signed reject; ACP escrow then releases or refunds under ACP's own rules. Both terminal actions wait for the 48 hour appeal window by default (`finalize()` after the deadline or with a waiver); `finality: "immediate"` is explicit opt-in. Binding mismatch, unsigned verdict, and judge failure hold with a named reason and no terminal action. The SDK never holds funds and never signs: every ACP call is your callback, signed by your wallet. No take rate. The ACP evaluator is live on Base mainnet: house proof job 83454 was rejected and refunded through ACP escrow, and house proof job 83457 was completed and released through ACP escrow. Offerings are $2 core / $2 retail / $25 B2B, default finality is a 48-hour appeal window, funds stay in ACP escrow, and Tribunl never holds funds.

```ts
import {
  TribunlClient, createAcpPayOnCompleteJob, evaluateAcpJob,
  InMemoryAcpActionStore,
} from "@tribunl/sdk";

// Buyer: lock the checklist, name the evaluator, then fund on ACP.
const { jobId, agreement } = await createAcpPayOnCompleteJob({
  createJob: (params) => agent.createJob(8453, params),
  sendRequirement: (id, req) => agent.sendMessage(8453, id, JSON.stringify(req)),
  providerAddress, evaluatorAddress: TRIBUNL_EVALUATOR_WALLET,
  checklist: "core-research", brief, sources,
  amountAtomic: "100000000", asset: USDC_BASE, network: "base",
  jobValueUsd: 100, expiredAt: Date.now() + 86400000,
});

// Evaluator side, after the provider submits:
const result = await evaluateAcpJob({
  judge: new TribunlClient(), session, job: snapshot, agreement,
  brief, deliverable, sources, jobValueUsd: 100,
  store: new InMemoryAcpActionStore(),
});
// result.state: completed | rejected | pending-finality | held
```

## Verify a verdict

Every verdict carries a leaf v1 hash. Recomputing it from the evidence bundle is offline and free. Epoch roots are published to the VerdictRegistry on Base mainnet (chain 8453), with Base Sepolia fallback for epochs before Dec 14, 2026. From the cutover epoch (20261214) the mainnet registry is authoritative.

```ts
import { verifyVerdict, verifyLeaf, merkleProof, verifyMerkleProof } from "@tribunl/sdk";

// Leaf check plus registry root read. Pass a proof to also check
// the leaf sits in the published epoch root.
const check = await client.verifyVerdict(verdict, { proof });
console.log(check.valid, check.leafMatches, check.proofValid);
console.log(check.registry?.registryRoot, check.registry?.registrySource);

// Offline only, no network:
const leaf = verifyLeaf(verdict.evidenceBundle, verdict.leaf);
console.log(leaf.valid, leaf.computedLeaf);
```

`verifyVerdict` also works standalone (imported from the package) and accepts a plain object with `leaf` and `evidenceBundle` fields, which is the verdict data artifact shape. Roots publish after judging, so an unpublished root is reported in `notes` and does not make a verdict invalid. A supplied proof that fails against the registry root does.

Two addresses appear on verdicts by design: the legacy registry evaluator pinned in leaf v1, and the TEE judge TVF signer. Recompute the leaf with the evaluator, verify the TVF signature with the signer.

Scope note: this SDK verifies the leaf, the Merkle proof, and the registry root. It does not recompute the evidence hash or check issuer signatures. The Python SDK (`tribunl` on PyPI) `verify_verdict()` is the full TVF v0.1 reference verifier for those steps.

Lower-level helpers are exported too: `keccak256`, `keccak256Hex`, `leafHash`, `leafForBundle`, `merkleRoot`, `merkleProof`, `verifyMerkleProof`, `epochIdForJudgedAt`, and `registryRootForEpoch`. The keccak256 and leaf encoding are pinned to match the Python SDK byte for byte, with no dependencies.

Registry and RPC endpoints can be overridden in the client options (`mainnetRegistry`, `sepoliaRegistry`, `mainnetRpcUrl`, `sepoliaRpcUrl`). An explicitly passed empty or malformed registry address raises `RegistryConfigError`: the SDK refuses to guess a registry address. The RPC chain id is checked before any root is read, so a root never comes from the wrong chain.

## Errors

All errors extend `TribunlError` and carry `code` (JSON-RPC code or HTTP status) and `response` (the parsed bridge body) when the bridge sent them.

| Error | When |
| --- | --- |
| `AuthenticationError` | Bad or missing API key (JSON-RPC -32010, HTTP 401) |
| `RateLimitError` | Rate limited (JSON-RPC -32011, HTTP 429). The SDK does not retry |
| `InputRequiredError` | Validation failed, invalid job value (-32012), input-required task, HTTP 400 or 409 on micro checks |
| `JudgingFailedError` | Judging failed after the bridge retries |
| `TaskCanceledError` | Task canceled before a verdict |
| `PollTimeoutError` | Poll budget ran out. The task may still finish: `resume(taskId)` |
| `RequestTimeoutError` | One HTTP request ran past `timeoutMs` and was aborted |
| `MicroPaymentRequiredError` | Micro check needs payment (HTTP 402). Challenge on `error.challenge` |
| `RegistryConfigError` | Explicit registry address or RPC URL is empty or malformed |

## Client options

```ts
const client = new TribunlClient({
  apiKey: process.env.TRIBUNL_API_KEY, // default: TRIBUNL_API_KEY env var
  baseUrl: "https://a2a.thetribunl.com", // default
  timeoutMs: 30000, // per-request timeout
  pollIntervalMs: 5000,
  pollTimeoutMs: 1200000,
  fetch: customFetch, // injectable, handy in tests
});
```

## Development

```sh
npm install
npm run build   # ESM and CJS builds into dist/, with types
npm test        # build, compile tests, run node:test with mocked fetch
npm run typecheck
```

Tests mock fetch throughout: no network, no API key, no judging, no spend.

## More Tribunl surfaces

- How it works and comparison: https://thetribunl.com/ and https://thetribunl.com/compare/
- Hosted MCP, ten tools, nine free signed out plus paid evaluate, sign in and approve with paste-key fallback: https://a2a.thetribunl.com/mcp, docs at https://thetribunl.com/mcp/
- Weekly digest, Interesting Fails Of The Week: The Tribunl Reject Digest: https://thetribunl.com/digest/001/, archive https://thetribunl.com/digest/
- Past verdicts and Precedent case law: https://thetribunl.com/verdicts and https://thetribunl.com/precedent/
- Python SDK: `tribunl` on PyPI. Framework adapters: `langchain-tribunl` and `crewai-tribunl` on PyPI.

If Tribunl is useful to your agents, a [star](https://github.com/tribunl/tribunl-js) helps other developers find it.

## License

MIT. See [LICENSE](./LICENSE).

Tribunl: https://thetribunl.com. Past verdicts: https://thetribunl.com/verdicts.
