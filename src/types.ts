/** Job types the bridge judges. Core types are research, code, and data. */
export type JobType = "research" | "code" | "data" | "retail" | "b2b";

/** One source the deliverable is judged against. Needs text and/or url. */
export interface Source {
  id: string;
  text?: string;
  url?: string;
}

/** Input for submit() and evaluate(). */
export interface EvaluateInput {
  /** What the work was supposed to be. At most 8000 chars. */
  brief: string;
  /** The delivered work. At most 40000 chars. */
  deliverable: string;
  /** Defaults to "research". */
  jobType?: JobType;
  /** At most 20 sources. */
  sources?: Source[];
  /**
   * The value of the job in USD (the order total for retail, the
   * order value for B2B). Required on every submission. At least
   * $25 for research, code, data, and retail. B2B has no floor
   * beyond nonnegative.
   */
  jobValueUsd: number;
  /**
   * Optional author checklist id, "author/slug@version". A rubric is
   * a checklist: the rules work gets judged against. Buyer price by
   * checklist tier: free tier $2, standard $2.50, premium $3, B2B $30.
   */
  rubric?: string;
}

/** One per-check result inside an evidence bundle. */
export interface CheckResult {
  id: string;
  result: string;
  detail?: string;
  reason?: string;
  [key: string]: unknown;
}

/** The evidence bundle carried by a completed verdict. */
export interface EvidenceBundle {
  jobId: number;
  verdict?: string;
  evidenceHash?: string;
  evaluator?: string;
  judgedAt?: string;
  checks?: CheckResult[];
  [key: string]: unknown;
}

/** A completed Tribunl verdict. A reject is a result, not an error. */
export interface Verdict {
  kind: "verdict";
  /** "complete" or "reject". */
  verdict: string;
  /** The text artifact: one-line verdict and reason. */
  summary: string;
  /** The full verdict data artifact, as the bridge returned it. */
  data: Record<string, unknown>;
  /** Leaf v1 hash from the data artifact, 0x hex. */
  leaf: string | null;
  /** Job id from evidenceBundle.jobId. */
  jobId: number | null;
  /** The A2A task id. Save it to resume or cite the verdict. */
  taskId: string;
  /** The checklist version the bundle was judged under. */
  rubricVersion: string | null;
  /** Public receipt URL. */
  receiptUrl: string | null;
  evidenceBundle: EvidenceBundle;
}

/** Normalized task states. Proto forms (TASK_STATE_*) are mapped to these. */
export type TaskState =
  | "submitted"
  | "working"
  | "completed"
  | "failed"
  | "canceled"
  | "input-required"
  | "auth-required";

/** Options for poll(), resume(), evaluate(), and waitForVerdict(). */
export interface PollOptions {
  /** Milliseconds between task polls. Default 5000. */
  pollIntervalMs?: number;
  /**
   * Milliseconds to poll before PollTimeoutError. Default 1200000
   * (20 minutes). Judging takes about 90 seconds; the bridge
   * retries up to 3 times with 60 second waits.
   */
  pollTimeoutMs?: number;
}

/** Options for micro check calls. */
export interface MicroOptions {
  /**
   * A caller-signed x402 payment header, sent as PAYMENT-SIGNATURE.
   * The SDK never signs payments and never sees a wallet key. Sign
   * the exact challenge from a MicroPaymentRequiredError with your
   * own wallet tooling, then retry with this option.
   */
  paymentHeader?: string;
  /**
   * Idempotency for micro checks. Pass a string to send it as
   * idempotency_key in the request body, or true to have the SDK
   * generate a UUID. Replaying the same key returns the stored
   * result instead of charging again. If the body already carries
   * idempotency_key, the body value wins. Omit for no key.
   */
  idempotencyKey?: string | true;
}

/** Filters for precedent(). All optional, all combine. */
export interface PrecedentParams {
  /** Keyword search over verdict reason text and check details. */
  q?: string;
  /** Checklist id, for example "core". */
  rubric?: string;
  /** One named check, for example "claims-cited". */
  check?: string;
  outcome?: "complete" | "reject";
  /** Canonical agent id ("estate:vault:007") or alias ("vault-007"). */
  agent?: string;
  /** Epoch date lower bound, "YYYY-MM-DD". Sent as the from parameter. */
  from?: string;
  /** Epoch date upper bound, "YYYY-MM-DD". Sent as the to parameter. */
  to?: string;
  /** Page size, 1 to 100. */
  limit?: number;
  /** Results to skip, for paging. */
  offset?: number;
}

/** Filters for listRubrics(). All optional, all combine. */
export interface ListRubricsParams {
  q?: string;
  author?: string;
  category?: string;
}

/** Deterministic check packs for checkPack(). $0.02 per call. */
export type CheckPackName = "api-webhook-payload" | "sql-data-mutation";

/** Minimal structural fetch response the SDK needs. */
export interface FetchResponseLike {
  status: number;
  ok?: boolean;
  text(): Promise<string>;
}

/** Minimal structural fetch the SDK needs. Inject one in tests. */
export type FetchLike = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: unknown;
  },
) => Promise<FetchResponseLike>;

/** Client constructor options. */
export interface TribunlClientOptions {
  /**
   * API key, sent as the X-API-Key header. Falls back to the
   * TRIBUNL_API_KEY environment variable in Node. Required for
   * submit, poll, guard, spending, and check balance. Free reads
   * and keyless x402 micro checks work without one. The key value
   * is never logged or printed.
   */
  apiKey?: string;
  /** Bridge base URL. Default https://a2a.thetribunl.com. */
  baseUrl?: string;
  /** Injectable fetch. Defaults to the global fetch. */
  fetch?: FetchLike;
  /** Per-request timeout in milliseconds. Default 30000. */
  timeoutMs?: number;
  /** Default poll interval in milliseconds. Default 5000. */
  pollIntervalMs?: number;
  /** Default poll timeout in milliseconds. Default 1200000. */
  pollTimeoutMs?: number;
  /** VerdictRegistry address on Base mainnet. Pinned default provided. */
  mainnetRegistry?: string;
  /** VerdictRegistry address on Base Sepolia. Pinned default provided. */
  sepoliaRegistry?: string;
  /** Base mainnet RPC URL for registry reads. */
  mainnetRpcUrl?: string;
  /** Base Sepolia RPC URL for registry reads. */
  sepoliaRpcUrl?: string;
}
