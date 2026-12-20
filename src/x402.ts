/**
 * Pay on Complete on x402: judge first, pay the seller endpoint
 * only on a final complete verdict, and let the seller verify a
 * short-lived verdict token before serving or releasing anything.
 *
 * x402 is pay per request, not escrow. The buyer agent holds the
 * funds until complete, then its own wallet signs the x402
 * payment. Tribunl never holds funds, never signs payments, and
 * takes no cut of the job value. This module never sees a wallet
 * key: payment signing is a caller callback, token signing is an
 * injected signer, and token verification uses public keys or a
 * shared secret the seller already holds.
 *
 * Verdict token format v1:
 *   tvt1.<base64url header>.<base64url claims>.<base64url sig>
 * Header: { alg: "ES256" | "HS256", kid, typ, v: 1 }.
 * The signature covers the ASCII bytes of "tvt1.<header>.<claims>".
 * ES256 signatures are raw r||s (64 bytes), the WebCrypto format.
 * Claims bind the verdict to one agreement, checklist, deliverable
 * hash, amount, asset, network, payee, and resource, with a nonce
 * (jti), issue time, and expiry (1 hour default). A token is only
 * minted for a signed complete verdict. Reject never mints.
 *
 * Seller gate: verifyVerdictToken fails closed on every problem:
 * malformed token, unknown key, bad signature, expired token,
 * binding mismatch, non-complete verdict, pending appeal finality
 * (unless the seller opts out), and nonce replay. A retry with
 * the same idempotency key is a safe duplicate; the same nonce
 * under a different key is a replay and is denied.
 */
import type {
  PayOnCompleteInput,
  PayOnCompleteResult,
  ReleaseSignal,
} from "./pay-on-complete.js";
import type { TribunlClient } from "./client.js";

/** Header the buyer sends the verdict token in. */
export const VERDICT_TOKEN_HEADER = "x-tribunl-verdict-token";
/** Default verdict token lifetime: 1 hour, in seconds. */
export const VERDICT_TOKEN_TTL_SECONDS = 3600;

export type VerdictTokenAlg = "ES256" | "HS256";

/** Claims inside a verdict token. Amounts are atomic-unit strings. */
export interface VerdictTokenClaims {
  iss: string;
  /** Agreement id. */
  sub: string;
  /** Nonce. One token, one use. */
  jti: string;
  iat: number;
  exp: number;
  verdict: "complete";
  agreementId: string;
  idempotencyKey: string;
  checklistId: string;
  checklistHash: string | null;
  deliverableHash: string;
  leaf: string;
  signer: string;
  verdictId: string | null;
  jobId: number | null;
  /** Atomic units, decimal string, for example "2000000" for 2 USDC. */
  amount: string;
  /** Asset contract address or symbol the seller quoted. */
  asset: string;
  /** x402 network id, for example "base" or "eip155:8453". */
  network: string;
  /** Seller address the payment must go to. */
  payee: string;
  /** Resource URL the payment unlocks. */
  resource: string;
  finality: "appeal-window" | "immediate";
  appealDeadline: string | null;
  appealWaived: boolean;
}

/** Binding a seller expects. Every field present must match. */
export interface VerdictTokenBinding {
  agreementId?: string;
  checklistId?: string;
  checklistHash?: string;
  deliverableHash?: string;
  amount?: string;
  asset?: string;
  network?: string;
  payee?: string;
  resource?: string;
}

/** A verification key the seller trusts, by kid. */
export type VerdictTokenKey =
  | { alg: "ES256"; publicKeyJwk: JsonWebKey }
  | { alg: "HS256"; secret: string };

export type VerdictTokenDenyReason =
  | "malformed-token"
  | "unknown-key"
  | "bad-signature"
  | "expired-token"
  | "token-not-yet-valid"
  | "verdict-not-complete"
  | "binding-mismatch"
  | "pending-finality"
  | "replay"
  | "missing-token";

export interface VerdictTokenCheck {
  ok: boolean;
  reason: VerdictTokenDenyReason | null;
  claims: VerdictTokenClaims | null;
  /** True when this nonce was already used under the same key. */
  duplicate: boolean;
}

/** Replay store. Persist this across restarts in production. */
export interface NonceStore {
  get(jti: string): { idempotencyKey: string; exp: number } | undefined;
  set(jti: string, entry: { idempotencyKey: string; exp: number }): void;
}

/** In-memory nonce store with expiry pruning. */
export class InMemoryNonceStore implements NonceStore {
  private readonly seen = new Map<
    string,
    { idempotencyKey: string; exp: number }
  >();

  get(jti: string): { idempotencyKey: string; exp: number } | undefined {
    return this.seen.get(jti);
  }

  set(jti: string, entry: { idempotencyKey: string; exp: number }): void {
    const nowSeconds = Math.floor(Date.now() / 1000);
    for (const [key, value] of this.seen) {
      if (value.exp < nowSeconds) this.seen.delete(key);
    }
    this.seen.set(jti, entry);
  }
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function base64UrlDecode(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function jsonPart(value: unknown): string {
  return base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)));
}

function randomNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

/** Input for building token claims from a Release Signal receipt. */
export interface VerdictTokenClaimsInput {
  amount: string;
  asset: string;
  network: string;
  payee: string;
  resource: string;
  issuer?: string;
  ttlSeconds?: number;
  nonce?: string;
  appealWaived?: boolean;
  /** Clock override in epoch milliseconds. For tests. */
  now?: () => number;
}

/**
 * Build verdict token claims from a receipt. Throws unless the
 * verdict is a signed complete: reject, held, and unsigned
 * outcomes never mint a token.
 */
export function verdictTokenClaims(
  receipt: ReleaseSignal,
  input: VerdictTokenClaimsInput,
): VerdictTokenClaims {
  if (receipt.verdict !== "complete") {
    throw new Error(
      `verdict token requires a complete verdict, got ${receipt.verdict ?? "none"}`,
    );
  }
  if (!receipt.leaf || !receipt.signer) {
    throw new Error("verdict token requires a signed verdict (leaf and signer)");
  }
  if (!/^\d+$/.test(input.amount) || BigInt(input.amount) <= 0n) {
    throw new Error("amount must be a positive atomic-unit integer string");
  }
  for (const field of ["asset", "network", "payee", "resource"] as const) {
    if (!input[field]?.trim()) throw new Error(`${field} is required`);
  }
  const nowSeconds = Math.floor((input.now?.() ?? Date.now()) / 1000);
  const ttl = input.ttlSeconds ?? VERDICT_TOKEN_TTL_SECONDS;
  if (!Number.isFinite(ttl) || ttl <= 0 || ttl > 86400) {
    throw new Error("ttlSeconds must be between 1 and 86400");
  }
  return {
    iss: input.issuer ?? "thetribunl.com",
    sub: receipt.agreementId,
    jti: input.nonce ?? randomNonce(),
    iat: nowSeconds,
    exp: nowSeconds + ttl,
    verdict: "complete",
    agreementId: receipt.agreementId,
    idempotencyKey: receipt.idempotencyKey,
    checklistId: receipt.checklistId,
    checklistHash: receipt.checklistHash,
    deliverableHash: receipt.deliverableHash,
    leaf: receipt.leaf,
    signer: receipt.signer,
    verdictId: receipt.verdictId,
    jobId: receipt.jobId,
    amount: BigInt(input.amount).toString(),
    asset: input.asset,
    network: input.network,
    payee: input.payee,
    resource: input.resource,
    finality: receipt.finality,
    appealDeadline: receipt.appealDeadline,
    appealWaived: input.appealWaived ?? false,
  };
}

/** Injected token signer: sign the ASCII signing input. */
export type VerdictTokenSigner = (
  signingInput: string,
) => Promise<Uint8Array> | Uint8Array;

/** HS256 signer for shared-secret deployments. */
export function hs256Signer(secret: string): VerdictTokenSigner {
  return async (signingInput) => {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(signingInput),
    );
    return new Uint8Array(sig);
  };
}

/** ES256 signer from a WebCrypto P-256 private key. */
export function es256Signer(privateKey: CryptoKey): VerdictTokenSigner {
  return async (signingInput) => {
    const sig = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      privateKey,
      new TextEncoder().encode(signingInput),
    );
    return new Uint8Array(sig);
  };
}

/** Mint a verdict token with an injected signer. */
export async function mintVerdictToken(
  claims: VerdictTokenClaims,
  options: { kid: string; alg: VerdictTokenAlg; sign: VerdictTokenSigner },
): Promise<string> {
  const header = {
    alg: options.alg,
    kid: options.kid,
    typ: "tribunl-verdict-token",
    v: 1,
  };
  const signingInput = `tvt1.${jsonPart(header)}.${jsonPart(claims)}`;
  const signature = await options.sign(signingInput);
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

async function verifySignature(
  alg: VerdictTokenAlg,
  key: VerdictTokenKey,
  signingInput: string,
  signature: Uint8Array,
): Promise<boolean> {
  try {
    if (alg === "HS256" && key.alg === "HS256") {
      const expected = await hs256Signer(key.secret)(signingInput);
      if (expected.length !== signature.length) return false;
      let diff = 0;
      for (let i = 0; i < expected.length; i++) {
        diff |= (expected[i] ?? 0) ^ (signature[i] ?? 0);
      }
      return diff === 0;
    }
    if (alg === "ES256" && key.alg === "ES256") {
      const publicKey = await crypto.subtle.importKey(
        "jwk",
        key.publicKeyJwk,
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"],
      );
      return await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        publicKey,
        signature,
        new TextEncoder().encode(signingInput),
      );
    }
    return false;
  } catch {
    return false;
  }
}

function bindingMatches(
  claims: VerdictTokenClaims,
  expected: VerdictTokenBinding,
): boolean {
  const eq = (a: string | null, b: string | undefined) =>
    b === undefined || (a !== null && a.toLowerCase() === b.toLowerCase());
  if (!eq(claims.agreementId, expected.agreementId)) return false;
  if (!eq(claims.checklistId, expected.checklistId)) return false;
  if (!eq(claims.checklistHash, expected.checklistHash)) return false;
  if (!eq(claims.deliverableHash, expected.deliverableHash)) return false;
  if (!eq(claims.asset, expected.asset)) return false;
  if (!eq(claims.network, expected.network)) return false;
  if (!eq(claims.payee, expected.payee)) return false;
  if (expected.resource !== undefined && claims.resource !== expected.resource) {
    return false;
  }
  if (expected.amount !== undefined) {
    if (!/^\d+$/.test(expected.amount)) return false;
    if (BigInt(claims.amount) !== BigInt(expected.amount)) return false;
  }
  return true;
}

export interface VerifyVerdictTokenOptions {
  keys: Record<string, VerdictTokenKey>;
  expected?: VerdictTokenBinding;
  /**
   * Default true: a complete verdict still inside its appeal
   * window (finality appeal-window, deadline not passed, no
   * waiver) is denied as pending-finality. Set false only when
   * the agreement chose immediate release knowingly.
   */
  requireFinal?: boolean;
  /** Replay store. Without one, replay is not checked. */
  nonceStore?: NonceStore;
  /** Idempotency key of this request, for safe-duplicate checks. */
  idempotencyKey?: string;
  /** Clock override in epoch milliseconds. For tests. */
  now?: () => number;
}

const deny = (
  reason: VerdictTokenDenyReason,
  claims: VerdictTokenClaims | null = null,
): VerdictTokenCheck => ({ ok: false, reason, claims, duplicate: false });

/**
 * Verify a verdict token. Fails closed: any problem denies.
 * Checks, in order: shape, key, signature, verdict, expiry,
 * binding, finality, replay.
 */
export async function verifyVerdictToken(
  token: string | null | undefined,
  options: VerifyVerdictTokenOptions,
): Promise<VerdictTokenCheck> {
  if (!token?.trim()) return deny("missing-token");
  const parts = token.trim().split(".");
  if (parts.length !== 4 || parts[0] !== "tvt1") return deny("malformed-token");
  let header: { alg?: unknown; kid?: unknown; typ?: unknown; v?: unknown };
  let claims: VerdictTokenClaims;
  let signature: Uint8Array;
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[1] ?? "")));
    claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[2] ?? "")));
    signature = base64UrlDecode(parts[3] ?? "");
  } catch {
    return deny("malformed-token");
  }
  if (
    header.typ !== "tribunl-verdict-token" ||
    header.v !== 1 ||
    (header.alg !== "ES256" && header.alg !== "HS256") ||
    typeof header.kid !== "string" ||
    typeof claims !== "object" ||
    claims === null ||
    typeof claims.jti !== "string" ||
    typeof claims.exp !== "number" ||
    typeof claims.iat !== "number"
  ) {
    return deny("malformed-token");
  }
  const key = options.keys[header.kid];
  if (!key || key.alg !== header.alg) return deny("unknown-key", claims);
  const signingInput = parts.slice(0, 3).join(".");
  if (!(await verifySignature(header.alg, key, signingInput, signature))) {
    return deny("bad-signature", claims);
  }
  if (claims.verdict !== "complete" || !claims.leaf || !claims.signer) {
    return deny("verdict-not-complete", claims);
  }
  const nowSeconds = Math.floor((options.now?.() ?? Date.now()) / 1000);
  if (claims.exp <= nowSeconds) return deny("expired-token", claims);
  if (claims.iat > nowSeconds + 300) return deny("token-not-yet-valid", claims);
  if (options.expected && !bindingMatches(claims, options.expected)) {
    return deny("binding-mismatch", claims);
  }
  if (options.requireFinal !== false && claims.finality !== "immediate") {
    const deadline = claims.appealDeadline
      ? Date.parse(claims.appealDeadline)
      : NaN;
    const final =
      claims.appealWaived ||
      (Number.isFinite(deadline) && deadline <= nowSeconds * 1000);
    if (!final) return deny("pending-finality", claims);
  }
  if (options.nonceStore) {
    const prior = options.nonceStore.get(claims.jti);
    if (prior) {
      const sameKey =
        options.idempotencyKey !== undefined &&
        prior.idempotencyKey === options.idempotencyKey;
      if (!sameKey) return deny("replay", claims);
      return { ok: true, reason: null, claims, duplicate: true };
    }
    options.nonceStore.set(claims.jti, {
      idempotencyKey: options.idempotencyKey ?? claims.idempotencyKey,
      exp: claims.exp,
    });
  }
  return { ok: true, reason: null, claims, duplicate: false };
}

/**
 * Seller gate: build a checker for request headers. Serve or
 * release only when the returned check is ok.
 */
export function verdictTokenGate(options: VerifyVerdictTokenOptions) {
  return async (
    headers: Record<string, string | string[] | undefined> | Headers,
    requestIdempotencyKey?: string,
  ): Promise<VerdictTokenCheck> => {
    const raw =
      typeof (headers as Headers).get === "function"
        ? (headers as Headers).get(VERDICT_TOKEN_HEADER)
        : (headers as Record<string, string | string[] | undefined>)[
            VERDICT_TOKEN_HEADER
          ];
    const token = Array.isArray(raw) ? raw[0] : raw;
    const merged: VerifyVerdictTokenOptions = { ...options };
    const key = requestIdempotencyKey ?? options.idempotencyKey;
    if (key !== undefined) merged.idempotencyKey = key;
    return verifyVerdictToken(token, merged);
  };
}

/** One x402 payment option from a 402 challenge. */
export interface X402Accept {
  scheme?: string;
  network?: string;
  amount?: string;
  maxAmountRequired?: string;
  asset?: string;
  payTo?: string;
  resource?: string;
  [key: string]: unknown;
}

export interface PayOnCompleteX402Input
  extends Omit<PayOnCompleteInput, "release" | "rail"> {
  /** Seller endpoint that answers 402, then serves on payment. */
  sellerUrl: string;
  /** Atomic units the agreement allows. The challenge must match. */
  amount: string;
  asset: string;
  network: string;
  /** Seller address the payment must go to. Challenge must match. */
  payee: string;
  /**
   * Sign the x402 payment with your own wallet and return the
   * PAYMENT-SIGNATURE header value. The SDK never signs payments
   * and never sees a wallet key.
   */
  signPayment: (challenge: {
    accept: X402Accept;
    sellerUrl: string;
    idempotencyKey: string;
    receipt: ReleaseSignal;
  }) => Promise<string> | string;
  /**
   * Provide the verdict token for the receipt: fetch it from the
   * issuer, or mint it with your own signer via mintVerdictToken.
   * Called only on a final complete verdict.
   */
  verdictToken: (receipt: ReleaseSignal) => Promise<string> | string;
  /** Fetch override. For tests and custom transports. */
  fetchImpl?: X402Fetch;
}

/** Minimal fetch shape the buyer helper needs. */
export type X402Fetch = (
  url: string,
  init?: { method?: string; headers?: Record<string, string> },
) => Promise<Response>;

export interface X402ReleaseResult {
  status: number;
  paymentResponse: string | null;
  body: string;
}

function parseChallenge(response: Response, bodyText: string): X402Accept[] {
  const header =
    response.headers.get("payment-required") ??
    response.headers.get("x-payment-required");
  const candidates: unknown[] = [];
  if (header) {
    try {
      candidates.push(
        JSON.parse(new TextDecoder().decode(base64UrlDecode(header.trim()))),
      );
    } catch {
      /* fall through to body */
    }
  }
  if (bodyText) {
    try {
      candidates.push(JSON.parse(bodyText));
    } catch {
      /* no challenge */
    }
  }
  for (const candidate of candidates) {
    const accepts = (candidate as { accepts?: unknown })?.accepts;
    if (Array.isArray(accepts)) return accepts as X402Accept[];
  }
  return [];
}

function acceptMatches(
  accept: X402Accept,
  input: PayOnCompleteX402Input,
): boolean {
  const amount = accept.amount ?? accept.maxAmountRequired;
  return (
    typeof amount === "string" &&
    /^\d+$/.test(amount) &&
    BigInt(amount) === BigInt(input.amount) &&
    typeof accept.asset === "string" &&
    accept.asset.toLowerCase() === input.asset.toLowerCase() &&
    typeof accept.network === "string" &&
    accept.network.toLowerCase() === input.network.toLowerCase() &&
    typeof accept.payTo === "string" &&
    accept.payTo.toLowerCase() === input.payee.toLowerCase()
  );
}

/**
 * Buyer helper: judge the delivered work, and only on a final
 * complete verdict pay the seller endpoint over x402 with the
 * verdict token attached. Reject, error, timeout, unsigned, and
 * pending-finality send no payment. The 402 challenge must match
 * the agreed amount, asset, network, and payee exactly, or the
 * release fails closed and nothing is signed.
 */
export async function payOnCompleteX402(
  client: TribunlClient,
  input: PayOnCompleteX402Input,
): Promise<PayOnCompleteResult> {
  if (!input.sellerUrl?.trim()) throw new Error("sellerUrl is required");
  if (!/^\d+$/.test(input.amount) || BigInt(input.amount) <= 0n) {
    throw new Error("amount must be a positive atomic-unit integer string");
  }
  for (const field of ["asset", "network", "payee"] as const) {
    if (!input[field]?.trim()) throw new Error(`${field} is required`);
  }
  if (typeof input.signPayment !== "function") {
    throw new Error("signPayment is required: your wallet signs, the SDK never does");
  }
  if (typeof input.verdictToken !== "function") {
    throw new Error("verdictToken provider is required");
  }
  const fetchImpl = input.fetchImpl ?? (globalThis as { fetch?: X402Fetch }).fetch;
  if (!fetchImpl) throw new Error("no global fetch in this runtime: pass fetchImpl");
  const { sellerUrl, amount, asset, network, payee, signPayment, verdictToken, fetchImpl: _ignored, ...rest } = input;
  return client.payOnComplete({
    ...rest,
    rail: "x402",
    seller: rest.seller ?? payee,
    release: async (context): Promise<X402ReleaseResult> => {
      const probe = await fetchImpl(sellerUrl, { method: "GET" });
      const probeBody = await probe.text();
      if (probe.status !== 402) {
        throw new Error(
          `seller endpoint answered ${probe.status}, expected an x402 402 challenge; no payment signed`,
        );
      }
      const accepts = parseChallenge(probe, probeBody);
      const accept = accepts.find((candidate) => acceptMatches(candidate, input));
      if (!accept) {
        throw new Error(
          "x402 challenge does not match the agreed amount, asset, network, and payee; no payment signed",
        );
      }
      const token = await verdictToken(context.receipt);
      if (!token?.trim()) {
        throw new Error("verdict token provider returned no token; no payment signed");
      }
      const paymentSignature = await signPayment({
        accept,
        sellerUrl,
        idempotencyKey: context.idempotencyKey,
        receipt: context.receipt,
      });
      if (!paymentSignature?.trim()) {
        throw new Error("signPayment returned no payment header; nothing sent");
      }
      const paid = await fetchImpl(sellerUrl, {
        method: "GET",
        headers: {
          "PAYMENT-SIGNATURE": paymentSignature,
          [VERDICT_TOKEN_HEADER]: token,
          "Idempotency-Key": context.idempotencyKey,
        },
      });
      const body = await paid.text();
      if (paid.status < 200 || paid.status >= 300) {
        throw new Error(
          `seller endpoint answered ${paid.status} after payment; check the rail with idempotency key ${context.idempotencyKey} before retrying`,
        );
      }
      return {
        status: paid.status,
        paymentResponse:
          paid.headers.get("payment-response") ??
          paid.headers.get("x-payment-response"),
        body,
      };
    },
  });
}
