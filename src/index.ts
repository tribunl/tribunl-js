/**
 * Tribunl JavaScript and TypeScript client.
 *
 * Tribunl is an independent evaluator: it judges delivered work
 * against a published checklist (a rubric) and returns a complete
 * or reject verdict with an evidence bundle and a leaf hash that
 * anyone can verify. The verification layer for AI: verification, not
 * permission.
 *
 * Quick start:
 *
 *   import { TribunlClient } from "@tribunl/sdk";
 *
 *   const client = new TribunlClient(); // key from TRIBUNL_API_KEY
 *   const result = await client.evaluate({
 *     brief: "Check this research note against its sources.",
 *     deliverable: "...the delivered work...",
 *     sources: [{ id: "S1", url: "https://example.com/source" }],
 *     jobValueUsd: 100,
 *   });
 *   if (result.kind === "verdict") console.log(result.verdict, result.summary);
 *
 * Pricing: assertions $0.01, guard, spending, and check packs
 * $0.02, fast verdicts $0.25, core and retail verdicts $2, B2B
 * verdicts $25. Precedent search, reputation lookup, rubric reads,
 * and health are free and keyless. Trials are 5 free verdicts per
 * account, core and retail house checklists only, testnet, never
 * B2B and never marketplace checklists.
 */
import { TribunlClient } from "./client.js";
import type { TribunlClientOptions } from "./types.js";

export { TribunlClient, PaymentRequired, isPaymentRequired } from "./client.js";
export {
  DEFAULT_BASE_URL,
  JOB_TYPES,
  PRICES_USD,
  RUBRIC_TIER_PRICES_USD,
  CHECK_PACKS,
  MAX_BRIEF_CHARS,
  MAX_DELIVERABLE_CHARS,
  MAX_SOURCES,
  MAX_SOURCE_ID_CHARS,
  MAX_SOURCE_TEXT_CHARS,
  MAX_SOURCE_URL_CHARS,
  MAX_TOTAL_CHARS,
  MIN_JOB_VALUE_USD,
} from "./client.js";
export {
  TribunlError,
  AuthenticationError,
  RateLimitError,
  InputRequiredError,
  JudgingFailedError,
  TaskCanceledError,
  PollTimeoutError,
  RequestTimeoutError,
  RegistryConfigError,
  MicroPaymentRequiredError,
} from "./errors.js";
export { keccak256, keccak256Hex } from "./keccak.js";
export {
  payOnCompleteX402,
  verdictTokenClaims,
  mintVerdictToken,
  verifyVerdictToken,
  verdictTokenGate,
  hs256Signer,
  es256Signer,
  InMemoryNonceStore,
  VERDICT_TOKEN_HEADER,
  VERDICT_TOKEN_TTL_SECONDS,
} from "./x402.js";
export type {
  VerdictTokenAlg,
  VerdictTokenClaims,
  VerdictTokenClaimsInput,
  VerdictTokenBinding,
  VerdictTokenKey,
  VerdictTokenCheck,
  VerdictTokenDenyReason,
  VerdictTokenSigner,
  VerifyVerdictTokenOptions,
  NonceStore,
  X402Accept,
  X402Fetch,
  PayOnCompleteX402Input,
  X402ReleaseResult,
} from "./x402.js";
export { APPEAL_WINDOW_MS, HOUSE_CHECKLISTS } from "./pay-on-complete.js";
export {
  createAcpPayOnCompleteJob,
  submitAcpDeliverable,
  evaluateAcpJob,
  InMemoryAcpActionStore,
} from "./acp.js";
export type {
  AcpJudge,
  AcpSessionLike,
  AcpCreateJobParams,
  AcpAgreement,
  AcpRequirement,
  CreateAcpJobInput,
  CreateAcpJobResult,
  AcpJobSnapshot,
  AcpEvaluatorState,
  AcpEvaluatorResult,
  AcpActionStore,
  EvaluateAcpJobInput,
} from "./acp.js";
export type {
  PayOnCompleteFinality,
  PayOnCompleteInput,
  PayOnCompleteResult,
  PayOnCompleteState,
  ReleaseCallback,
  ReleaseContext,
  ReleaseSignal,
} from "./pay-on-complete.js";
export {
  leafHash,
  leafForBundle,
  verifyLeaf,
  merkleRoot,
  merkleProof,
  verifyMerkleProof,
  epochIdForJudgedAt,
  registryRootForEpoch,
  verifyVerdict,
  VERDICT_REGISTRY_MAINNET,
  VERDICT_REGISTRY_SEPOLIA,
  BASE_MAINNET_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID,
  REGISTRY_CUTOVER_EPOCH,
  DEFAULT_MAINNET_RPC_URL,
  DEFAULT_SEPOLIA_RPC_URL,
} from "./verify.js";
export type {
  RegistryOptions,
  RegistryRootResult,
  VerifyLeafResult,
  VerifyVerdictOptions,
  VerifyVerdictResult,
  MerkleProofEntry,
} from "./verify.js";
export type {
  JobType,
  Source,
  EvaluateInput,
  CheckResult,
  EvidenceBundle,
  Verdict,
  TaskState,
  PollOptions,
  MicroOptions,
  PrecedentParams,
  ListRubricsParams,
  CheckPackName,
  FetchLike,
  FetchResponseLike,
  TribunlClientOptions,
} from "./types.js";

/** Create a client. Same as new TribunlClient(options). */
export function createClient(options: TribunlClientOptions = {}): TribunlClient {
  return new TribunlClient(options);
}

export default TribunlClient;
