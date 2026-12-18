import assert from "node:assert/strict";
import test from "node:test";

import {
  RegistryConfigError,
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

const BUNDLE = {
  jobId: 9000000011,
  verdict: "complete",
  evidenceHash: "0x" + "11".repeat(32),
  evaluator: "0x2e00640fb3a1bef2a12dbe6c77a995178c782f43",
  judgedAt: "2026-01-01T00:00:00Z",
  checks: [{ id: "claims-cited", result: "pass" }],
};
// Computed by the Python SDK (tribunl 0.1.9) leaf_hash with
// judgedAtUnix 1767225600. The JS port must match byte for byte.
const BUNDLE_LEAF = "0x94b368198aef622ff3946f09170b654623acab7dd835e92a857ac89d240882a8";

test("keccak256 matches canonical vectors", () => {
  assert.equal(
    keccak256Hex(new Uint8Array(0)),
    "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
  );
  assert.equal(
    keccak256Hex("abc"),
    "0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45",
  );
  // Multi-block input (over the 136 byte rate), cross-checked
  // against the Python implementation.
  assert.equal(
    keccak256Hex(new Uint8Array(300).fill(0x61)),
    "0x5b7e0e47a96f32a88b4f14ca177982790807c40e1a105742ba0fc1babe1ef826",
  );
});

test("leaf v1 matches the Python SDK vector", () => {
  assert.equal(
    leafHash(9000000011, "complete", BUNDLE.evidenceHash, BUNDLE.evaluator, 1767225600),
    BUNDLE_LEAF,
  );
  assert.equal(leafForBundle(BUNDLE), BUNDLE_LEAF);
  assert.deepEqual(verifyLeaf(BUNDLE, BUNDLE_LEAF), {
    valid: true,
    computedLeaf: BUNDLE_LEAF,
    expectedLeaf: BUNDLE_LEAF,
  });
  assert.equal(verifyLeaf({ ...BUNDLE, verdict: "reject" }, BUNDLE_LEAF).valid, false);
});

test("merkle root and proof match the Python SDK vectors", () => {
  // Leaves are keccak256 of single bytes 0, 1, 2. Root and proof
  // computed by the Python SDK merkle_root and merkle_proof.
  const leaves = [
    "0xbc36789e7a1e281436464229828f817d6612f7b477d66591ff96a9e064bcc98a",
    "0x5fe7f977e71dba2ea1a68e21057beebb9be2ac30c6410aa38d4f3fbe41dcffd2",
    "0xf2ee15ea639b73fa3db9b34a245bdfa015c260c598b211bf05a1ecc4b3e3b4f2",
  ];
  const root = "0xd359d2743bb3a93ded4c902716931497ae3080f478c14e7af96344a92e9ddd51";
  assert.equal(merkleRoot(leaves), root);
  assert.equal(merkleRoot([leaves[0] as string]), leaves[0]);
  const proof = merkleProof(leaves, leaves[1] as string);
  assert.deepEqual(proof, [leaves[0], leaves[2]]);
  assert.ok(verifyMerkleProof(leaves[1] as string, proof, root));
  assert.equal(verifyMerkleProof(leaves[1] as string, [leaves[0] as string], root), false);
  assert.equal(verifyMerkleProof("not hex", proof, root), false);
});

/** Mock JSON-RPC: chain id and getRoot answer per RPC URL. */
function rpcFetch(config: Record<string, { chainId: number; root: string }>): {
  fetch: FetchLike;
  calls: { url: string; method: string; params: unknown }[];
} {
  const calls: { url: string; method: string; params: unknown }[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const body = JSON.parse(init?.body ?? "{}") as { method: string; params: unknown };
    calls.push({ url, method: body.method, params: body.params });
    const entry = config[url];
    if (!entry) throw new Error(`unexpected RPC url ${url}`);
    const result =
      body.method === "eth_chainId"
        ? "0x" + entry.chainId.toString(16)
        : entry.root;
    return { status: 200, text: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result }) };
  };
  return { fetch: fetchImpl, calls };
}

const MAINNET_RPC = "https://mainnet.example";
const SEPOLIA_RPC = "https://sepolia.example";
const ROOT_A = "0x" + "aa".repeat(32);
const ROOT_B = "0x" + "bb".repeat(32);
const ZERO = "0x" + "00".repeat(32);

test("registry reads mainnet only from the cutover epoch", async () => {
  const { fetch, calls } = rpcFetch({
    [MAINNET_RPC]: { chainId: 8453, root: ROOT_A },
    [SEPOLIA_RPC]: { chainId: 84532, root: ROOT_B },
  });
  const result = await registryRootForEpoch(20261218, {
    fetch,
    mainnetRpcUrl: MAINNET_RPC,
    sepoliaRpcUrl: SEPOLIA_RPC,
  });
  assert.equal(result.registryRoot, ROOT_A);
  assert.equal(result.registrySource, "mainnet");
  assert.equal(result.registryChainId, 8453);
  assert.equal(result.registryAuthoritative, true);
  assert.equal(result.rootPublished, true);
  assert.ok(calls.every((c) => c.url === MAINNET_RPC));
  // getRoot(uint32) selector plus the epoch word.
  const ethCall = calls.find((c) => c.method === "eth_call");
  const params = ethCall?.params as [{ to: string; data: string }, string];
  assert.equal(params[0].to, "0xf792f591fDB9020919F003724587e10Fa175CceE");
  assert.ok(params[0].data.startsWith("0x24b9e9a1"));
  assert.ok(params[0].data.endsWith((20261218).toString(16).padStart(64, "0")));
});

test("pre-cutover epochs fall back to Sepolia, which wins", async () => {
  const { fetch } = rpcFetch({
    [MAINNET_RPC]: { chainId: 8453, root: ROOT_A },
    [SEPOLIA_RPC]: { chainId: 84532, root: ROOT_B },
  });
  const result = await registryRootForEpoch(20261201, {
    fetch,
    mainnetRpcUrl: MAINNET_RPC,
    sepoliaRpcUrl: SEPOLIA_RPC,
  });
  assert.equal(result.registryRoot, ROOT_B);
  assert.equal(result.registrySource, "sepolia");
  assert.equal(result.mainnetRoot, ROOT_A);
  assert.equal(result.sepoliaRoot, ROOT_B);

  const unpublished = rpcFetch({
    [MAINNET_RPC]: { chainId: 8453, root: ZERO },
    [SEPOLIA_RPC]: { chainId: 84532, root: ZERO },
  });
  const empty = await registryRootForEpoch(20261201, {
    fetch: unpublished.fetch,
    mainnetRpcUrl: MAINNET_RPC,
    sepoliaRpcUrl: SEPOLIA_RPC,
  });
  assert.equal(empty.registryRoot, null);
  assert.equal(empty.rootPublished, false);
});

test("registry refuses the wrong chain and bad explicit config", async () => {
  const { fetch } = rpcFetch({
    [MAINNET_RPC]: { chainId: 1, root: ROOT_A },
    [SEPOLIA_RPC]: { chainId: 84532, root: ROOT_B },
  });
  const result = await registryRootForEpoch(20261218, {
    fetch,
    mainnetRpcUrl: MAINNET_RPC,
    sepoliaRpcUrl: SEPOLIA_RPC,
  });
  assert.equal(result.registryRoot, null);
  assert.equal(result.rootPublished, null);
  assert.match(result.registryErrors["mainnet"] ?? "", /wrong chain/);

  await assert.rejects(
    registryRootForEpoch(20261218, { fetch, mainnetRegistry: "0x1234" }),
    RegistryConfigError,
  );
  await assert.rejects(
    registryRootForEpoch(20261218, { fetch, mainnetRpcUrl: "" }),
    RegistryConfigError,
  );
});

test("verifyVerdict checks leaf, proof, and registry root together", async () => {
  // Epoch tree of the bundle leaf plus one sibling leaf.
  const sibling = "0x" + "22".repeat(32);
  const root = merkleRoot([BUNDLE_LEAF, sibling]);
  const proof = merkleProof([BUNDLE_LEAF, sibling], BUNDLE_LEAF);
  const { fetch } = rpcFetch({
    [MAINNET_RPC]: { chainId: 8453, root },
    [SEPOLIA_RPC]: { chainId: 84532, root: ZERO },
  });
  const verdict = { leaf: BUNDLE_LEAF, evidenceBundle: BUNDLE };
  // judgedAt 2026-01-01 is pre-cutover, so Sepolia would win. Pin
  // the epoch after the cutover to exercise the mainnet path.
  const good = await verifyVerdict(verdict, {
    fetch,
    mainnetRpcUrl: MAINNET_RPC,
    sepoliaRpcUrl: SEPOLIA_RPC,
    epoch: 20261218,
    proof,
  });
  assert.equal(good.valid, true);
  assert.equal(good.leafMatches, true);
  assert.equal(good.proofValid, true);
  assert.equal(good.registry?.registryRoot, root);

  const badProof = await verifyVerdict(verdict, {
    fetch,
    mainnetRpcUrl: MAINNET_RPC,
    sepoliaRpcUrl: SEPOLIA_RPC,
    epoch: 20261218,
    proof: ["0x" + "33".repeat(32)],
  });
  assert.equal(badProof.valid, false);
  assert.equal(badProof.proofValid, false);

  // Offline mode: leaf only, no registry read.
  const offline = await verifyVerdict(verdict, { checkRegistry: false });
  assert.equal(offline.valid, true);
  assert.equal(offline.registry, null);
  assert.equal(offline.epoch, 20260101);
});
