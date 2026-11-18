# Offline candidate transfer

`config/scripts/devcrew-candidate-transfer.mjs` encodes an approved UTF-8 source patch into bounded, numbered text envelopes and reconstructs its exact bytes. It performs no file, process, Git, network, upload or application operation. It is an optional operator tool, not an installed Worker protocol or a policy change.

Before encoding, the operator must verify the original parent-managed artifact using the existing `verifyLocalArtifact` flow and review the complete source diff for the approved private destination. Base64 does not redact or sanitize source. Never post private source to the historical public repository. The installed local-only Worker continues to refuse publication.

Both functions require an independently supplied identity with exactly these fields:

```js
const expected = {
  taskId,
  parentSha,
  workerSha,
  tree,
  files, // Sorted, unique allowed source paths.
  patchSha256
}
const parts = encodeCandidateTransfer(originalPatchBuffer, expected)
const restoredPatch = decodeCandidateTransfer(receivedParts, expected)
```

The receiver obtains `expected` from previously checked evidence, not from a received envelope. Retain the original ordered parts. Missing, duplicate, reordered, mismatched or corrupted parts fail validation. The decoder returns untrusted patch bytes; it does not apply them or execute their contents.

Bounds: 1 MiB per patch, 6,000 decoded bytes per part, at most 20 unique source paths, at most 240 characters per path, and at most 16,000 characters per received envelope. Unsupported paths, renamed diff headers, binary/NUL patches and invalid UTF-8 fail closed. Larger or unsupported artifacts require a different explicitly reviewed transfer method.

Identity and SHA256 checks establish byte integrity relative to the supplied expectation. They do not authenticate the author or prove the declared tree, ancestry, correctness, absence of secrets or test results. After receiving, independently inspect every diff, verify base blobs, use a disposable authorized checkout for apply checks, and compare the computed tree to the expected tree before further validation. Existing security, native and release gates remain separate.

Verification: `ORCA_BACKGROUND_LAUNCH=1 node --test config/scripts/devcrew-candidate-transfer.test.mjs`.
