import assert from "node:assert/strict";
import test from "node:test";

import {
  TribunlClient,
  createAcpPayOnCompleteJob,
  submitAcpDeliverable,
  evaluateAcpJob,
  InMemoryAcpActionStore,
} from "../src/index.js";
import type { AcpAgreement, AcpJobSnapshot, FetchLike } from "../src/index.js";

const JUDGED_AT = "2026-01-01T00:00:00.000Z";
const JUDGED_MS = Date.parse(JUDGED_AT);
const PROVIDER = "0x1111111111111111111111111111111111111111";
const EVALUATOR = "0x2222222222222222222222222222222222222222";
const ASSET = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const BRIEF = "Write the memo.";
const DELIVERABLE = "The memo, complete with sources.";

function mockBridge(verdict = "complete", signed = true) {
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
                ...(signed ? { leaf: "0x" + "ab".repeat(32) } : {}),
                rubricVersion: "core@1.0.0",
                receiptUrl: "https://thetribunl.com/verdicts/task-1",
                ...(signed
                  ? { tvfSigner: "0x2e00640fb3a1bef2a12dbe6c77a995178c782f43" }
                  : {}),
                evidenceBundle: {
                  jobId: 9000000012,
                  verdict,
                  evidenceHash: "0x" + "11".repeat(32),
                  evaluator: "0xEE06d152480b1D5A99047E803018F0B4B8ccd1d1",
                  judgedAt: JUDGED_AT,
                  checks: [
                    {
                      id: "claims-cited",
                      result: verdict === "complete" ? "pass" : "fail",
                      detail: "ok",
                    },
                  ],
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

async function makeAgreement(finality: "appeal-window" | "immediate" = "immediate") {
  const created: unknown[] = [];
  const result = await createAcpPayOnCompleteJob({
    createJob: async (params) => {
      created.push(params);
      return "83256";
    },
    providerAddress: PROVIDER,
    evaluatorAddress: EVALUATOR,
    checklist: "core-research",
    brief: BRIEF,
    amountAtomic: "100000000",
    asset: ASSET,
    network: "base",
    jobValueUsd: 100,
    expiredAt: JUDGED_MS + 86400000,
    finality,
  });
  return { ...result, created };
}

function snapshot(agreement: AcpAgreement, overrides: Partial<AcpJobSnapshot> = {}): AcpJobSnapshot {
  return {
    jobId: "83256",
    provider: agreement.provider,
    evaluator: agreement.evaluator,
    amountAtomic: agreement.amountAtomic,
    asset: agreement.asset,
    network: agreement.network,
    status: "submitted",
    ...overrides,
  };
}

function mockSession() {
  const calls: Array<[string, string]> = [];
  return {
    calls,
    complete: async (reason: string) => void calls.push(["complete", reason]),
    reject: async (reason: string) => void calls.push(["reject", reason]),
    submit: async (d: string) => void calls.push(["submit", d]),
  };
}

function judge(verdict = "complete", signed = true) {
  return new TribunlClient({ apiKey: "test-key", fetch: mockBridge(verdict, signed) });
}

test("A1 buyer locks checklist and names evaluator at creation", async () => {
  const { agreement, requirement, created } = await makeAgreement();
  assert.equal(agreement.checklist, "core-research");
  assert.match(agreement.checklistHash, /^0x[0-9a-f]{64}$/);
  assert.equal(requirement.payOnComplete.evaluator, EVALUATOR);
  assert.equal((created[0] as { evaluatorAddress: string }).evaluatorAddress, EVALUATOR);
});

test("A2 evaluator must be independent of provider", async () => {
  await assert.rejects(
    createAcpPayOnCompleteJob({
      createJob: async () => "1",
      providerAddress: PROVIDER,
      evaluatorAddress: PROVIDER,
      brief: BRIEF,
      amountAtomic: "1",
      asset: ASSET,
      network: "base",
      jobValueUsd: 100,
      expiredAt: 1,
    }),
    (e: unknown) => e instanceof Error && /independent/.test(e.message),
  );
});

test("A3 provider submit binds deliverable hash", async () => {
  const { agreement } = await makeAgreement();
  const session = mockSession();
  const { deliverableHash } = await submitAcpDeliverable({
    session,
    agreement,
    deliverable: DELIVERABLE,
  });
  assert.match(deliverableHash, /^0x[0-9a-f]{64}$/);
  assert.equal(session.calls[0]![0], "submit");
  assert.ok(session.calls[0]![1].includes(deliverableHash));
});

test("A4 final complete completes ACP job exactly once with evidence reason", async () => {
  const { agreement } = await makeAgreement("immediate");
  const session = mockSession();
  const result = await evaluateAcpJob({
    judge: judge("complete"),
    session,
    job: snapshot(agreement),
    agreement,
    brief: BRIEF,
    deliverable: DELIVERABLE,
    jobValueUsd: 100,
    now: () => JUDGED_MS,
  });
  assert.equal(result.state, "completed");
  assert.equal(session.calls.length, 1);
  assert.equal(session.calls[0]![0], "complete");
  assert.ok(session.calls[0]![1].includes("leaf 0x"));
  assert.equal(result.receipt?.rail, "acp");
  assert.equal(result.receipt?.railJobId, "83256");
});

test("A5 final reject rejects ACP job, refund path is ACP's", async () => {
  const { agreement } = await makeAgreement("immediate");
  const session = mockSession();
  const result = await evaluateAcpJob({
    judge: judge("reject"),
    session,
    job: snapshot(agreement),
    agreement,
    brief: BRIEF,
    deliverable: DELIVERABLE,
    jobValueUsd: 100,
    now: () => JUDGED_MS,
  });
  assert.equal(result.state, "rejected");
  assert.deepEqual(session.calls.map((c) => c[0]), ["reject"]);
  assert.ok(session.calls[0]![1].includes("failed: claims-cited"));
});

test("A6 appeal window holds both terminal actions until finalize", async () => {
  const { agreement } = await makeAgreement("appeal-window");
  const session = mockSession();
  const result = await evaluateAcpJob({
    judge: judge("complete"),
    session,
    job: snapshot(agreement),
    agreement,
    brief: BRIEF,
    deliverable: DELIVERABLE,
    jobValueUsd: 100,
    now: () => JUDGED_MS + 1000,
  });
  assert.equal(result.state, "pending-finality");
  assert.equal(session.calls.length, 0);
  const finalized = await result.finalize({ appealWaived: true });
  assert.equal(finalized.state, "completed");
  assert.equal(session.calls.length, 1);
  const again = await finalized.finalize({ appealWaived: true });
  assert.equal(again.state, "completed");
  assert.equal(session.calls.length, 1);
});

test("A7 reject inside appeal window waits, waiver finalizes reject", async () => {
  const { agreement } = await makeAgreement("appeal-window");
  const session = mockSession();
  const result = await evaluateAcpJob({
    judge: judge("reject"),
    session,
    job: snapshot(agreement),
    agreement,
    brief: BRIEF,
    deliverable: DELIVERABLE,
    jobValueUsd: 100,
    now: () => JUDGED_MS + 1000,
  });
  assert.equal(result.state, "pending-finality");
  assert.equal(session.calls.length, 0);
  const finalized = await result.finalize({ appealWaived: true });
  assert.equal(finalized.state, "rejected");
  assert.deepEqual(session.calls.map((c) => c[0]), ["reject"]);
});

test("A8 binding mismatch holds with named reason, no action, no judging", async () => {
  const { agreement } = await makeAgreement();
  const session = mockSession();
  let judged = false;
  const result = await evaluateAcpJob({
    judge: {
      payOnComplete: async () => {
        judged = true;
        throw new Error("must not judge");
      },
    },
    session,
    job: snapshot(agreement, { amountAtomic: "999" }),
    agreement,
    brief: BRIEF,
    deliverable: DELIVERABLE,
    jobValueUsd: 100,
  });
  assert.equal(result.state, "held");
  assert.match(result.reason ?? "", /binding-mismatch: amount/);
  assert.equal(judged, false);
  assert.equal(session.calls.length, 0);
});

test("A9 unsigned complete holds, no terminal action", async () => {
  const { agreement } = await makeAgreement("immediate");
  const session = mockSession();
  const result = await evaluateAcpJob({
    judge: judge("complete", false),
    session,
    job: snapshot(agreement),
    agreement,
    brief: BRIEF,
    deliverable: DELIVERABLE,
    jobValueUsd: 100,
    now: () => JUDGED_MS,
  });
  assert.equal(result.state, "held");
  assert.equal(session.calls.length, 0);
});

test("A10 duplicate evaluate returns prior, terminal action once", async () => {
  const { agreement } = await makeAgreement("immediate");
  const session = mockSession();
  const store = new InMemoryAcpActionStore();
  const input = {
    judge: judge("complete"),
    session,
    job: snapshot(agreement),
    agreement,
    brief: BRIEF,
    deliverable: DELIVERABLE,
    jobValueUsd: 100,
    store,
    now: () => JUDGED_MS,
  };
  const first = await evaluateAcpJob(input);
  const second = await evaluateAcpJob(input);
  assert.equal(first.state, "completed");
  assert.equal(second.state, "completed");
  assert.equal(session.calls.length, 1);
});

test("A11 replay with different deliverable after terminal holds", async () => {
  const { agreement } = await makeAgreement("immediate");
  const session = mockSession();
  const store = new InMemoryAcpActionStore();
  const base = {
    judge: judge("complete"),
    session,
    job: snapshot(agreement),
    agreement,
    brief: BRIEF,
    jobValueUsd: 100,
    store,
    now: () => JUDGED_MS,
  };
  await evaluateAcpJob({ ...base, deliverable: DELIVERABLE });
  const replay = await evaluateAcpJob({ ...base, deliverable: "Different work." });
  assert.equal(replay.state, "held");
  assert.match(replay.reason ?? "", /replay/);
  assert.equal(session.calls.length, 1);
});

test("A12 session action failure is action-failed, retry can settle", async () => {
  const { agreement } = await makeAgreement("immediate");
  let attempts = 0;
  const session = {
    complete: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("rpc down");
    },
    reject: async () => {},
  };
  const input = {
    judge: judge("complete"),
    session,
    job: snapshot(agreement),
    agreement,
    brief: BRIEF,
    deliverable: DELIVERABLE,
    jobValueUsd: 100,
    now: () => JUDGED_MS,
  };
  const first = await evaluateAcpJob(input);
  assert.equal(first.state, "action-failed");
  const retry = await evaluateAcpJob(input);
  assert.equal(retry.state, "completed");
  assert.equal(attempts, 2);
});
