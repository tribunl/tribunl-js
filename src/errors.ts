/** Base class for every error this SDK throws. */
export class TribunlError extends Error {
  /** JSON-RPC error code or HTTP status, when the bridge sent one. */
  readonly code: number | undefined;
  /** The parsed bridge response body, when there was one. */
  readonly response: unknown;

  constructor(message: string, options?: { code?: number; response?: unknown; cause?: unknown }) {
    super(message);
    this.name = new.target.name;
    this.code = options?.code;
    this.response = options?.response;
    if (options && "cause" in options) {
      (this as { cause?: unknown }).cause = options.cause;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** Bad or missing API key (JSON-RPC -32010 or HTTP 401). */
export class AuthenticationError extends TribunlError {}

/** Rate limited (JSON-RPC -32011 or HTTP 429). The SDK does not retry. */
export class RateLimitError extends TribunlError {}

/**
 * The job or request needs more or different input. The message names
 * the field at fault. Raised by client-side validation before any
 * network call, by JSON-RPC -32012 (invalid job value), by an
 * input-required task state, and by HTTP 400 or 409 on micro checks.
 * Nothing is charged for an input-required job.
 */
export class InputRequiredError extends TribunlError {}

/** Judging failed after the bridge's own retries. */
export class JudgingFailedError extends TribunlError {}

/** The task was canceled before a verdict was produced. */
export class TaskCanceledError extends TribunlError {}

/** Polling ran past the poll timeout without a terminal state. */
export class PollTimeoutError extends TribunlError {}

/** One HTTP request ran past the per-request timeout and was aborted. */
export class RequestTimeoutError extends TribunlError {}

/**
 * A VerdictRegistry address or RPC URL was explicitly configured but
 * is empty or malformed. The SDK refuses to guess a registry address.
 */
export class RegistryConfigError extends TribunlError {}

/**
 * A micro check needs payment (HTTP 402). The bridge response,
 * including the price and the x402 challenge when present, is on
 * `response` and `challenge`. Sign an exact payment with your own
 * wallet and retry with the `paymentHeader` option, or use an API
 * key with prepaid check balance.
 */
export class MicroPaymentRequiredError extends TribunlError {
  /** The 402 response body, which carries the x402 challenge. */
  readonly challenge: unknown;

  constructor(message: string, response?: unknown) {
    super(message, { code: 402, response });
    this.challenge = response;
  }
}
