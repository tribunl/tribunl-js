import { RegistryConfigError, TribunlError } from "./errors.js";
import { defaultFetch, httpRequest, isRecord } from "./http.js";
import { bytesToHex, hexToBytes, keccak256, utf8Bytes } from "./keccak.js";
import type { EvidenceBundle, FetchLike, Verdict } from "./types.js";

// VerdictRegistry config, explicit. The mainnet registry (Base,
// chain 8453) and the Sepolia registry (chain 84532) live at the
// same address. Epochs are UTC calendar days as YYYYMMDD numbers.
// Epoch 20261214 (Dec 14, 2026) is the cutover: from that epoch the
// mainnet registry is authoritative, before it the Sepolia registry
// is authoritative. These addresses are never derived or guessed: an
// explicitly passed empty or malformed registry address raises
// RegistryConfigError instead of silently substituting another one.
export const VERDICT_REGISTRY_MAINNET = "0xf792f591fDB9020919F003724587e10Fa175CceE";
export const VERDICT_REGISTRY_SEPOLIA = "0xf792f591fDB9020919F003724587e10Fa175CceE";
export const BASE_MAINNET_CHAIN_ID = 8453;
export const BASE_SEPOLIA_CHAIN_ID = 84532;
export const REGISTRY_CUTOVER_EPOCH = 20261214;
export const DEFAULT_MAINNET_RPC_URL = "https://base-rpc.publicnode.com";
export const DEFAULT_SEPOLIA_RPC_URL = "https://base-sepolia-rpc.publicnode.com";

const ZERO_HASH = "0x" + "00".repeat(32);

// --- leaf v1 ---------------------------------------------------------

function u256(n: bigint): Uint8Array {
  if (n < 0n || n >= 1n << 256n) {
    throw new TribunlError(`value ${n} does not fit in uint256`);
  }
  const out = new Uint8Array(32);
  let rest = n;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function coerceJobId(jobId: number | bigint): bigint {
  if (typeof jobId === "bigint") return jobId;
  // The data artifact travels through a protobuf Struct, whose
  // numbers are doubles: a job id arrives as 9000000011.0. A
  // non-integral value would silently truncate, so it raises.
  if (!Number.isInteger(jobId)) {
    throw new TribunlError(`jobId ${jobId} is not an integer`);
  }
  return BigInt(jobId);
}

/**
 * Leaf v1 hash: keccak256(abi.encode(jobId uint256, verdict string,
 * evidenceHash bytes32, evaluator address, judgedAtUnix uint256)).
 * Pinned encoding, identical to the Python SDK: verdict string at
 * offset 160, length word, one data word. Preimage is 224 bytes for
 * verdict strings up to 32 bytes. Returns a 0x hex string.
 */
export function leafHash(
  jobId: number | bigint,
  verdict: string,
  evidenceHash: string,
  evaluator: string,
  judgedAtUnix: number | bigint,
): string {
  const verdictBytes = utf8Bytes(verdict);
  const tailPadding = (32 - (verdictBytes.length % 32)) % 32;
  const tail = concat([
    u256(BigInt(verdictBytes.length)),
    verdictBytes,
    new Uint8Array(tailPadding),
  ]);
  const evidence = hexToBytes(evidenceHash);
  if (evidence.length !== 32) {
    throw new TribunlError("evidenceHash must be 32 bytes of hex");
  }
  const evaluatorBytes = hexToBytes(evaluator);
  if (evaluatorBytes.length !== 20) {
    throw new TribunlError("evaluator must be a 20 byte address");
  }
  const preimage = concat([
    u256(coerceJobId(jobId)),
    u256(160n),
    evidence,
    concat([new Uint8Array(12), evaluatorBytes]),
    u256(typeof judgedAtUnix === "bigint" ? judgedAtUnix : BigInt(judgedAtUnix)),
    tail,
  ]);
  return "0x" + bytesToHex(keccak256(preimage));
}

function judgedAtUnix(judgedAt: string): number {
  const ms = Date.parse(judgedAt);
  if (Number.isNaN(ms)) {
    throw new TribunlError(`judgedAt ${JSON.stringify(judgedAt)} is not a readable timestamp`);
  }
  return Math.floor(ms / 1000);
}

/** Recompute the leaf for a finished evidence bundle. Offline. */
export function leafForBundle(bundle: EvidenceBundle): string {
  if (!isRecord(bundle)) {
    throw new TribunlError("evidence bundle must be an object");
  }
  const { jobId, verdict, evidenceHash, evaluator, judgedAt } = bundle;
  if (typeof jobId !== "number" || typeof verdict !== "string" ||
      typeof evidenceHash !== "string" || typeof evaluator !== "string" ||
      typeof judgedAt !== "string") {
    throw new TribunlError(
      "evidence bundle is missing a leaf field: need jobId, verdict, evidenceHash, evaluator, and judgedAt",
    );
  }
  return leafHash(jobId, verdict, evidenceHash, evaluator, judgedAtUnix(judgedAt));
}

export interface VerifyLeafResult {
  valid: boolean;
  computedLeaf: string;
  expectedLeaf: string | null;
}

/**
 * Recompute a bundle's leaf and compare it with the reported leaf.
 * Pass expectedLeaf, or a verdict object carrying one. With no
 * expected leaf, valid reports only that the bundle recomputes.
 */
export function verifyLeaf(
  bundle: EvidenceBundle,
  expectedLeaf?: string | null,
): VerifyLeafResult {
  const computedLeaf = leafForBundle(bundle);
  const expected = expectedLeaf ? expectedLeaf.toLowerCase() : null;
  return {
    valid: expected === null || computedLeaf === expected,
    computedLeaf,
    expectedLeaf: expected,
  };
}

// --- Merkle tree -------------------------------------------------------

function leafBytes(leaf: string): Uint8Array {
  const bytes = hexToBytes(leaf);
  if (bytes.length !== 32) {
    throw new TribunlError(`leaf ${JSON.stringify(leaf)} must be 32 bytes of hex`);
  }
  return bytes;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length; i++) {
    const diff = (a[i] as number) - (b[i] as number);
    if (diff !== 0) return diff;
  }
  return 0;
}

function parentHash(a: Uint8Array, b: Uint8Array): Uint8Array {
  const [low, high] = compareBytes(a, b) <= 0 ? [a, b] : [b, a];
  return keccak256(concat([low, high]));
}

function nextLevel(level: Uint8Array[]): Uint8Array[] {
  const next: Uint8Array[] = [];
  for (let i = 0; i < level.length; i += 2) {
    const left = level[i] as Uint8Array;
    const right = level[i + 1];
    next.push(right ? parentHash(left, right) : left);
  }
  return next;
}

/**
 * Epoch root over leaf v1 hashes. Tree rules, pinned by the live
 * feed vectors: leaves sorted ascending as byte strings, duplicate
 * leaves kept as separate positions, parent is
 * keccak256(min || max) sorted pair, an odd node is promoted
 * unchanged to the next level. One leaf is its own root.
 */
export function merkleRoot(leaves: string[]): string {
  if (leaves.length === 0) {
    throw new TribunlError("merkleRoot needs at least one leaf");
  }
  let level = leaves.map(leafBytes).sort(compareBytes);
  while (level.length > 1) level = nextLevel(level);
  return "0x" + bytesToHex(level[0] as Uint8Array);
}

/**
 * Inclusion proof for one leaf in the epoch tree: sibling hashes as
 * 0x strings, bottom level first. Levels where the node is the odd
 * promoted node contribute no sibling.
 */
export function merkleProof(leaves: string[], leaf: string): string[] {
  const target = leafBytes(leaf);
  let level = leaves.map(leafBytes).sort(compareBytes);
  let index = level.findIndex((entry) => compareBytes(entry, target) === 0);
  if (index < 0) {
    throw new TribunlError("leaf is not in the leaf set");
  }
  const proof: string[] = [];
  while (level.length > 1) {
    const sibling = index % 2 === 0 ? index + 1 : index - 1;
    if (sibling < level.length) {
      proof.push("0x" + bytesToHex(level[sibling] as Uint8Array));
    }
    level = nextLevel(level);
    index = Math.floor(index / 2);
  }
  return proof;
}

/** One proof step: a sibling hash, or a positioned sibling. */
export type MerkleProofEntry = string | { hash: string; side: "left" | "right" };

/**
 * Fold a proof to a root. A plain sibling hash uses the sorted-pair
 * rule (the Tribunl epoch tree). A sibling given as
 * { hash, side } uses ordered pairing, left || right, for issuers
 * whose tree is positional. Malformed input is false, never a throw.
 */
export function verifyMerkleProof(
  leaf: string,
  proof: MerkleProofEntry[],
  root: string,
): boolean {
  try {
    let current = leafBytes(leaf);
    for (const entry of proof) {
      if (typeof entry === "object" && entry !== null) {
        const sibling = leafBytes(entry.hash);
        if (entry.side !== "left" && entry.side !== "right") return false;
        current = keccak256(
          entry.side === "left" ? concat([sibling, current]) : concat([current, sibling]),
        );
      } else {
        current = parentHash(current, leafBytes(entry));
      }
    }
    return "0x" + bytesToHex(current) === root.trim().toLowerCase();
  } catch {
    return false;
  }
}

// --- VerdictRegistry reads ---------------------------------------------
// getRoot(uint32 epochId) returns the epoch Merkle root, or zero when
// nothing was published for that epoch. Epochs are UTC days as
// YYYYMMDD. From REGISTRY_CUTOVER_EPOCH the mainnet registry is
// authoritative and Sepolia is never substituted for it. Before the
// cutover the Sepolia registry is authoritative: mainnet is still
// read first, then Sepolia, and a Sepolia root wins over any mainnet
// root for the same pre-cutover epoch.

export interface RegistryOptions {
  fetch?: FetchLike;
  /** Per-request timeout in milliseconds. Default 10000. */
  timeoutMs?: number;
  mainnetRegistry?: string;
  sepoliaRegistry?: string;
  mainnetRpcUrl?: string;
  sepoliaRpcUrl?: string;
}

export interface RegistryRootResult {
  epoch: number;
  /** Chosen root, or null when unpublished or unreadable. */
  registryRoot: string | null;
  registrySource: "mainnet" | "sepolia" | null;
  registryChainId: number | null;
  registryAddress: string | null;
  /** The chosen or consulted registry is authoritative for this epoch. */
  registryAuthoritative: boolean;
  /** True published, false authoritative registry holds no root, null read failed. */
  rootPublished: boolean | null;
  mainnetRoot: string | null;
  sepoliaRoot: string | null;
  registryErrors: Record<string, string>;
}

interface RegistryConfig {
  name: "mainnet" | "sepolia";
  chainId: number;
  registry: string;
  rpcUrl: string;
}

function validateRegistryAddress(value: string, name: string): string {
  const clean = typeof value === "string" ? value.trim() : "";
  if (!/^0x[0-9a-fA-F]{40}$/.test(clean) || /^0x0+$/.test(clean)) {
    throw new RegistryConfigError(
      `${name} registry address is not explicitly configured as a nonzero 0x address, got ${JSON.stringify(value)}; refusing to guess a VerdictRegistry address`,
    );
  }
  return clean;
}

function validateRpcUrl(value: string, name: string): string {
  const clean = typeof value === "string" ? value.trim() : "";
  if (!/^https?:\/\/\S+$/.test(clean)) {
    throw new RegistryConfigError(
      `${name} RPC URL is not explicitly configured as an http(s) URL, got ${JSON.stringify(value)}; refusing to guess`,
    );
  }
  return clean;
}

function registryConfigs(options: RegistryOptions): [RegistryConfig, RegistryConfig] {
  return [
    {
      name: "mainnet",
      chainId: BASE_MAINNET_CHAIN_ID,
      registry: validateRegistryAddress(
        options.mainnetRegistry ?? VERDICT_REGISTRY_MAINNET,
        "mainnet",
      ),
      rpcUrl: validateRpcUrl(options.mainnetRpcUrl ?? DEFAULT_MAINNET_RPC_URL, "mainnet"),
    },
    {
      name: "sepolia",
      chainId: BASE_SEPOLIA_CHAIN_ID,
      registry: validateRegistryAddress(
        options.sepoliaRegistry ?? VERDICT_REGISTRY_SEPOLIA,
        "sepolia",
      ),
      rpcUrl: validateRpcUrl(options.sepoliaRpcUrl ?? DEFAULT_SEPOLIA_RPC_URL, "sepolia"),
    },
  ];
}

class RegistryReadError extends Error {}

async function rpcCall(
  fetchImpl: FetchLike,
  timeoutMs: number,
  config: RegistryConfig,
  method: string,
  params: unknown[],
): Promise<unknown> {
  let result: { status: number; json: unknown };
  try {
    result = await httpRequest(
      fetchImpl,
      config.rpcUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      },
      timeoutMs,
    );
  } catch (error) {
    throw new RegistryReadError(
      `${method} failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!isRecord(result.json) || !("result" in result.json)) {
    throw new RegistryReadError(`${method} returned no result`);
  }
  return result.json["result"];
}

async function registryGetRoot(
  fetchImpl: FetchLike,
  timeoutMs: number,
  config: RegistryConfig,
  epoch: number,
): Promise<string> {
  // The RPC chain id is checked first, so a root is never read from
  // the wrong chain.
  const chain = await rpcCall(fetchImpl, timeoutMs, config, "eth_chainId", []);
  const chainId = typeof chain === "string" ? parseInt(chain, 16) : NaN;
  if (chainId !== config.chainId) {
    throw new RegistryReadError(
      `RPC chain id ${String(chain)} is not the expected ${config.name} chain ${config.chainId}; refusing to read a root from the wrong chain`,
    );
  }
  const selector = bytesToHex(keccak256(utf8Bytes("getRoot(uint32)")).slice(0, 4));
  const data = "0x" + selector + bytesToHex(u256(BigInt(epoch)));
  const result = await rpcCall(fetchImpl, timeoutMs, config, "eth_call", [
    { to: config.registry, data },
    "latest",
  ]);
  if (typeof result !== "string" || result.length < 66 || !/^0x[0-9a-fA-F]+$/.test(result)) {
    throw new RegistryReadError(`getRoot(${epoch}) returned ${JSON.stringify(result)}`);
  }
  return "0x" + result.slice(-64).toLowerCase();
}

/** Epoch id (YYYYMMDD) for a judgedAt timestamp, or null. Never guesses. */
export function epochIdForJudgedAt(judgedAt: unknown): number | null {
  if (typeof judgedAt !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(judgedAt);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return year * 10000 + month * 100 + day;
}

/**
 * Read one epoch root, mainnet registry first. Epochs from the
 * cutover on are read from mainnet only. Pre-cutover epochs fall
 * back to Sepolia, which is authoritative for them, so a Sepolia
 * root wins over a mainnet root for the same epoch; a mainnet-only
 * root is still reported, marked not authoritative.
 *
 * Throws RegistryConfigError when an explicitly passed registry
 * address or RPC URL is empty or malformed. RPC failures are
 * reported in registryErrors, never thrown.
 */
export async function registryRootForEpoch(
  epoch: number,
  options: RegistryOptions = {},
): Promise<RegistryRootResult> {
  const [mainnet, sepolia] = registryConfigs(options);
  const fetchImpl = options.fetch ?? defaultFetch();
  const timeoutMs = options.timeoutMs ?? 10000;
  const result: RegistryRootResult = {
    epoch,
    registryRoot: null,
    registrySource: null,
    registryChainId: null,
    registryAddress: null,
    registryAuthoritative: false,
    rootPublished: null,
    mainnetRoot: null,
    sepoliaRoot: null,
    registryErrors: {},
  };
  if (!Number.isInteger(epoch)) {
    result.registryErrors["epoch"] =
      `epoch ${JSON.stringify(epoch)} is not a YYYYMMDD integer; refusing to guess`;
    return result;
  }
  const read = async (config: RegistryConfig): Promise<[string | null, boolean]> => {
    try {
      const root = await registryGetRoot(fetchImpl, timeoutMs, config, epoch);
      return [root === ZERO_HASH ? null : root, true];
    } catch (error) {
      result.registryErrors[config.name] =
        error instanceof Error ? error.message : String(error);
      return [null, false];
    }
  };
  const choose = (
    config: RegistryConfig,
    root: string | null,
    authoritative: boolean,
    published: boolean | null,
  ): void => {
    result.registryRoot = root;
    result.registrySource = config.name;
    result.registryChainId = config.chainId;
    result.registryAddress = config.registry;
    result.registryAuthoritative = authoritative;
    result.rootPublished = published;
  };

  const [mainnetRoot, mainnetOk] = await read(mainnet);
  result.mainnetRoot = mainnetRoot;
  if (epoch >= REGISTRY_CUTOVER_EPOCH) {
    choose(mainnet, mainnetRoot, true, mainnetRoot ? true : mainnetOk ? false : null);
    return result;
  }
  const [sepoliaRoot, sepoliaOk] = await read(sepolia);
  result.sepoliaRoot = sepoliaRoot;
  if (sepoliaRoot) choose(sepolia, sepoliaRoot, true, true);
  else if (mainnetRoot) choose(mainnet, mainnetRoot, false, true);
  else if (sepoliaOk) choose(sepolia, null, true, false);
  else if (mainnetOk) choose(mainnet, null, false, null);
  return result;
}

// --- verifyVerdict -------------------------------------------------------

export interface VerifyVerdictOptions extends RegistryOptions {
  /** Merkle inclusion proof for the leaf, sibling hashes bottom first. */
  proof?: MerkleProofEntry[];
  /** Read the epoch root from the VerdictRegistry. Default true. */
  checkRegistry?: boolean;
  /** Epoch override (YYYYMMDD). Defaults to the judgedAt day. */
  epoch?: number;
}

export interface VerifyVerdictResult {
  /**
   * Leaf recomputes to the reported leaf, and a supplied proof (when
   * a registry root is available to check it against) folds to that
   * root. Registry availability alone never changes valid: roots
   * publish after judging, so an unpublished root is not a failure.
   */
  valid: boolean;
  leafMatches: boolean;
  computedLeaf: string;
  reportedLeaf: string | null;
  epoch: number | null;
  registry: RegistryRootResult | null;
  /** True or false when a proof was checked, null when it was not. */
  proofValid: boolean | null;
  notes: string[];
}

/**
 * Verify a verdict's leaf and, when a proof is supplied, its place
 * in the published epoch root. Accepts a Verdict from evaluate(), or
 * a plain object with leaf and evidenceBundle fields (the verdict
 * data artifact shape). The leaf check is offline. The registry
 * check reads getRoot(epoch) on Base mainnet (8453), with Base
 * Sepolia fallback for epochs before 20261214.
 *
 * Scope note: this checks the leaf, the Merkle proof, and the
 * registry root. It does not recompute the evidence hash or check
 * issuer signatures. The Python SDK's verify_verdict() is the full
 * TVF v0.1 reference verifier for those steps.
 */
export async function verifyVerdict(
  verdict: Verdict | { leaf?: string | null; evidenceBundle: EvidenceBundle },
  options: VerifyVerdictOptions = {},
): Promise<VerifyVerdictResult> {
  if (!isRecord(verdict) || !isRecord(verdict.evidenceBundle)) {
    throw new TribunlError(
      "verifyVerdict needs a verdict object with an evidenceBundle",
    );
  }
  const bundle = verdict.evidenceBundle;
  const reportedLeaf =
    typeof verdict.leaf === "string" ? verdict.leaf.toLowerCase() : null;
  const { valid: leafMatches, computedLeaf } = verifyLeaf(bundle, reportedLeaf);
  const notes: string[] = [];
  if (reportedLeaf === null) {
    notes.push("no reported leaf supplied; leafMatches only reports that the bundle recomputes");
  }
  const anchorEpoch =
    isRecord(bundle["anchor"]) && Number.isInteger(bundle["anchor"]["epochId"])
      ? (bundle["anchor"]["epochId"] as number)
      : null;
  const epoch = options.epoch ?? anchorEpoch ?? epochIdForJudgedAt(bundle.judgedAt);

  let registry: RegistryRootResult | null = null;
  let proofValid: boolean | null = null;
  if (options.checkRegistry !== false) {
    if (epoch === null) {
      notes.push("no epoch could be read from judgedAt; registry check skipped");
    } else {
      registry = await registryRootForEpoch(epoch, options);
      if (!registry.registryRoot) {
        notes.push(
          registry.rootPublished === false
            ? `no root published for epoch ${epoch} yet; roots publish after judging`
            : `registry root for epoch ${epoch} could not be read`,
        );
      }
    }
  }
  if (options.proof !== undefined) {
    if (registry?.registryRoot) {
      proofValid = verifyMerkleProof(computedLeaf, options.proof, registry.registryRoot);
      if (!proofValid) notes.push("Merkle proof does not fold to the registry root");
    } else {
      notes.push("proof supplied but no registry root available to check it against");
    }
  }
  return {
    valid: leafMatches && proofValid !== false,
    leafMatches,
    computedLeaf,
    reportedLeaf,
    epoch,
    registry,
    proofValid,
    notes,
  };
}
