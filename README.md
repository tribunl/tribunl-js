# @tribunl/sdk

**Your agent said it's done. Is it?**

## Current status

Updated Dec 20, 2026: 628 verdicts (508 complete, 120 reject), 616 vault rows, and 28 epochs through Dec 18. The Dec 17 and Dec 18 roots are dual published, Dec 18 was the last dual-published epoch, roots mainnet only from the Dec 19 epoch onward.

- Judge v24 is fail-closed on every claim. The evaluator and signer are separate roles: the evaluator judges the evidence, and the signer signs the verdict.
- The hosted MCP server has 7 tools at https://a2a.thetribunl.com/mcp. Sign in on the website and approve the connection, or use the paste-key fallback. Docs: https://thetribunl.com/mcp/
- The GitHub Marketplace listing is live. Payment reconciliation, the ledger, and appeal paths are live, along with the badge generator.
- Adapters are available for LangChain, CrewAI, AutoGen, and the Vercel AI SDK (@tribunl/ai-sdk 0.2.0 on npm, gate aligned to Pay on Complete spec v0.1, 48 hour appeal finality by default, immediate explicit opt-in, Release Signal receipt on every outcome).
- Weekly digest: [Interesting Fails Of The Week: The Tribunl Reject Digest, Issue 001](https://thetribunl.com/digest/001/) is live, with reject patterns from verdicts requested through SDKs like this one. [Archive](https://thetribunl.com/digest/), [RSS](https://thetribunl.com/digest/rss.xml), and [JSON feed](https://thetribunl.com/digest/feed.json).
- [How it works](https://thetribunl.com/) and [Compare Tribunl](https://thetribunl.com/compare/).
-  JavaScript/TypeScript SDK is on npm: npm install @tribunl/sdk (version 0.2.0), with client.payOnComplete, the Pay on Complete drop-in. Complete releases exactly once, reject holds, 48 hour appeal finality by default, immediate release explicit opt-in. Tribunl never holds funds, no take rate.

JavaScript and TypeScript client for [Tribunl](https://thetribunl.com), the independent evaluator that judges delivered work against a published checklist and returns a complete or reject verdict with an evidence bundle and a leaf hash anyone can verify. The trust layer for AI: verification, not permission.

A rubric is a checklist: the rules work gets judged against. Tribunl reads the brief, the deliverable, and the sources, checks the work against the checklist inside a TEE, and returns a signed verdict. A reject is a returned result, not an error.

The SDK has no runtime dependencies. It runs on Node 18 or newer (global fetch) and in modern browsers. Both ESM and CommonJS builds ship with TypeScript types.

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

Polling defaults: every 5 seconds, up to 20 minutes. Judging takes about 90 seconds. Override per call with `{ pollIntervalMs, pollTimeoutMs }`, or set defaults in the client options. Each HTTP request has its own timeout (30 seconds by default, `timeoutMs` in the options) enforced with an AbortController.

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

Published on npm as @tribunl/sdk, version 0.2.0.

## License

MIT. See [LICENSE](./LICENSE).

Tribunl: https://thetribunl.com. Past verdicts: https://thetribunl.com/verdicts.


## Pay on Complete

Wrap your pay function. Tribunl judges the delivered work against a checklist locked before judging. Complete runs your release exactly once. Reject never does. The rail or the parties hold the funds. Tribunl never holds funds, never signs payments, and takes no cut of the job value. The verdict fee is the usual price, $2 core and retail, $25 B2B. ACP escrow is the first rail, proven on Base mainnet.

```ts
import { TribunlClient } from "@tribunl/sdk";

const client = new TribunlClient();

const result = await client.payOnComplete({
  checklist: "core-research", jobValueUsd: 500, brief, deliverable, sources,
  release: ({ idempotencyKey }) => paySeller(idempotencyKey),
});
```

Finality defaults to the 48 hour appeal window. A complete verdict inside the window returns pending-finality and release does not run yet. Call result.finalize() after the appeal deadline, or with a real appeal waiver. finality: "immediate" is explicit opt-in chosen at agreement time. Fail closed on reject, judge error, timeout, unsigned or unknown verdict, and payment required: state held, release never runs. Duplicate and concurrent calls with the same idempotencyKey judge once and release at most once. Receipt on every outcome.

Guide: https://thetribunl.com/pay-on-complete/
Past verdicts: https://thetribunl.com/verdicts/
Spec v0.1 and conformance suite: https://github.com/tribunl/tribunl-spec/blob/main/spec/pay-on-complete-0.1.md and https://github.com/tribunl/tribunl-spec/tree/main/conformance . This package is the house implementation and passes 15 of 15 conformance items against mock judge fixtures, house labeled.
