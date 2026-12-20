/**
 * Pay on Complete on Virtuals ACP: Tribunl as third-party evaluator
 * on other people's escrow jobs.
 *
 * Roles. The buyer creates an ACP job naming Tribunl's wallet as
 * evaluatorAddress and locks the checklist hash into the job
 * requirement before funding. The provider submits the deliverable.
 * The evaluator judges through Tribunl and calls the ACP session's
 * complete() only on a final signed complete verdict, reject() only
 * on a final signed reject verdict. ACP escrow then releases to the
 * provider or refunds the buyer under ACP's own rules.
 *
 * Money rules. The adapter never holds funds and never signs. Every
 * ACP action runs through caller-supplied callbacks (your AcpAgent /
 * JobSession from @virtuals-protocol/acp-node-v2, or any client with
 * the same shape), signed by your own wallet. No take rate: the
 * verdict fee is the existing flat price, never a cut of escrow.
 * Any ACP protocol or evaluator fee split is ACP's, set by ACP, and
 * is not part of this adapter.
 *
 * Finality. Both ACP terminal actions are final on-chain, so both
 * wait for the 48 hour appeal window by default: a complete verdict
 * inside the window does not complete the job, and a reject verdict
 * inside the window does not reject it, until finalize() after the
 * deadline or with a real appeal waiver. Finality "immediate" is
 * explicit opt-in at agreement time; a later appeal can change the
 * record, not money already moved.
 *
 * Fail closed. Binding mismatch (job, provider, evaluator, amount,
 * asset, network, checklist hash), judge error, timeout, unsigned
 * verdict, unknown verdict, and payment required for the verdict
 * fee all hold: no complete, no reject, reason named. No verdict,
 * no terminal action.
 */
import { keccak256Hex } from "./keccak.js";
import type {
  PayOnCompleteFinality,
  PayOnCompleteInput,
  PayOnCompleteResult,
  ReleaseSignal,
} from "./pay-on-complete.js";
import type { Source } from "./types.js";

/** Structural judge: TribunlClient satisfies this. */
export interface AcpJudge {
  payOnComplete(input: PayOnCompleteInput): Promise<PayOnCompleteResult>;
}

/**
 * Caller-supplied ACP session actions, signed by the caller's own
 * wallet. JobSession from @virtuals-protocol/acp-node-v2 satisfies
 * the evaluator half; createJob is the buyer's AcpAgent call.
 */
export interface AcpSessionLike {
  complete(reason: string): Promise<unknown>;
  reject(reason: string): Promise<unknown>;
  submit?(deliverable: string): Promise<unknown>;
  sendMessage?(content: string): Promise<unknown>;
}

export interface AcpCreateJobParams {
  providerAddress: string;
  evaluatorAddress: string;
  expiredAt: number;
  description: string;
}

/** The locked agreement, carried inside the ACP job requirement. */
export interface AcpAgreement {
  version: "0.1";
  rail: "acp";
  checklist: string;
  checklistHash: string;
  briefHash: string;
  /** Escrow amount in atomic units of the asset, as a string. */
  amountAtomic: string;
  asset: string;
  network: string;
  provider: string;
  evaluator: string;
  finality: PayOnCompleteFinality;
  idempotencyKey: string;
}

export interface AcpRequirement {
  payOnComplete: AcpAgreement;
  brief: string;
  sources?: Source[];
}

export interface CreateAcpJobInput {
  /** Your ACP create call. Signed by your wallet, never by the SDK. */
  createJob: (params: AcpCreateJobParams) => Promise<string>;
  /** Optional requirement-message sender for the created job. */
  sendRequirement?: (jobId: string, requirement: AcpRequirement) => Promise<unknown>;
  providerAddress: string;
  /** Tribunl's evaluator wallet. Named at creation, never swapped. */
  evaluatorAddress: string;
  checklist?: string;
  /** Pinned checklist content hash. Defaults to keccak of the id. */
  checklistHash?: string;
  brief: string;
  sources?: Source[];
  amountAtomic: string;
  asset: string;
  network: string;
  /** Job value in USD, for the verdict floor. */
  jobValueUsd: number;
  expiredAt: number;
  finality?: PayOnCompleteFinality;
  idempotencyKey?: string;
}

export interface CreateAcpJobResult {
  jobId: string;
  agreement: AcpAgreement;
  requirement: AcpRequirement;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function requireAddress(name: string, value: string): string {
  if (!ADDRESS_RE.test(value ?? "")) {
    throw new Error(`${name} must be a 0x address, got ${JSON.stringify(value)}`);
  }
  return value.toLowerCase();
}

/**
 * Buyer helper: lock the checklist into the requirement, then create
 * the ACP job naming the evaluator. Funding stays the buyer's own
 * ACP call after the provider sets budget; the adapter never funds.
 */
export async function createAcpPayOnCompleteJob(
  input: CreateAcpJobInput,
): Promise<CreateAcpJobResult> {
  const checklist = (input.checklist ?? "core-research").trim();
  if (!checklist) throw new Error("checklist is required");
  if (!input.brief?.trim()) throw new Error("brief is required");
  if (!/^[0-9]+$/.test(input.amountAtomic ?? "") || input.amountAtomic === "0") {
    throw new Error("amountAtomic must be a positive integer string");
  }
  if (!(input.jobValueUsd > 0)) throw new Error("jobValueUsd must be positive");
  const provider = requireAddress("providerAddress", input.providerAddress);
  const evaluator = requireAddress("evaluatorAddress", input.evaluatorAddress);
  if (provider === evaluator) {
    throw new Error("evaluator must be independent of the provider");
  }
  const finality = input.finality ?? "appeal-window";
  if (finality !== "appeal-window" && finality !== "immediate") {
    throw new Error(`finality must be "appeal-window" or "immediate"`);
  }
  const agreement: AcpAgreement = {
    version: "0.1",
    rail: "acp",
    checklist,
    checklistHash: input.checklistHash ?? keccak256Hex(checklist),
    briefHash: keccak256Hex(input.brief),
    amountAtomic: input.amountAtomic,
    asset: input.asset,
    network: input.network,
    provider,
    evaluator,
    finality,
    idempotencyKey:
      input.idempotencyKey?.trim() ||
      keccak256Hex(
        [provider, evaluator, checklist, input.brief, input.amountAtomic].join("\n"),
      ),
  };
  const requirement: AcpRequirement = {
    payOnComplete: agreement,
    brief: input.brief,
    ...(input.sources !== undefined ? { sources: input.sources } : {}),
  };
  const jobId = await input.createJob({
    providerAddress: provider,
    evaluatorAddress: evaluator,
    expiredAt: input.expiredAt,
    description:
      `Pay on Complete: independent Tribunl verdict against checklist ` +
      `${checklist} (${agreement.checklistHash}) decides release. ` +
      `Complete releases escrow, reject refunds under ACP rules.`,
  });
  if (input.sendRequirement) {
    await input.sendRequirement(jobId, requirement);
  }
  return { jobId, agreement, requirement };
}

/** Provider helper: submit the deliverable bound to the agreement. */
export async function submitAcpDeliverable(input: {
  session: Required<Pick<AcpSessionLike, "submit">>;
  agreement: AcpAgreement;
  deliverable: string;
}): Promise<{ deliverableHash: string }> {
  if (!input.deliverable?.trim()) throw new Error("deliverable is required");
  const deliverableHash = keccak256Hex(input.deliverable);
  await input.session.submit(
    JSON.stringify({
      payOnComplete: {
        version: "0.1",
        checklistHash: input.agreement.checklistHash,
        deliverableHash,
        idempotencyKey: input.agreement.idempotencyKey,
      },
      deliverable: input.deliverable,
    }),
  );
  return { deliverableHash };
}

/** On-chain job facts the evaluator checks before judging. */
export interface AcpJobSnapshot {
  jobId: string;
  provider: string;
  evaluator: string;
  amountAtomic: string;
  asset: string;
  network: string;
  status: string;
}

export type AcpEvaluatorState =
  | "completed"
  | "rejected"
  | "pending-finality"
  | "held"
  | "action-failed";

export interface AcpEvaluatorResult {
  kind: "pay-on-complete-acp";
  state: AcpEvaluatorState;
  /** Named hold or failure reason. Null on completed/rejected. */
  reason: string | null;
  jobId: string;
  deliverableHash: string;
  /** Release Signal receipt, rail "acp". Null only on binding hold. */
  receipt: ReleaseSignal | null;
  judgeResult: PayOnCompleteResult | null;
  /** Run the pending terminal action when final. Never re-judges. */
  finalize(options?: { appealWaived?: boolean }): Promise<AcpEvaluatorResult>;
}

/** Dedupe store: one terminal action per job and deliverable. */
export interface AcpActionStore {
  get(key: string): Promise<AcpEvaluatorResult | undefined>;
  set(key: string, result: AcpEvaluatorResult): Promise<void>;
}

export class InMemoryAcpActionStore implements AcpActionStore {
  private readonly map = new Map<string, AcpEvaluatorResult>();
  async get(key: string) {
    return this.map.get(key);
  }
  async set(key: string, result: AcpEvaluatorResult) {
    this.map.set(key, result);
  }
}

function verdictReason(result: PayOnCompleteResult): string {
  const r = result.receipt;
  const parts = [
    `Tribunl verdict: ${r.verdict ?? "none"}`,
    `checklist ${r.checklistId} ${r.checklistHash ?? ""}`.trim(),
    r.leaf ? `leaf ${r.leaf}` : null,
    r.receiptUrl ? `receipt ${r.receiptUrl}` : null,
    r.failedChecks.length
      ? `failed: ${r.failedChecks.map((c) => c.id).join(", ")}`
      : null,
  ].filter(Boolean);
  return parts.join(". ");
}

export interface EvaluateAcpJobInput {
  judge: AcpJudge;
  session: AcpSessionLike;
  job: AcpJobSnapshot;
  agreement: AcpAgreement;
  brief: string;
  deliverable: string;
  sources?: Source[];
  jobValueUsd: number;
  appealWaived?: boolean;
  store?: AcpActionStore;
  now?: () => number;
}

/**
 * Evaluator helper: verify binding, judge, then complete or reject
 * the ACP job only when the signed verdict is final. Every failure
 * holds with a named reason and no terminal action.
 */
export async function evaluateAcpJob(
  input: EvaluateAcpJobInput,
): Promise<AcpEvaluatorResult> {
  const { job, agreement } = input;
  const deliverableHash = keccak256Hex(input.deliverable ?? "");
  const storeKey = `${job.jobId}:${deliverableHash}`;
  const held = (reason: string): AcpEvaluatorResult => ({
    kind: "pay-on-complete-acp",
    state: "held",
    reason,
    jobId: job.jobId,
    deliverableHash,
    receipt: null,
    judgeResult: null,
    finalize: async () => held(reason),
  });

  if (input.store) {
    const prior = await input.store.get(storeKey);
    if (prior) return prior;
    const terminal = await input.store.get(`${job.jobId}:terminal`);
    if (terminal) return held("replay: job already finalized for another deliverable");
  }

  // Binding: the verdict releases only the job it judged.
  const mismatches: string[] = [];
  if (job.provider.toLowerCase() !== agreement.provider) mismatches.push("provider");
  if (job.evaluator.toLowerCase() !== agreement.evaluator) mismatches.push("evaluator");
  if (job.amountAtomic !== agreement.amountAtomic) mismatches.push("amount");
  if (job.asset.toLowerCase() !== agreement.asset.toLowerCase()) mismatches.push("asset");
  if (job.network !== agreement.network) mismatches.push("network");
  if (keccak256Hex(input.brief ?? "") !== agreement.briefHash) mismatches.push("brief");
  if (!["funded", "submitted"].includes(job.status)) {
    mismatches.push(`status:${job.status}`);
  }
  if (!input.deliverable?.trim()) mismatches.push("deliverable-empty");
  if (mismatches.length) {
    return held(`binding-mismatch: ${mismatches.join(", ")}`);
  }

  // Judge first with a no-op release: the ACP terminal action runs
  // in settle() below, once, with the receipt in hand for the reason.
  // payOnComplete still enforces signed-complete and finality gates.
  const judgeResult = await input.judge.payOnComplete({
    checklist: agreement.checklist,
    brief: input.brief,
    deliverable: input.deliverable,
    ...(input.sources !== undefined ? { sources: input.sources } : {}),
    jobValueUsd: input.jobValueUsd,
    finality: agreement.finality,
    ...(input.appealWaived !== undefined ? { appealWaived: input.appealWaived } : {}),
    agreementId: agreement.idempotencyKey,
    idempotencyKey: `${agreement.idempotencyKey}:${job.jobId}`,
    rail: "acp",
    railJobId: job.jobId,
    seller: agreement.provider,
    ...(input.now ? { now: input.now } : {}),
    release: async () => {},
  });

  const now = input.now ? input.now() : Date.now();
  const deadline = judgeResult.receipt.appealDeadline
    ? Date.parse(judgeResult.receipt.appealDeadline)
    : null;
  const isFinal =
    agreement.finality === "immediate" ||
    input.appealWaived === true ||
    deadline === null ||
    now >= deadline;

  const finish = async (
    state: AcpEvaluatorState,
    reason: string | null,
  ): Promise<AcpEvaluatorResult> => {
    const result: AcpEvaluatorResult = {
      kind: "pay-on-complete-acp",
      state,
      reason,
      jobId: job.jobId,
      deliverableHash,
      receipt: judgeResult.receipt,
      judgeResult,
      finalize: async (options) => {
        if (state !== "pending-finality") return result;
        return settle(options?.appealWaived === true);
      },
    };
    if (input.store && (state === "completed" || state === "rejected")) {
      await input.store.set(storeKey, result);
      await input.store.set(`${job.jobId}:terminal`, result);
    }
    return result;
  };

  let actionDone = false;
  const settle = async (waived: boolean): Promise<AcpEvaluatorResult> => {
    const verdict = judgeResult.receipt.verdict;
    if (verdict === "complete") {
      let ready = judgeResult.state === "released";
      if (judgeResult.state === "pending-finality") {
        const finalized = await judgeResult.finalize(
          waived ? { appealWaived: true } : undefined,
        );
        ready = finalized.state === "released";
        if (!ready) return finish("pending-finality", "appeal-window-open");
      }
      if (!ready) return finish("held", judgeResult.receipt.reason ?? "held");
      if (actionDone) return finish("completed", null);
      try {
        await input.session.complete(verdictReason(judgeResult));
        actionDone = true;
      } catch (e) {
        return finish("action-failed", e instanceof Error ? e.message : String(e));
      }
      return finish("completed", null);
    }
    if (verdict === "reject") {
      const finalNow = isFinal || waived;
      if (!finalNow) return finish("pending-finality", "appeal-window-open");
      if (actionDone) return finish("rejected", null);
      try {
        await input.session.reject(verdictReason(judgeResult));
        actionDone = true;
      } catch (e) {
        return finish("action-failed", e instanceof Error ? e.message : String(e));
      }
      return finish("rejected", null);
    }
    return finish("held", judgeResult.receipt.reason ?? "no-verdict");
  };

  return settle(input.appealWaived === true);
}
