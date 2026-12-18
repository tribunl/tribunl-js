import assert from "node:assert/strict";
import test from "node:test";

import {
  AuthenticationError,
  InputRequiredError,
  JudgingFailedError,
  MicroPaymentRequiredError,
  PaymentRequired,
  PollTimeoutError,
  RateLimitError,
  RegistryConfigError,
  RequestTimeoutError,
  TaskCanceledError,
  TribunlClient,
  isPaymentRequired,
  keccak256Hex,
  leafForBundle,
  leafHash,
  merkleProof,
  merkleRoot,
  registryRootForEpoch,
  verifyLeaf,
  verifyMerkleProof,
  verifyVerdict,
} from "../src/index.js";
import type { FetchLike } from "../src/index.js";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** Mock fetch: replies from a queue, or from a handler function. */
function mockFetch(
  replies:
    | { status?: number; json: unknown }[]
    | ((call: Call) => { status?: number; json: unknown }),
): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const queue = Array.isArray(replies) ? [...replies] : null;
  const fetchImpl: FetchLike = async (url, init) => {
    const call: Call = {
      url,
      method: init?.method ?? "GET",
      headers: init?.headers ?? {},
      body: init?.body ? (JSON.parse(init.body) as unknown) : undefined,
    };
    calls.push(call);
    const reply = queue ? queue.shift() : (replies as (c: Call) => { status?: number; json: unknown })(call);
    if (!reply) throw new Error(`mock fetch ran out of replies at ${url}`);
    return {
      status: reply.status ?? 200,
      text: async () => JSON.stringify(reply.json),
    };
  };
  return { fetch: fetchImpl, calls };
}

const JOB = {
  brief: "Check this note against its sources.",
  deliverable: "The delivered note.",
  sources: [{ id: "S1", url: "https://example.com/source" }],
  jobValueUsd: 100,
};

const BUNDLE = {
  jobId: 9000000011,
  verdict: "complete",
  evidenceHash: "0x" + "11".repeat(32),
  evaluator: "0x2e00640fb3a1bef2a12dbe6c77a995178c782f43",
  judgedAt: "2026-01-01T00:00:00Z",
  checks: [{ id: "claims-cited", result: "pass", detail: "all claims cited" }],
};
// Leaf for BUNDLE, computed by the Python SDK (tribunl 0.1.9)
// leaf_hash(9000000011, "complete", 0x1111..., evaluator, 1767225600).
const BUNDLE_LEAF = "0x94b368198aef622ff3946f09170b654623acab7dd835e92a857ac89d240882a8";

function completedTask(state: string): Record<string, unknown> {
  return {
    id: "task-1",
    status: { state },
    artifacts: [
      {
        name: "tribunl-verdict-text",
        parts: [{ text: "complete: the note matches its sources" }],
      },
      {
        name: "tribunl-verdict-data",
        parts: [
          {
            data: {
              verdict: "complete",
              leaf: BUNDLE_LEAF,
              rubricVersion: "core@1.0.0",
              receiptUrl: "https://thetribunl.com/verdicts/task-1",
              evidenceBundle: BUNDLE,
            },
          },
        ],
      },
    ],
  };
}

test("submit sends the A2A SendMessage shape with auth headers", async () => {
  const { fetch, calls } = mockFetch([{ json: { result: { task: { id: "task-1" } } } }]);
  const client = new TribunlClient({ apiKey: "test-key", fetch });
  const taskId = await client.submit({ ...JOB, rubric: "alice/checklist@1.0.0" });
  assert.equal(taskId, "task-1");
  assert.equal(calls.length, 1);
  const call = calls[0] as Call;
  assert.equal(call.url, "https://a2a.thetribunl.com/");
  assert.equal(call.method, "POST");
  assert.equal(call.headers["X-API-Key"], "test-key");
  assert.equal(call.headers["A2A-Version"], "1.0");
  const body = call.body as {
    jsonrpc: string;
    method: string;
    params: { message: { messageId: string; role: string; parts: unknown[] } };
  };
  assert.equal(body.jsonrpc, "2.0");
  assert.equal(body.method, "SendMessage");
  assert.equal(body.params.message.role, "ROLE_USER");
  assert.ok(body.params.message.messageId.length >= 32);
  const parts = body.params.message.parts as { text?: string; data?: Record<string, unknown> }[];
  assert.equal(parts[0]?.text, JOB.brief);
  assert.deepEqual(parts[1]?.data, {
    brief: JOB.brief,
    deliverable: JOB.deliverable,
    sources: JOB.sources,
    jobType: "research",
    jobValueUsd: 100,
    rubric: "alice/checklist@1.0.0",
  });
});

test("submit validation fails before any network call", async () => {
  const { fetch, calls } = mockFetch([]);
  const client = new TribunlClient({ apiKey: "test-key", fetch });
  const bad: [unknown, RegExp][] = [
    [{ ...JOB, jobValueUsd: undefined }, /jobValueUsd is required/],
    [{ ...JOB, jobValueUsd: 10 }, /below the \$25\.00 minimum/],
    [{ ...JOB, jobType: "b2b", jobValueUsd: -1 }, /nonnegative/],
    [{ ...JOB, brief: "x".repeat(8001) }, /brief is 8001 chars/],
    [{ ...JOB, deliverable: "x".repeat(40001) }, /deliverable is 40001 chars/],
    [{ ...JOB, sources: Array.from({ length: 21 }, (_, i) => ({ id: `S${i}`, text: "t" })) }, /over the 20 cap/],
    [{ ...JOB, sources: [{ id: "S1" }] }, /needs text and\/or url/],
    [{ ...JOB, rubric: "not-a-rubric" }, /author checklist id/],
  ];
  for (const [input, pattern] of bad) {
    await assert.rejects(
      client.submit(input as typeof JOB),
      (error: unknown) =>
        error instanceof InputRequiredError && pattern.test((error as Error).message),
    );
  }
  // B2B has no floor beyond nonnegative.
  const ok = mockFetch([{ json: { result: { task: { id: "t" } } } }]);
  const b2b = new TribunlClient({ apiKey: "k", fetch: ok.fetch });
  assert.equal(await b2b.submit({ ...JOB, jobType: "b2b", jobValueUsd: 0 }), "t");
  assert.equal(calls.length, 0);
});

test("submit maps JSON-RPC error codes to typed errors", async () => {
  const cases: [number, new (...args: never[]) => Error][] = [
    [-32010, AuthenticationError],
    [-32011, RateLimitError],
    [-32012, InputRequiredError],
  ];
  for (const [code, errorClass] of cases) {
    const { fetch } = mockFetch([
      { json: { error: { code, message: "bridge says no" } } },
    ]);
    const client = new TribunlClient({ apiKey: "k", fetch });
    await assert.rejects(client.submit(JOB), errorClass);
  }
});

test("submit without a key fails before the network", async () => {
  const { fetch, calls } = mockFetch([]);
  const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } })
    .process.env;
  const saved = env["TRIBUNL_API_KEY"];
  delete env["TRIBUNL_API_KEY"];
  try {
    const client = new TribunlClient({ fetch });
    await assert.rejects(client.submit(JOB), AuthenticationError);
    assert.equal(calls.length, 0);
  } finally {
    if (saved !== undefined) env["TRIBUNL_API_KEY"] = saved;
  }
});

test("evaluate polls proto states through to a verdict", async () => {
  const { fetch, calls } = mockFetch([
    { json: { result: { task: { id: "task-1" } } } },
    { json: { id: "task-1", status: { state: "TASK_STATE_WORKING" } } },
    { json: completedTask("TASK_STATE_COMPLETED") },
  ]);
  const client = new TribunlClient({ apiKey: "k", fetch, pollIntervalMs: 1 });
  const result = await client.evaluate(JOB);
  assert.equal(result.kind, "verdict");
  if (result.kind !== "verdict") throw new Error("expected verdict");
  assert.equal(result.verdict, "complete");
  assert.equal(result.summary, "complete: the note matches its sources");
  assert.equal(result.leaf, BUNDLE_LEAF);
  assert.equal(result.jobId, 9000000011);
  assert.equal(result.rubricVersion, "core@1.0.0");
  assert.equal(result.receiptUrl, "https://thetribunl.com/verdicts/task-1");
  assert.equal(calls[1]?.url, "https://a2a.thetribunl.com/tasks/task-1");
  assert.equal(calls[1]?.headers["A2A-Version"], "1.0");
});

test("auth-required returns PaymentRequired and waitForVerdict resumes", async () => {
  const { fetch } = mockFetch([
    { json: { result: { task: { id: "task-9" } } } },
    {
      json: {
        id: "task-9",
        status: {
          state: "TASK_STATE_AUTH_REQUIRED",
          message: {
            parts: [{ text: "Payment of $2.00 is due. Pay here: https://pay.example/abc" }],
          },
        },
      },
    },
    { json: completedTask("completed") },
  ]);
  const client = new TribunlClient({ apiKey: "k", fetch, pollIntervalMs: 1 });
  const result = await client.evaluate(JOB);
  assert.ok(isPaymentRequired(result));
  const payment = result as PaymentRequired;
  assert.equal(payment.taskId, "task-9");
  assert.equal(payment.checkoutUrl, "https://pay.example/abc");
  assert.equal(payment.price, "$2.00");
  assert.equal(payment.priceUsd, 2);
  const verdict = await payment.waitForVerdict();
  assert.equal(verdict.kind, "verdict");
});

test("poll maps failed, canceled, and input-required states", async () => {
  const cases: [string, new (...args: never[]) => Error][] = [
    ["failed", JudgingFailedError],
    ["TASK_STATE_CANCELED", TaskCanceledError],
    ["input-required", InputRequiredError],
  ];
  for (const [state, errorClass] of cases) {
    const { fetch } = mockFetch([
      {
        json: {
          id: "t",
          status: { state, message: { parts: [{ text: "bridge detail" }] } },
        },
      },
    ]);
    const client = new TribunlClient({ apiKey: "k", fetch, pollIntervalMs: 1 });
    await assert.rejects(client.poll("t"), errorClass);
  }
});

test("poll timeout names the resume handle", async () => {
  const { fetch } = mockFetch(() => ({
    json: { id: "t", status: { state: "working" } },
  }));
  const client = new TribunlClient({ apiKey: "k", fetch, pollIntervalMs: 1 });
  await assert.rejects(
    client.poll("t", { pollTimeoutMs: 5 }),
    (error: unknown) =>
      error instanceof PollTimeoutError && /resume\("t"\)/.test((error as Error).message),
  );
});

test("free reads build the right paths and send no key when keyless", async () => {
  const { fetch, calls } = mockFetch(() => ({ json: { ok: true } }));
  const client = new TribunlClient({ fetch });
  await client.health();
  await client.precedent({
    q: "cited claims",
    rubric: "core",
    check: "claims-cited",
    outcome: "reject",
    agent: "estate:vault:007",
    from: "2026-12-01",
    to: "2026-12-17",
    limit: 10,
    offset: 20,
  });
  await client.reputation("estate:vault:007", { history: "full" });
  await client.listRubrics({ q: "swap", author: "alice", category: "defi" });
  await client.getRubric("alice/swap-checks@1.2.0");
  await client.getRubric("alice", "swap-checks", { version: "1.0.0" });
  assert.deepEqual(
    calls.map((c) => c.url),
    [
      "https://a2a.thetribunl.com/health",
      "https://a2a.thetribunl.com/precedent?q=cited%20claims&rubric=core&check=claims-cited&outcome=reject&agent=estate%3Avault%3A007&from=2026-12-01&to=2026-12-17&limit=10&offset=20",
      "https://a2a.thetribunl.com/reputation/estate%3Avault%3A007?history=full",
      "https://a2a.thetribunl.com/rubrics?q=swap&author=alice&category=defi",
      "https://a2a.thetribunl.com/rubrics/alice/swap-checks?version=1.2.0",
      "https://a2a.thetribunl.com/rubrics/alice/swap-checks?version=1.0.0",
    ],
  );
  for (const call of calls) assert.equal(call.headers["X-API-Key"], undefined);
  await assert.rejects(client.precedent({ limit: 101 }), InputRequiredError);
  await assert.rejects(client.precedent({ outcome: "maybe" as "complete" }), InputRequiredError);
});

test("micro checks: paths, payment header, idempotency opt-in, 402 challenge", async () => {
  const { fetch, calls } = mockFetch(() => ({ json: { passed: true } }));
  const client = new TribunlClient({ apiKey: "k", fetch });
  await client.guardCheck({ action: "send" });
  await client.spendCheck({ amount: 5 }, { idempotencyKey: "order-1" });
  await client.assertionCheck({ type: "x" }, { paymentHeader: "signed-header" });
  await client.fastVerdictCheck({ brief: "b" }, { idempotencyKey: true });
  await client.checkPack({ pack: "sql-data-mutation", sql: "SELECT 1" });
  await client.checkBalance();
  await client.assertionTypes();
  await client.fastVerdictTypes();
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url.replace("https://a2a.thetribunl.com", "")}`),
    [
      "POST /guard/check",
      "POST /spend/check",
      "POST /assertions/check",
      "POST /fast-verdict/check",
      "POST /checks/pack",
      "GET /checks/balance",
      "GET /assertions/types",
      "GET /fast-verdict/types",
    ],
  );
  assert.deepEqual(calls[0]?.body, { action: "send" });
  assert.deepEqual(calls[1]?.body, { amount: 5, idempotency_key: "order-1" });
  assert.equal(calls[2]?.headers["PAYMENT-SIGNATURE"], "signed-header");
  const generated = (calls[3]?.body as { idempotency_key?: string }).idempotency_key;
  assert.ok(typeof generated === "string" && generated.length >= 32);

  const unpaid = mockFetch([
    { status: 402, json: { message: "payment required", accepts: [{ amount: "10000" }] } },
  ]);
  const keyless = new TribunlClient({ fetch: unpaid.fetch });
  await assert.rejects(
    keyless.assertionCheck({ type: "x" }),
    (error: unknown) =>
      error instanceof MicroPaymentRequiredError &&
      (error as MicroPaymentRequiredError).challenge !== undefined &&
      JSON.stringify((error as MicroPaymentRequiredError).challenge).includes("accepts"),
  );
  // Guard needs a key even before the network.
  await assert.rejects(keyless.guardCheck({}), AuthenticationError);
  await assert.rejects(
    client.checkPack({ pack: "nope" }),
    InputRequiredError,
  );
});

test("per-request timeout aborts and raises RequestTimeoutError", async () => {
  const hanging: FetchLike = (_url, init) =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal as { addEventListener: (e: string, fn: () => void) => void };
      signal.addEventListener("abort", () => reject(new Error("aborted")));
    });
  const client = new TribunlClient({ fetch: hanging, timeoutMs: 10 });
  await assert.rejects(client.health(), RequestTimeoutError);
});
