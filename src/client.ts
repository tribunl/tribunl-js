import {
  AuthenticationError,
  InputRequiredError,
  JudgingFailedError,
  MicroPaymentRequiredError,
  PollTimeoutError,
  RateLimitError,
  TaskCanceledError,
  TribunlError,
} from "./errors.js";
import { defaultFetch, envApiKey, httpRequest, isRecord, randomUuid, sleep } from "./http.js";
import { keccak256Hex } from "./keccak.js";
import {
  APPEAL_WINDOW_MS,
  HOUSE_CHECKLISTS,
  type PayOnCompleteInput,
  type PayOnCompleteResult,
  type PayOnCompleteState,
  type ReleaseSignal,
} from "./pay-on-complete.js";
import type {
  CheckPackName,
  EvaluateInput,
  EvidenceBundle,
  FetchLike,
  JobType,
  ListRubricsParams,
  MicroOptions,
  PollOptions,
  PrecedentParams,
  Source,
  TaskState,
  TribunlClientOptions,
  Verdict,
} from "./types.js";
import {
  registryRootForEpoch,
  verifyVerdict,
  type RegistryOptions,
  type RegistryRootResult,
  type VerifyVerdictOptions,
  type VerifyVerdictResult,
} from "./verify.js";

export const DEFAULT_BASE_URL = "https://a2a.thetribunl.com";
export const JOB_TYPES: readonly JobType[] = ["research", "code", "data", "retail", "b2b"];
/** Verdict price in USD by job type, house checklist. */
export const PRICES_USD: Readonly<Record<JobType, number>> = {
  research: 2,
  code: 2,
  data: 2,
  retail: 2,
  b2b: 25,
};
/** Buyer price in USD by author checklist tier. */
export const RUBRIC_TIER_PRICES_USD = {
  free: 2,
  standard: 2.5,
  premium: 3,
  b2b: 30,
} as const;
export const CHECK_PACKS: readonly CheckPackName[] = [
  "api-webhook-payload",
  "sql-data-mutation",
];

export const MAX_BRIEF_CHARS = 8000;
export const MAX_DELIVERABLE_CHARS = 40000;
export const MAX_SOURCES = 20;
export const MAX_SOURCE_ID_CHARS = 64;
export const MAX_SOURCE_TEXT_CHARS = 20000;
export const MAX_SOURCE_URL_CHARS = 2048;
export const MAX_TOTAL_CHARS = 120000;
export const MIN_JOB_VALUE_USD = 25;

const RUBRIC_ID_RE =
  /^[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*@[0-9]+(\.[0-9]+){0,3}([-.+][0-9A-Za-z.-]+)?$/;

/**
 * A job parked at auth-required: it needs payment before judging.
 * evaluate() returns this instead of throwing. Show checkoutUrl to
 * whoever pays, then call waitForVerdict() to resume polling the
 * same task. The task id is the resume handle: save it, and a later
 * process can resume(taskId) after payment.
 */
export class PaymentRequired {
  readonly kind = "payment-required" as const;
  /** Stripe checkout URL from the bridge message, when present. */
  readonly checkoutUrl: string | null;
  readonly taskId: string;
  /** Price text from the bridge message, for example "$2.00". */
  readonly price: string | null;
  /** Price as a number, when the message carried one. */
  readonly priceUsd: number | null;
  private readonly client: TribunlClient;
  private readonly pollDefaults: PollOptions;

  constructor(
    client: TribunlClient,
    taskId: string,
    checkoutUrl: string | null,
    price: string | null,
    pollDefaults: PollOptions,
  ) {
    this.client = client;
    this.taskId = taskId;
    this.checkoutUrl = checkoutUrl;
    this.price = price;
    this.priceUsd = price ? Number(price.replace("$", "")) : null;
    this.pollDefaults = pollDefaults;
  }

  /** Resume polling this task after payment. Same as client.resume(taskId). */
  waitForVerdict(options: PollOptions = {}): Promise<Verdict | PaymentRequired> {
    return this.client.poll(this.taskId, { ...this.pollDefaults, ...options });
  }
}

/** Type guard for the evaluate() result union. */
export function isPaymentRequired(
  result: Verdict | PaymentRequired,
): result is PaymentRequired {
  return result instanceof PaymentRequired;
}

// --- client-side pre-validation (same rules as the bridge) -------------

function validateJob(input: EvaluateInput): string[] {
  const problems: string[] = [];
  const jobType = input.jobType ?? "research";
  const sources = input.sources ?? [];
  if (typeof input.brief !== "string" || !input.brief.trim()) {
    problems.push("brief is missing: send a brief describing the work to judge");
  } else if (input.brief.length > MAX_BRIEF_CHARS) {
    problems.push(`brief is ${input.brief.length} chars, over the ${MAX_BRIEF_CHARS} char cap`);
  }
  if (typeof input.deliverable !== "string" || !input.deliverable.trim()) {
    problems.push("deliverable is missing: send the delivered work under deliverable");
  } else if (input.deliverable.length > MAX_DELIVERABLE_CHARS) {
    problems.push(
      `deliverable is ${input.deliverable.length} chars, over the ${MAX_DELIVERABLE_CHARS} char cap`,
    );
  }
  if (!JOB_TYPES.includes(jobType)) {
    problems.push(`jobType must be one of ${JOB_TYPES.join(", ")}, got ${JSON.stringify(jobType)}`);
  }
  // jobValueUsd is required on every submission. The bridge refuses
  // a fresh submission without a valid jobValueUsd (JSON-RPC -32012,
  // no task, trial, or payment created), so fail here first with a
  // clear message. Resuming an existing task never needs it again.
  const floorApplies = jobType !== "b2b";
  const minimum = floorApplies
    ? ` (minimum $${MIN_JOB_VALUE_USD.toFixed(2)} for core and retail verdicts)`
    : "";
  const value = input.jobValueUsd;
  if (value === undefined || value === null) {
    problems.push(
      `jobValueUsd is required: pass jobValueUsd, the job value in USD as a number${minimum}`,
    );
  } else if (typeof value !== "number" || !Number.isFinite(value)) {
    problems.push(
      `jobValueUsd is required and must be a finite USD number, got ${JSON.stringify(value)}${minimum}`,
    );
  } else if (value < 0) {
    problems.push(
      `jobValueUsd is $${value.toFixed(2)}: jobValueUsd is required and must be a nonnegative USD number${minimum}`,
    );
  } else if (floorApplies && value < MIN_JOB_VALUE_USD) {
    problems.push(
      `jobValueUsd is $${value.toFixed(2)}, below the $${MIN_JOB_VALUE_USD.toFixed(2)} minimum job value for core and retail verdicts`,
    );
  }
  if (!Array.isArray(sources)) {
    problems.push("sources must be a list of {id, text?, url?} entries");
  } else {
    if (sources.length > MAX_SOURCES) {
      problems.push(`sources has ${sources.length} entries, over the ${MAX_SOURCES} cap`);
    }
    sources.forEach((entry: Source, i: number) => {
      if (!isRecord(entry)) {
        problems.push(`sources[${i}] must be an object with id and text and/or url`);
        return;
      }
      if (typeof entry.id !== "string" || !entry.id.trim()) {
        problems.push(`sources[${i}].id is missing: every source needs an id such as S1`);
      } else if (entry.id.length > MAX_SOURCE_ID_CHARS) {
        problems.push(`sources[${i}].id is over the ${MAX_SOURCE_ID_CHARS} char cap`);
      }
      if (entry.text !== undefined && typeof entry.text !== "string") {
        problems.push(`sources[${i}].text must be a string`);
      } else if (typeof entry.text === "string" && entry.text.length > MAX_SOURCE_TEXT_CHARS) {
        problems.push(
          `sources[${i}].text is ${entry.text.length} chars, over the ${MAX_SOURCE_TEXT_CHARS} char cap`,
        );
      }
      if (entry.url !== undefined && typeof entry.url !== "string") {
        problems.push(`sources[${i}].url must be a string`);
      } else if (typeof entry.url === "string" && entry.url.length > MAX_SOURCE_URL_CHARS) {
        problems.push(`sources[${i}].url is over the ${MAX_SOURCE_URL_CHARS} char cap`);
      }
      if (typeof entry.text !== "string" && typeof entry.url !== "string") {
        problems.push(`sources[${i}] needs text and/or url`);
      }
    });
  }
  let total = 0;
  if (typeof input.brief === "string") total += input.brief.length;
  if (typeof input.deliverable === "string") total += input.deliverable.length;
  if (Array.isArray(sources)) {
    for (const entry of sources) {
      if (isRecord(entry)) {
        if (typeof entry.text === "string") total += entry.text.length;
        if (typeof entry.url === "string") total += entry.url.length;
      }
    }
  }
  if (total > MAX_TOTAL_CHARS) {
    problems.push(`job total is ${total} chars, over the ${MAX_TOTAL_CHARS} char cap`);
  }
  if (input.rubric !== undefined) {
    if (typeof input.rubric !== "string" || !RUBRIC_ID_RE.test(input.rubric.trim())) {
      problems.push(
        `rubric must be an author checklist id like "author/slug@1.0.0", got ${JSON.stringify(input.rubric)}`,
      );
    }
  }
  return problems;
}

function validateCheckPack(body: unknown): string[] {
  if (!isRecord(body)) {
    return [
      'checkPack body must be an object with a pack field, for example {"pack": "api-webhook-payload", "payload": {...}}',
    ];
  }
  if (!CHECK_PACKS.includes(body["pack"] as CheckPackName)) {
    return [`pack must be one of ${CHECK_PACKS.join(", ")}, got ${JSON.stringify(body["pack"])}`];
  }
  const problems: string[] = [];
  if (body["pack"] === "api-webhook-payload" && !("payload" in body)) {
    problems.push(
      "payload is required for the api-webhook-payload pack: send the mutation payload to check under payload",
    );
  }
  if (body["pack"] === "sql-data-mutation") {
    const sql = body["sql"];
    if (typeof sql !== "string" || !sql.trim()) {
      problems.push(
        "sql is required for the sql-data-mutation pack: send the SQL statement to check under sql",
      );
    }
  }
  return problems;
}

function queryString(params: [string, string | number | undefined][]): string {
  const parts: string[] = [];
  for (const [name, value] of params) {
    if (value === undefined) continue;
    if (typeof value === "string") {
      if (!value.trim()) continue;
      parts.push(`${encodeURIComponent(name)}=${encodeURIComponent(value.trim())}`);
    } else {
      parts.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`);
    }
  }
  return parts.length ? `?${parts.join("&")}` : "";
}

interface RequestSpec {
  method: "GET" | "POST";
  path: string;
  body?: unknown;
  /** required: fail without a key. optional: send key when present. none: never send. */
  auth: "required" | "optional" | "none";
  paymentHeader?: string;
  a2aVersion?: boolean;
  /** Map HTTP 402 to MicroPaymentRequiredError (micro checks). */
  micro?: boolean;
}

/**
 * Client for the Tribunl bridge at https://a2a.thetribunl.com.
 * Submit a job (brief plus deliverable plus sources), poll the task
 * until it reaches a terminal state, and get back a verdict with an
 * evidence bundle. Free reads (precedent, reputation, rubrics,
 * health) need no key. Micro checks take prepaid balance with a key
 * or a caller-signed x402 payment header.
 */
export class TribunlClient {
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike | undefined;
  private readonly timeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly pollTimeoutMs: number;
  private readonly registryOptions: RegistryOptions;
  /** Pay on Complete dedupe: idempotency key to in-flight entry. */
  private readonly payOnCompleteCache = new Map<
    string,
    { promise: Promise<PayOnCompleteResult> }
  >();

  constructor(options: TribunlClientOptions = {}) {
    this.apiKey = options.apiKey ?? envApiKey();
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.fetchImpl = options.fetch;
    this.timeoutMs = options.timeoutMs ?? 30000;
    this.pollIntervalMs = options.pollIntervalMs ?? 5000;
    this.pollTimeoutMs = options.pollTimeoutMs ?? 1200000;
    this.registryOptions = {
      ...(options.fetch ? { fetch: options.fetch } : {}),
      ...(options.mainnetRegistry !== undefined
        ? { mainnetRegistry: options.mainnetRegistry }
        : {}),
      ...(options.sepoliaRegistry !== undefined
        ? { sepoliaRegistry: options.sepoliaRegistry }
        : {}),
      ...(options.mainnetRpcUrl !== undefined
        ? { mainnetRpcUrl: options.mainnetRpcUrl }
        : {}),
      ...(options.sepoliaRpcUrl !== undefined
        ? { sepoliaRpcUrl: options.sepoliaRpcUrl }
        : {}),
    };
  }

  private fetch(): FetchLike {
    return this.fetchImpl ?? defaultFetch();
  }

  private async request(spec: RequestSpec): Promise<unknown> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (spec.a2aVersion) headers["A2A-Version"] = "1.0";
    if (spec.auth === "required" && !this.apiKey) {
      throw new AuthenticationError(
        "no API key: pass apiKey in the client options or set TRIBUNL_API_KEY",
      );
    }
    if (spec.auth !== "none" && this.apiKey) headers["X-API-Key"] = this.apiKey;
    if (spec.paymentHeader) headers["PAYMENT-SIGNATURE"] = spec.paymentHeader;
    const result = await httpRequest(
      this.fetch(),
      this.baseUrl + spec.path,
      {
        method: spec.method,
        headers,
        ...(spec.body !== undefined ? { body: JSON.stringify(spec.body) } : {}),
      },
      this.timeoutMs,
    );
    if (result.status >= 200 && result.status < 300) {
      if (result.json === null && result.text) {
        throw new TribunlError("bridge returned a response that is not JSON", {
          code: result.status,
        });
      }
      return result.json;
    }
    const body = isRecord(result.json) ? result.json : {};
    const message =
      typeof body["message"] === "string"
        ? (body["message"] as string)
        : `bridge request failed: HTTP ${result.status}`;
    if (result.status === 402 && spec.micro) {
      throw new MicroPaymentRequiredError(message, result.json ?? {});
    }
    if (result.status === 401) {
      throw new AuthenticationError(message, { code: 401, response: result.json });
    }
    if (result.status === 429) {
      throw new RateLimitError(message, { code: 429, response: result.json });
    }
    if (result.status === 400 || result.status === 409) {
      throw new InputRequiredError(message, { code: result.status, response: result.json });
    }
    throw new TribunlError(message, { code: result.status, response: result.json });
  }

  // --- submit -----------------------------------------------------------

  /**
   * Submit a job and return the A2A task id. Save the task id: it is
   * the resume handle for poll() and resume().
   *
   * Submit is not idempotent on the server. The SDK generates a
   * fresh messageId per call and does not retry, so calling submit
   * twice creates two jobs. If a submit call fails on the network
   * after the bridge received it, there is no client-side way to
   * tell whether a task was created. Keep the task id from the
   * first successful submit and poll that, instead of resubmitting.
   *
   * Throws InputRequiredError when client-side validation fails or
   * the bridge refuses the job value (-32012), AuthenticationError
   * on -32010, RateLimitError on -32011.
   */
  async submit(input: EvaluateInput): Promise<string> {
    const problems = validateJob(input);
    if (problems.length) throw new InputRequiredError(problems.join("; "));
    const data: Record<string, unknown> = {
      brief: input.brief,
      deliverable: input.deliverable,
      sources: input.sources ?? [],
      jobType: input.jobType ?? "research",
      jobValueUsd: input.jobValueUsd,
    };
    if (input.rubric !== undefined) data["rubric"] = input.rubric.trim();
    const payload = {
      jsonrpc: "2.0",
      id: randomUuid(),
      method: "SendMessage",
      params: {
        message: {
          // The bridge speaks protobuf JSON: the role must be the
          // enum name ROLE_USER, not the lowercase "user", and a
          // messageId is supplied, as the bridge's own client does.
          messageId: randomUuid(),
          role: "ROLE_USER",
          parts: [{ text: input.brief }, { data }],
        },
      },
    };
    const response = await this.request({
      method: "POST",
      path: "/",
      body: payload,
      auth: "required",
      a2aVersion: true,
    });
    const error = isRecord(response) && isRecord(response["error"]) ? response["error"] : null;
    if (error) {
      const code = typeof error["code"] === "number" ? (error["code"] as number) : undefined;
      const message = typeof error["message"] === "string" ? (error["message"] as string) : "";
      if (code === -32010) {
        throw new AuthenticationError(`authentication failed (JSON-RPC -32010): ${message}`, {
          code,
          response,
        });
      }
      if (code === -32011) {
        throw new RateLimitError(`rate limited (JSON-RPC -32011): ${message}`, {
          code,
          response,
        });
      }
      if (code === -32012) {
        throw new InputRequiredError(`invalid job value (JSON-RPC -32012): ${message}`, {
          code,
          response,
        });
      }
      throw new TribunlError(`bridge JSON-RPC error ${String(code)}: ${message}`, {
        ...(code !== undefined ? { code } : {}),
        response,
      });
    }
    // The JSON-RPC result wraps the task: { task: { id } }. The task
    // itself is never the bare result.
    const result = isRecord(response) ? response["result"] : null;
    const task = isRecord(result) ? result["task"] : null;
    let taskId = isRecord(task) && typeof task["id"] === "string" ? (task["id"] as string) : null;
    if (!taskId && isRecord(result) && typeof result["id"] === "string") {
      taskId = result["id"] as string;
    }
    if (!taskId) {
      throw new TribunlError("bridge submit response carried no task id", { response });
    }
    return taskId;
  }

  // --- task reads ---------------------------------------------------------

  /** Fetch one task by id (GET /tasks/{id}), as the bridge returned it. */
  async getTask(taskId: string): Promise<Record<string, unknown>> {
    const task = await this.request({
      method: "GET",
      path: `/tasks/${encodeURIComponent(taskId)}`,
      auth: "required",
      a2aVersion: true,
    });
    if (isRecord(task) && isRecord(task["result"])) return task["result"];
    if (isRecord(task)) return task;
    throw new TribunlError("bridge task response was not an object", { response: task });
  }

  /**
   * Normalize a task state to the lowercase A2A form. The bridge
   * REST binding returns proto enum names (TASK_STATE_COMPLETED,
   * TASK_STATE_INPUT_REQUIRED, and so on); the A2A spec uses the
   * lowercase forms (completed, input-required). Both are accepted.
   */
  static normalizeState(state: unknown): TaskState | null {
    if (typeof state !== "string") return null;
    const normalized = state.startsWith("TASK_STATE_")
      ? state.slice("TASK_STATE_".length).toLowerCase().replace(/_/g, "-")
      : state;
    return normalized as TaskState;
  }

  private taskState(task: Record<string, unknown>): TaskState | null {
    const status = task["status"];
    if (isRecord(status) && status["state"]) {
      return TribunlClient.normalizeState(status["state"]);
    }
    return TribunlClient.normalizeState(task["state"]);
  }

  private taskMessageText(task: Record<string, unknown>): string {
    const status = task["status"];
    let message = isRecord(status) ? status["message"] : null;
    if (!isRecord(message)) message = task["message"];
    const texts: string[] = [];
    if (isRecord(message) && Array.isArray(message["parts"])) {
      for (const part of message["parts"] as unknown[]) {
        if (isRecord(part) && typeof part["text"] === "string" && part["text"]) {
          texts.push(part["text"] as string);
        }
      }
    }
    return texts.join(" ");
  }

  private verdictFromTask(task: Record<string, unknown>, taskId: string): Verdict {
    const artifacts = Array.isArray(task["artifacts"]) ? (task["artifacts"] as unknown[]) : [];
    const find = (name: string): Record<string, unknown> | null => {
      for (const artifact of artifacts) {
        if (isRecord(artifact) && artifact["name"] === name) return artifact;
      }
      return null;
    };
    const textArtifact = find("tribunl-verdict-text");
    const dataArtifact = find("tribunl-verdict-data");
    if (!textArtifact || !dataArtifact) {
      throw new TribunlError("completed task is missing a tribunl verdict artifact", {
        response: task,
      });
    }
    let summary = "";
    if (Array.isArray(textArtifact["parts"])) {
      for (const part of textArtifact["parts"] as unknown[]) {
        if (isRecord(part) && typeof part["text"] === "string" && part["text"]) {
          summary = part["text"] as string;
          break;
        }
      }
    }
    let data: Record<string, unknown> | null = null;
    if (Array.isArray(dataArtifact["parts"])) {
      for (const part of dataArtifact["parts"] as unknown[]) {
        if (isRecord(part) && isRecord(part["data"])) {
          data = part["data"];
          break;
        }
      }
    }
    if (!data) {
      throw new TribunlError("tribunl-verdict-data artifact carries no data part", {
        response: task,
      });
    }
    const bundle = isRecord(data["evidenceBundle"])
      ? (data["evidenceBundle"] as EvidenceBundle)
      : ({} as EvidenceBundle);
    const rawJobId = bundle.jobId;
    return {
      kind: "verdict",
      verdict: typeof data["verdict"] === "string" ? (data["verdict"] as string) : "",
      summary,
      data,
      leaf: typeof data["leaf"] === "string" ? (data["leaf"] as string) : null,
      jobId: typeof rawJobId === "number" && Number.isInteger(rawJobId) ? rawJobId : null,
      taskId,
      rubricVersion:
        typeof data["rubricVersion"] === "string" ? (data["rubricVersion"] as string) : null,
      receiptUrl: typeof data["receiptUrl"] === "string" ? (data["receiptUrl"] as string) : null,
      evidenceBundle: bundle,
    };
  }

  /**
   * Poll GET /tasks/{id} until a terminal state. Returns a Verdict
   * on completed, or a PaymentRequired on auth-required. Throws
   * InputRequiredError on input-required, JudgingFailedError on
   * failed, TaskCanceledError on canceled, and PollTimeoutError
   * when the poll timeout passes first. On PollTimeoutError the
   * task may still finish later: resume(taskId) picks it up.
   */
  async poll(
    taskId: string,
    options: PollOptions = {},
  ): Promise<Verdict | PaymentRequired> {
    const interval = options.pollIntervalMs ?? this.pollIntervalMs;
    const timeout = options.pollTimeoutMs ?? this.pollTimeoutMs;
    const deadline = Date.now() + timeout;
    for (;;) {
      const task = await this.getTask(taskId);
      const state = this.taskState(task);
      if (state === "completed") return this.verdictFromTask(task, taskId);
      if (state === "input-required") {
        throw new InputRequiredError(
          this.taskMessageText(task) ||
            "input-required: more is needed before this job can be judged",
          { response: task },
        );
      }
      if (state === "auth-required") {
        const message = this.taskMessageText(task);
        const urlMatch = /Pay here:\s*(\S+)/.exec(message);
        const priceMatch = /\$\d+\.\d{2}/.exec(message);
        return new PaymentRequired(
          this,
          taskId,
          urlMatch ? (urlMatch[1] as string) : null,
          priceMatch ? priceMatch[0] : null,
          { pollIntervalMs: interval, pollTimeoutMs: timeout },
        );
      }
      if (state === "failed") {
        throw new JudgingFailedError(this.taskMessageText(task) || "judging failed", {
          response: task,
        });
      }
      if (state === "canceled") {
        throw new TaskCanceledError(this.taskMessageText(task) || "task was canceled", {
          response: task,
        });
      }
      if (state !== null && state !== "submitted" && state !== "working") {
        throw new TribunlError(`unknown task state: ${JSON.stringify(state)}`, {
          response: task,
        });
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new PollTimeoutError(
          `task ${taskId} did not reach a terminal state within ${timeout} ms; resume("${taskId}") to keep waiting`,
        );
      }
      await sleep(Math.min(interval, remaining));
    }
  }

  /**
   * Resume polling a task parked at auth-required or input-required,
   * after the caller has paid or supplied the missing material.
   * Same as poll(). Resuming never needs jobValueUsd again.
   */
  resume(taskId: string, options: PollOptions = {}): Promise<Verdict | PaymentRequired> {
    return this.poll(taskId, options);
  }

  /**
   * Submit a job and poll until a verdict (or payment). Returns a
   * Verdict, or a PaymentRequired when the job needs payment first.
   * A reject verdict is a returned result, not an exception.
   */
  async evaluate(
    input: EvaluateInput,
    options: PollOptions = {},
  ): Promise<Verdict | PaymentRequired> {
    const taskId = await this.submit(input);
    return this.poll(taskId, options);
  }

  // --- pay on complete ----------------------------------------------------

  /**
   * Pay on Complete: judge the delivered work, run your release
   * callback exactly once on a final complete verdict, never on
   * reject. The rail or the parties hold the funds. Tribunl never
   * holds funds, never signs payments, and takes no cut of the job
   * value.
   *
   * Finality defaults to "appeal-window": a complete verdict inside
   * the 48 hour appeal window returns state "pending-finality" and
   * release does not run yet. Call result.finalize() after the
   * appeal deadline, or with a real appeal waiver, or call
   * payOnComplete again with the same idempotency key after the
   * deadline. Finality "immediate" is explicit opt-in chosen at
   * agreement time: it releases on complete, and a later appeal
   * can change the record and reputation, not money released.
   *
   * Fail closed: reject, judge error, timeout, unsigned verdict,
   * unknown verdict value, and payment required for the verdict
   * fee all return state "held" with a named reason, release never
   * runs. Validation errors throw InputRequiredError before
   * judging. If the release callback throws, state is
   * "release-failed", the wrapper does not retry, and a duplicate
   * call does not re-run release: retry on your rail with the same
   * idempotency key. Duplicate and concurrent calls with the same
   * idempotency key on one client judge once and release at most
   * once. The API key comes from client config or TRIBUNL_API_KEY
   * only and never appears in the result or receipt.
   */
  async payOnComplete(input: PayOnCompleteInput): Promise<PayOnCompleteResult> {
    const checklist = (input.checklist ?? "core-research").trim();
    const houseJobType = HOUSE_CHECKLISTS[checklist];
    const isAuthorChecklist = RUBRIC_ID_RE.test(checklist);
    const problems: string[] = [];
    if (!houseJobType && !isAuthorChecklist) {
      problems.push(
        `checklist must be a house name (${Object.keys(HOUSE_CHECKLISTS).join(", ")}) ` +
          `or an author checklist id like "author/slug@1.0.0", got ${JSON.stringify(input.checklist)}`,
      );
    }
    if (typeof input.release !== "function") {
      problems.push("release is required: pass your pay function as release");
    }
    if (
      input.finality !== undefined &&
      input.finality !== "appeal-window" &&
      input.finality !== "immediate"
    ) {
      problems.push(
        `finality must be "appeal-window" or "immediate", got ${JSON.stringify(input.finality)}`,
      );
    }
    const evaluateInput: EvaluateInput = {
      brief: input.brief,
      deliverable: input.deliverable,
      ...(input.sources !== undefined ? { sources: input.sources } : {}),
      jobType: houseJobType ?? "research",
      jobValueUsd: input.jobValueUsd,
      ...(isAuthorChecklist ? { rubric: checklist } : {}),
    };
    problems.push(...validateJob(evaluateInput));
    if (problems.length) throw new InputRequiredError(problems.join("; "));

    const deliverableHash = keccak256Hex(input.deliverable);
    const idempotencyKey =
      input.idempotencyKey?.trim() ||
      input.agreementId?.trim() ||
      keccak256Hex(
        [checklist, input.brief, input.deliverable, String(input.jobValueUsd)].join("\n"),
      );
    const existing = this.payOnCompleteCache.get(idempotencyKey);
    if (existing) {
      const prior = await existing.promise;
      if (prior.state === "pending-finality") {
        return prior.finalize(
          input.appealWaived ? { appealWaived: true } : undefined,
        );
      }
      return prior;
    }
    const entry = {
      promise: this.runPayOnComplete(input, checklist, evaluateInput, {
        idempotencyKey,
        deliverableHash,
      }),
    };
    this.payOnCompleteCache.set(idempotencyKey, entry);
    return entry.promise;
  }

  private async runPayOnComplete(
    input: PayOnCompleteInput,
    checklist: string,
    evaluateInput: EvaluateInput,
    keys: { idempotencyKey: string; deliverableHash: string },
  ): Promise<PayOnCompleteResult> {
    const now = input.now ?? (() => Date.now());
    const finality = input.finality ?? "appeal-window";
    const agreementId = input.agreementId?.trim() || keys.idempotencyKey;
    const scrub = (text: string): string =>
      this.apiKey ? text.split(this.apiKey).join("[redacted]") : text;
    const receipt: ReleaseSignal = {
      agreementId,
      idempotencyKey: keys.idempotencyKey,
      rail: input.rail ?? null,
      railJobId: input.railJobId ?? null,
      buyer: input.buyer ?? null,
      seller: input.seller ?? null,
      verdictId: null,
      taskId: null,
      jobId: null,
      verdict: null,
      state: "held",
      reason: null,
      checklistId: checklist,
      checklistHash: null,
      deliverableHash: keys.deliverableHash,
      evidenceRef: null,
      leaf: null,
      receiptUrl: null,
      signer: null,
      judgedAt: null,
      appealDeadline: null,
      finality,
      releaseState: "held",
      jobValueUsd: input.jobValueUsd,
      failedChecks: [],
    };
    let verdict: Verdict | null = null;
    let paymentRequired: PaymentRequired | null = null;
    let releaseResult: unknown = null;
    let error: string | null = null;
    let releaseAttempted = false;

    const build = (state: PayOnCompleteState): PayOnCompleteResult => {
      receipt.state = state;
      receipt.releaseState = state;
      const result: PayOnCompleteResult = {
        kind: "pay-on-complete",
        state,
        released: state === "released",
        verdict,
        paymentRequired,
        receipt,
        releaseResult,
        error,
        finalize: async (options) => {
          if (result.state !== "pending-finality") return result;
          const deadlineMs = receipt.appealDeadline
            ? Date.parse(receipt.appealDeadline)
            : Number.NaN;
          const waived = options?.appealWaived === true || input.appealWaived === true;
          if (!waived && !(Number.isFinite(deadlineMs) && now() >= deadlineMs)) {
            return result;
          }
          return runRelease();
        },
      };
      return result;
    };

    const runRelease = async (): Promise<PayOnCompleteResult> => {
      if (releaseAttempted) return build(receipt.state);
      releaseAttempted = true;
      try {
        releaseResult = await input.release({
          idempotencyKey: keys.idempotencyKey,
          agreementId,
          receipt,
        });
        error = null;
        receipt.reason = null;
        return build("released");
      } catch (err) {
        error = scrub(err instanceof Error ? err.message : String(err));
        receipt.reason = "release-failed";
        return build("release-failed");
      }
    };

    let outcome: Verdict | PaymentRequired;
    try {
      outcome = await this.evaluate(evaluateInput, input.poll ?? {});
    } catch (err) {
      error = scrub(err instanceof Error ? err.message : String(err));
      receipt.reason = err instanceof PollTimeoutError ? "timeout" : "error";
      return build("held");
    }
    if (outcome instanceof PaymentRequired) {
      paymentRequired = outcome;
      receipt.taskId = outcome.taskId;
      receipt.verdictId = outcome.taskId;
      receipt.reason = "payment-required";
      error = "payment required for the verdict fee before judging";
      return build("held");
    }
    verdict = outcome;
    const data = outcome.data;
    const bundle = outcome.evidenceBundle;
    const str = (value: unknown): string | null =>
      typeof value === "string" && value ? value : null;
    receipt.taskId = outcome.taskId;
    receipt.jobId = outcome.jobId;
    receipt.verdictId = outcome.taskId;
    receipt.leaf = outcome.leaf;
    receipt.receiptUrl = outcome.receiptUrl;
    receipt.evidenceRef = outcome.receiptUrl ?? outcome.leaf;
    receipt.checklistHash =
      str(data["checklistHash"]) ?? str(data["rubricHash"]) ?? str(bundle["checklistHash"]);
    receipt.signer =
      str(data["tvfSigner"]) ?? str(bundle["tvfSigner"]) ?? str(bundle.evaluator);
    receipt.judgedAt = str(bundle.judgedAt);
    const judgedMs = receipt.judgedAt ? Date.parse(receipt.judgedAt) : Number.NaN;
    receipt.appealDeadline =
      str(data["appealDeadline"]) ??
      new Date(
        (Number.isFinite(judgedMs) ? judgedMs : now()) + APPEAL_WINDOW_MS,
      ).toISOString();
    receipt.failedChecks = (bundle.checks ?? []).filter(
      (check) => check.result !== "pass",
    );

    if (outcome.verdict !== "complete" && outcome.verdict !== "reject") {
      receipt.reason = "unknown-verdict";
      error = `unknown verdict value ${JSON.stringify(outcome.verdict)}: holding`;
      return build("held");
    }
    receipt.verdict = outcome.verdict;
    if (outcome.verdict === "reject") {
      receipt.reason = "reject";
      return build("held");
    }
    if (!outcome.leaf || !receipt.signer) {
      receipt.reason = "unsigned-verdict";
      error = "complete verdict is missing its leaf or signer: holding";
      return build("held");
    }
    const deadlineMs = Date.parse(receipt.appealDeadline);
    const windowOpen =
      finality === "appeal-window" &&
      input.appealWaived !== true &&
      Number.isFinite(deadlineMs) &&
      now() < deadlineMs;
    if (windowOpen) {
      receipt.reason = "appeal-window";
      return build("pending-finality");
    }
    return runRelease();
  }

  // --- free keyless reads -------------------------------------------------

  /** Service health (GET /health). Free, no API key required. */
  health(): Promise<unknown> {
    return this.request({ method: "GET", path: "/health", auth: "none" });
  }

  /**
   * Search past verdicts like case law. Free, no API key required,
   * rate limited by the bridge. TVF v0.1 is the statute, the
   * published format and checklist rules work is judged against.
   * Tribunl Precedent is the case law: how similar work was actually
   * judged, complete and reject, with the reason, the per-check
   * results, and a citation carrying the leaf and root. Before
   * paying for or delivering work, check precedent, especially
   * rejects under the same checklist and check, to avoid repeating
   * the mistake. Past judging is history, not a promise: it does
   * not decide future verdicts. There is no score, and no rate
   * without its denominator.
   */
  async precedent(params: PrecedentParams = {}): Promise<unknown> {
    if (
      params.outcome !== undefined &&
      params.outcome !== "complete" &&
      params.outcome !== "reject"
    ) {
      throw new InputRequiredError(
        `outcome must be "complete" or "reject", got ${JSON.stringify(params.outcome)}`,
      );
    }
    if (
      params.limit !== undefined &&
      (!Number.isInteger(params.limit) || params.limit < 1 || params.limit > 100)
    ) {
      throw new InputRequiredError(
        `limit must be an integer from 1 to 100, got ${JSON.stringify(params.limit)}`,
      );
    }
    if (
      params.offset !== undefined &&
      (!Number.isInteger(params.offset) || params.offset < 0)
    ) {
      throw new InputRequiredError(
        `offset must be a nonnegative integer, got ${JSON.stringify(params.offset)}`,
      );
    }
    const path =
      "/precedent" +
      queryString([
        ["q", params.q],
        ["rubric", params.rubric],
        ["check", params.check],
        ["outcome", params.outcome],
        ["agent", params.agent],
        ["from", params.from],
        ["to", params.to],
        ["limit", params.limit],
        ["offset", params.offset],
      ]);
    return this.request({ method: "GET", path, auth: "optional" });
  }

  /**
   * Read one agent's public reputation record. Free, no API key
   * required. agentId is the canonical typed id (for example
   * "estate:vault:007") or a short alias ("vault-007"). The record
   * is counts, rates with denominators, streaks, and receipts,
   * never a composite score. Pass history "full" for every epoch
   * row with Merkle proof arrays.
   */
  async reputation(
    agentId: string,
    options: { history?: "full" } = {},
  ): Promise<unknown> {
    if (typeof agentId !== "string" || !agentId.trim()) {
      throw new InputRequiredError(
        "agentId is required: pass the canonical agent id (for example estate:vault:007) or its alias (vault-007)",
      );
    }
    if (options.history !== undefined && options.history !== "full") {
      throw new InputRequiredError(
        `history must be undefined or "full", got ${JSON.stringify(options.history)}`,
      );
    }
    const path =
      `/reputation/${encodeURIComponent(agentId.trim())}` +
      (options.history === "full" ? "?history=full" : "");
    return this.request({ method: "GET", path, auth: "optional" });
  }

  /**
   * List published checklists. Free, no API key required. A rubric
   * is a checklist: the rules work gets judged against. This lists
   * house checklists (labeled house) and author-issued marketplace
   * checklists. Publishing is not endorsement. Buyer price by tier:
   * free tier $2, standard $2.50, premium $3, B2B $30.
   */
  listRubrics(params: ListRubricsParams = {}): Promise<unknown> {
    const path =
      "/rubrics" +
      queryString([
        ["q", params.q],
        ["author", params.author],
        ["category", params.category],
      ]);
    return this.request({ method: "GET", path, auth: "optional" });
  }

  /**
   * Read one published checklist in full. Free, no API key required.
   * Pass author and slug, or one id "author/slug" or
   * "author/slug@version" as the first argument. version pins one
   * published version; without it the latest version is returned. A
   * published version never changes: a change is a new version with
   * a new content hash.
   */
  async getRubric(
    author: string,
    slug?: string,
    options: { version?: string } = {},
  ): Promise<unknown> {
    let authorPart = author;
    let slugPart = slug;
    let version = options.version;
    if (slugPart === undefined) {
      if (typeof author !== "string" || !author.includes("/")) {
        throw new InputRequiredError(
          'getRubric needs author and slug, or one id like "author/slug@1.0.0"',
        );
      }
      const slash = author.trim().indexOf("/");
      authorPart = author.trim().slice(0, slash);
      slugPart = author.trim().slice(slash + 1);
      const at = slugPart.indexOf("@");
      if (at >= 0) {
        if (version === undefined) version = slugPart.slice(at + 1);
        slugPart = slugPart.slice(0, at);
      }
    }
    for (const [name, value] of [
      ["author", authorPart],
      ["slug", slugPart],
    ] as const) {
      if (typeof value !== "string" || !value.trim()) {
        throw new InputRequiredError(`${name} is required and must be a nonempty string`);
      }
    }
    if (version !== undefined && (typeof version !== "string" || !version.trim())) {
      throw new InputRequiredError("version must be a nonempty string when given");
    }
    const path =
      `/rubrics/${encodeURIComponent((authorPart as string).trim())}` +
      `/${encodeURIComponent((slugPart as string).trim())}` +
      queryString([["version", version]]);
    return this.request({ method: "GET", path, auth: "optional" });
  }

  // --- micro checks ---------------------------------------------------------
  // Guard, spending, and check packs $0.02, assertions $0.01, fast
  // verdict $0.25. Prepaid check balance with an API key, or an
  // exact x402 payment header signed by the caller's own wallet.
  // Assertions, fast verdicts, and check packs also work keyless
  // with an x402 payment header. Guard and spending need a key and
  // include 100 free checks each.

  private microBody(body: unknown, options: MicroOptions): unknown {
    if (options.idempotencyKey === undefined) return body;
    if (!isRecord(body)) return body;
    if ("idempotency_key" in body) return body;
    const key = options.idempotencyKey === true ? randomUuid() : options.idempotencyKey;
    return { ...body, idempotency_key: key };
  }

  private micro(
    method: "GET" | "POST",
    path: string,
    body: unknown,
    options: MicroOptions,
    requireKey: boolean,
  ): Promise<unknown> {
    return this.request({
      method,
      path,
      ...(method === "POST" ? { body: this.microBody(body, options) } : {}),
      auth: requireKey ? "required" : "optional",
      micro: true,
      ...(options.paymentHeader ? { paymentHeader: options.paymentHeader } : {}),
    });
  }

  /** Read prepaid check balance and free guard and spending counts. Key required. */
  checkBalance(): Promise<unknown> {
    return this.micro("GET", "/checks/balance", undefined, {}, true);
  }

  /** Runtime Guard decision, $0.02 after 100 free checks. Key required. */
  guardCheck(body: Record<string, unknown>, options: MicroOptions = {}): Promise<unknown> {
    return this.micro("POST", "/guard/check", body, options, true);
  }

  /** Spending Controls decision, $0.02 after 100 free checks. Key required. */
  spendCheck(body: Record<string, unknown>, options: MicroOptions = {}): Promise<unknown> {
    return this.micro("POST", "/spend/check", body, options, true);
  }

  /** List deterministic assertion types. Discovery is free. */
  assertionTypes(): Promise<unknown> {
    return this.micro("GET", "/assertions/types", undefined, {}, false);
  }

  /**
   * Deterministic assertion result, $0.01. Keyless with an x402
   * payment header, or prepaid balance with an API key.
   */
  assertionCheck(body: Record<string, unknown>, options: MicroOptions = {}): Promise<unknown> {
    return this.micro("POST", "/assertions/check", body, options, false);
  }

  /** List fast verdict types. Discovery is free. */
  fastVerdictTypes(): Promise<unknown> {
    return this.micro("GET", "/fast-verdict/types", undefined, {}, false);
  }

  /**
   * Scoped fast verdict, $0.25, for jobs worth less than $25.
   * Keyless with an x402 payment header, or prepaid balance.
   */
  fastVerdictCheck(body: Record<string, unknown>, options: MicroOptions = {}): Promise<unknown> {
    return this.micro("POST", "/fast-verdict/check", body, options, false);
  }

  /**
   * Run one deterministic check pack before an action executes.
   * $0.02 per call, keyless with an exact x402 payment header or
   * prepaid balance with an API key. Packs: "api-webhook-payload"
   * (required: payload) and "sql-data-mutation" (required: sql).
   * A pack pass is not a verdict and carries no leaf or root.
   * Advisory only: the caller decides whether to execute.
   */
  async checkPack(
    body: Record<string, unknown>,
    options: MicroOptions = {},
  ): Promise<unknown> {
    const problems = validateCheckPack(body);
    if (problems.length) throw new InputRequiredError(problems.join("; "));
    return this.micro("POST", "/checks/pack", body, options, false);
  }

  // --- verification ---------------------------------------------------------

  /**
   * Verify a verdict's leaf offline and, with a proof, its place in
   * the published epoch root. See the standalone verifyVerdict()
   * for scope. Uses this client's fetch and registry config.
   */
  verifyVerdict(
    verdict: Verdict | { leaf?: string | null; evidenceBundle: EvidenceBundle },
    options: VerifyVerdictOptions = {},
  ): Promise<VerifyVerdictResult> {
    return verifyVerdict(verdict, { ...this.registryOptions, ...options });
  }

  /** Read one epoch root from the VerdictRegistry. See registryRootForEpoch(). */
  registryRootForEpoch(
    epoch: number,
    options: RegistryOptions = {},
  ): Promise<RegistryRootResult> {
    return registryRootForEpoch(epoch, { ...this.registryOptions, ...options });
  }
}
