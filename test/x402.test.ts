import assert from "node:assert/strict";
import test from "node:test";

import {
  TribunlClient,
  payOnCompleteX402,
  verdictTokenClaims,
  mintVerdictToken,
  verifyVerdictToken,
  verdictTokenGate,
  hs256Signer,
  es256Signer,
  InMemoryNonceStore,
  VERDICT_TOKEN_HEADER,
} from "../src/index.js";
import type { FetchLike, ReleaseSignal, X402Fetch } from "../src/index.js";

const KEY = "test-key-secret-value";
const SECRET = "seller-shared-secret";
const JUDGED_AT = "2026-01-01T00:00:00.000Z";
const JUDGED_MS = Date.parse(JUDGED_AT);
const PAYEE = "0x1111111111111111111111111111111111111111";
const ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SELLER_URL = "https://seller.example/work";
const BINDING = {
  amount: "500000000",
  asset: ASSET,
  network: "base",
  payee: PAYEE,
  resource: SELLER_URL,
};

function mockBridge(verdict = "complete") {
  const fetchImpl: FetchLike = async (_url, init) => {
    const reply = (json: unknown) => ({
      status: 200,
      text: async () => JSON.stringify(json),
    });
    if ((init?.method ?? "GET") === "POST") {
      return reply({ result: { task: { id: "task-1" } } });
    }
    return reply({
      id: "task-1",
      status: { state: "TASK_STATE_COMPLETED" },
      artifacts: [
        { name: "tribunl-verdict-text", parts: [{ text: `${verdict}: summary` }] },
        {
          name: "tribunl-verdict-data",
          parts: [
            {
              data: {
                verdict,
                leaf: "0x" + "ab".repeat(32),
                rubricVersion: "core@1.0.0",
                receiptUrl: "https://thetribunl.com/verdicts/task-1",
                tvfSigner: "0x2e00640fb3a1bef2a12dbe6c77a995178c782f43",
                evidenceBundle: {
                  jobId: 9000000011,
                  verdict,
                  evidenceHash: "0x" + "11".repeat(32),
                  evaluator: "0xEE06d152480b1D5A99047E803018F0B4B8ccd1d1",
                  judgedAt: JUDGED_AT,
                  checks: [{ id: "claims-cited", result: "pass", detail: "ok" }],
                },
              },
            },
          ],
        },
      ],
    });
  };
  return fetchImpl;
}

function receipt(overrides: Partial<ReleaseSignal> = {}): ReleaseSignal {
  return {
    agreementId: "agr-1",
    idempotencyKey: "idem-1",
    rail: "x402",
    railJobId: null,
    buyer: null,
    seller: PAYEE,
    verdictId: "task-1",
    taskId: "task-1",
    jobId: 9000000011,
    verdict: "complete",
    state: "released",
    reason: null,
    checklistId: "core-research",
    checklistHash: "0x" + "22".repeat(32),
    deliverableHash: "0x" + "33".repeat(32),
    evidenceRef: null,
    leaf: "0x" + "ab".repeat(32),
    receiptUrl: "https://thetribunl.com/verdicts/task-1",
    signer: "0x2e00640fb3a1bef2a12dbe6c77a995178c782f43",
    judgedAt: JUDGED_AT,
    appealDeadline: new Date(JUDGED_MS + 48 * 3600 * 1000).toISOString(),
    finality: "immediate",
    releaseState: "released",
    jobValueUsd: 500,
    failedChecks: [],
    ...overrides,
  };
}

async function hsToken(
  overrides: Partial<ReleaseSignal> = {},
  claimsInput: Record<string, unknown> = {},
): Promise<string> {
  const claims = verdictTokenClaims(receipt(overrides), {
    ...BINDING,
    now: () => JUDGED_MS,
    ...claimsInput,
  });
  return mintVerdictToken(claims, {
    kid: "house-1",
    alg: "HS256",
    sign: hs256Signer(SECRET),
  });
}

const KEYS = { "house-1": { alg: "HS256" as const, secret: SECRET } };

test("verdict token claims refuse reject and unsigned verdicts", () => {
  assert.throws(
    () => verdictTokenClaims(receipt({ verdict: "reject" }), BINDING),
    /complete verdict/,
  );
  assert.throws(
    () => verdictTokenClaims(receipt({ leaf: null }), BINDING),
    /signed verdict/,
  );
  assert.throws(
    () => verdictTokenClaims(receipt(), { ...BINDING, amount: "0" }),
    /amount/,
  );
});

test("HS256 token verifies with full binding", async () => {
  const token = await hsToken();
  const check = await verifyVerdictToken(token, {
    keys: KEYS,
    expected: {
      agreementId: "agr-1",
      deliverableHash: "0x" + "33".repeat(32),
      amount: "500000000",
      asset: ASSET.toLowerCase(),
      network: "base",
      payee: PAYEE,
      resource: SELLER_URL,
    },
    now: () => JUDGED_MS + 60_000,
  });
  assert.equal(check.ok, true);
  assert.equal(check.claims?.verdict, "complete");
});

test("ES256 token verifies with public JWK", async () => {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const claims = verdictTokenClaims(receipt(), {
    ...BINDING,
    now: () => JUDGED_MS,
  });
  const token = await mintVerdictToken(claims, {
    kid: "tribunl-1",
    alg: "ES256",
    sign: es256Signer(pair.privateKey),
  });
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const check = await verifyVerdictToken(token, {
    keys: { "tribunl-1": { alg: "ES256", publicKeyJwk: jwk } },
    now: () => JUDGED_MS + 1000,
  });
  assert.equal(check.ok, true);
});

test("gate fails closed: missing, malformed, unknown key, bad signature", async () => {
  const gate = verdictTokenGate({ keys: KEYS, now: () => JUDGED_MS });
  assert.equal((await gate({})).reason, "missing-token");
  assert.equal(
    (await gate({ [VERDICT_TOKEN_HEADER]: "nope" })).reason,
    "malformed-token",
  );
  const token = await hsToken();
  assert.equal(
    (await verifyVerdictToken(token, { keys: {}, now: () => JUDGED_MS }))
      .reason,
    "unknown-key",
  );
  const tampered = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
  assert.equal(
    (await verifyVerdictToken(tampered, { keys: KEYS, now: () => JUDGED_MS }))
      .reason,
    "bad-signature",
  );
});

test("expired token and binding mismatch deny", async () => {
  const token = await hsToken({}, { ttlSeconds: 60 });
  assert.equal(
    (
      await verifyVerdictToken(token, {
        keys: KEYS,
        now: () => JUDGED_MS + 61_000,
      })
    ).reason,
    "expired-token",
  );
  assert.equal(
    (
      await verifyVerdictToken(token, {
        keys: KEYS,
        expected: { amount: "1" },
        now: () => JUDGED_MS,
      })
    ).reason,
    "binding-mismatch",
  );
  assert.equal(
    (
      await verifyVerdictToken(token, {
        keys: KEYS,
        expected: { payee: "0x2222222222222222222222222222222222222222" },
        now: () => JUDGED_MS,
      })
    ).reason,
    "binding-mismatch",
  );
});

test("pending appeal finality denies unless waived, passed, or opted out", async () => {
  const pending = await hsToken({ finality: "appeal-window" });
  assert.equal(
    (await verifyVerdictToken(pending, { keys: KEYS, now: () => JUDGED_MS }))
      .reason,
    "pending-finality",
  );
  const waived = await hsToken(
    { finality: "appeal-window" },
    { appealWaived: true },
  );
  assert.equal(
    (await verifyVerdictToken(waived, { keys: KEYS, now: () => JUDGED_MS })).ok,
    true,
  );
  const longLived = await hsToken(
    { finality: "appeal-window" },
    { ttlSeconds: 86400 },
  );
  assert.equal(
    (
      await verifyVerdictToken(longLived, {
        keys: KEYS,
        requireFinal: false,
        now: () => JUDGED_MS,
      })
    ).ok,
    true,
  );
});

test("nonce replay denies, same idempotency key is a safe duplicate", async () => {
  const store = new InMemoryNonceStore();
  const token = await hsToken();
  const first = await verifyVerdictToken(token, {
    keys: KEYS,
    nonceStore: store,
    idempotencyKey: "idem-1",
    now: () => JUDGED_MS,
  });
  assert.equal(first.ok, true);
  const retry = await verifyVerdictToken(token, {
    keys: KEYS,
    nonceStore: store,
    idempotencyKey: "idem-1",
    now: () => JUDGED_MS,
  });
  assert.equal(retry.ok, true);
  assert.equal(retry.duplicate, true);
  const replay = await verifyVerdictToken(token, {
    keys: KEYS,
    nonceStore: store,
    idempotencyKey: "other-job",
    now: () => JUDGED_MS,
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, "replay");
});

function mockSeller(challengeOverrides: Record<string, unknown> = {}) {
  const calls: { headers: Record<string, string> }[] = [];
  const fetchImpl = (async (_url: string, init?: { headers?: Record<string, string> }) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ headers });
    if (!headers["PAYMENT-SIGNATURE"]) {
      return new Response(
        JSON.stringify({
          accepts: [
            {
              scheme: "exact",
              network: "base",
              amount: BINDING.amount,
              asset: ASSET,
              payTo: PAYEE,
              resource: SELLER_URL,
              ...challengeOverrides,
            },
          ],
        }),
        { status: 402 },
      );
    }
    return new Response("the work product", {
      status: 200,
      headers: { "PAYMENT-RESPONSE": "settled-ref" },
    });
  }) as X402Fetch;
  return { fetchImpl, calls };
}

function buyerInput(sellerFetch: X402Fetch, extra: Record<string, unknown> = {}) {
  return {
    checklist: "core-research",
    brief: "Check this note against its sources.",
    deliverable: "The delivered note.",
    jobValueUsd: 500,
    finality: "immediate" as const,
    now: () => JUDGED_MS,
    sellerUrl: SELLER_URL,
    ...BINDING,
    signPayment: async () => "buyer-signed-payment",
    verdictToken: async (r: ReleaseSignal) =>
      mintVerdictToken(
        verdictTokenClaims(r, { ...BINDING, now: () => JUDGED_MS }),
        { kid: "house-1", alg: "HS256", sign: hs256Signer(SECRET) },
      ),
    fetchImpl: sellerFetch,
    ...extra,
  };
}

test("buyer helper pays seller only on complete, token attached", async () => {
  const seller = mockSeller();
  const client = new TribunlClient({ apiKey: KEY, fetch: mockBridge() });
  const result = await payOnCompleteX402(client, buyerInput(seller.fetchImpl));
  assert.equal(result.state, "released");
  assert.equal(seller.calls.length, 2);
  const paid = seller.calls[1]?.headers ?? {};
  assert.equal(paid["PAYMENT-SIGNATURE"], "buyer-signed-payment");
  assert.ok((paid[VERDICT_TOKEN_HEADER] ?? "").startsWith("tvt1."));
  assert.ok(paid["Idempotency-Key"]);
  const release = result.releaseResult as { paymentResponse: string };
  assert.equal(release.paymentResponse, "settled-ref");
  assert.equal(JSON.stringify(result.receipt).includes(KEY), false);
});

test("buyer helper sends no payment on reject", async () => {
  const seller = mockSeller();
  const client = new TribunlClient({ apiKey: KEY, fetch: mockBridge("reject") });
  const result = await payOnCompleteX402(client, buyerInput(seller.fetchImpl));
  assert.equal(result.state, "held");
  assert.equal(result.receipt.reason, "reject");
  assert.equal(seller.calls.length, 0);
});

test("buyer helper holds payment during appeal window, finalize pays", async () => {
  const seller = mockSeller();
  const client = new TribunlClient({ apiKey: KEY, fetch: mockBridge() });
  const result = await payOnCompleteX402(
    client,
    buyerInput(seller.fetchImpl, { finality: "appeal-window" }),
  );
  assert.equal(result.state, "pending-finality");
  assert.equal(seller.calls.length, 0);
  const finalized = await result.finalize({ appealWaived: true });
  assert.equal(finalized.state, "released");
  assert.equal(seller.calls.length, 2);
});

test("challenge mismatch fails closed, nothing signed", async () => {
  const seller = mockSeller({ payTo: "0x9999999999999999999999999999999999999999" });
  const client = new TribunlClient({ apiKey: KEY, fetch: mockBridge() });
  let signed = 0;
  const result = await payOnCompleteX402(
    client,
    buyerInput(seller.fetchImpl, {
      signPayment: async () => {
        signed += 1;
        return "buyer-signed-payment";
      },
    }),
  );
  assert.equal(result.state, "release-failed");
  assert.equal(signed, 0);
  assert.equal(seller.calls.length, 1);
});

test("duplicate buyer call pays once", async () => {
  const seller = mockSeller();
  const client = new TribunlClient({ apiKey: KEY, fetch: mockBridge() });
  const input = buyerInput(seller.fetchImpl, { idempotencyKey: "job-42" });
  const [a, b] = await Promise.all([
    payOnCompleteX402(client, input),
    payOnCompleteX402(client, input),
  ]);
  assert.equal(a.state, "released");
  assert.equal(b.state, "released");
  assert.equal(seller.calls.length, 2);
});
