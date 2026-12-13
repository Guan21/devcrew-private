# Corporate Windows ASAR corruption (#121)

[Incident #121](https://github.com/Guan21/cc-orca/issues/121) was closed for
the packaging and startup defect. The [five release gates](./reference/release-quality-gates.md)
still require separate native and security evidence.

## Confirmed producer failure

Source: `8d5fce5c9910dc6e2046b35cb0ffb6513c5d7c70`.
Original installer SHA256:
`56361f417f31ac5bec3e088d0e5b30c30ce67396126f1002b33059d0aebff209`.
Original ASAR SHA256:
`684deaa6afec3511f6596dfdbeb8bb9131a03301633c5ba7ca678f04584f3816`.
Original artifacts and private diagnostic files are preserved separately; none are uploaded.

An independent pickle-header parser and raw byte reads reproduce the extraction
failure. The header is 1,038,412 bytes, the payload begins at 1,038,420, and
2,282 packed entries are declared. The first seven entries match their SHA256.

The earliest disagreement is immediately after
`acceptance/issue-119/typecheck.log`. Its header size is 84 bytes and its declared
SHA256 matches the first 84 payload bytes. The physical payload contains 178
bytes: the same prefix followed by two 47-byte CRLF-terminated
`[ELIFECYCLE] Command failed with exit code 1.` lines. The preserved on-disk log
matches all 178 bytes. The next entry starts 94 bytes later than declared.

| Entry                              | Declared offset |    Size |  Actual matching offset |
| ---------------------------------- | --------------: | ------: | ----------------------: |
| acceptance/issue-119/typecheck.log |          127186 |      84 | 127186 (84-byte prefix) |
| out/main/index.js                  |         4057197 | 7457584 |                 4057291 |
| package.json                       |       115280967 |    3113 |               115281061 |

The archive is 116,325,872 bytes, exactly 94 bytes longer than the declared end.
Applying that single shift to entries following the log recovers **all 2,282
declared content hashes**, with no remaining mismatches. Root JSON then parses
and declares `./out/main/index.js`. This is diagnostic recovery, not a repaired
distributable.

The all-negation packaging rules implicitly include `**/*`, including local
acceptance evidence. The pinned electron-builder producer uses cached `stat.size`
for offsets and later streams the file again without enforcing that size. A
deterministic real `AsarPackager` regression reproduces the corruption by
appending to a file after metadata collection. Stable CRLF/Unicode inputs and
package.json transformation do not reproduce it. No post-pack hook writes
packed bytes; installed and build-host archive hashes match, excluding NSIS
extraction as the source of this observed insertion.

The archive establishes the size and hash mismatch between metadata capture
and streaming. The historical writer, exact command and timing remain unknown.

## Minimal correction and release gate

Exclude `acceptance/` and `.omx/` from runtime packaging. They contain mutable
diagnostic output and private evidence, and are not application resources.
Do not globally exclude runtime `.log` files or replace the runtime layout.

The `afterPack` gate reads the archive directly before other checks and again
after all existing post-pack operations. It verifies pickle bounds/padding,
contiguous non-overlapping packed ranges, exact physical length, all packed
SHA256 content and block hashes, valid root JSON, and a declared nonempty packed
main entry. Missing integrity metadata fails closed. Reads are bounded to 64 KiB;
the header and root JSON have explicit size limits. ASAR 3's terminal empty hash
block and ASAR 4's nonempty-block convention are both accepted and verified.
Unpacked resources are deliberately left to existing resource checks, because
the CLI metadata hook rewrites their declared contents after packing.

An exception aborts electron-builder before NSIS target generation. Windows PR
CI additionally runs the verifier on its actual unpacked artifact. The check
does not replace signing, executable integrity-resource validation, or installed
startup testing. No dependency, sandbox, Corporate policy, or signing setting
is changed.

## Verification status

Regression tests cover corrupt content, truncation, gaps/overlaps/unsafe offsets,
malformed pickle/header JSON, missing integrity, incorrect whole/block hashes,
invalid root JSON/main entries, ASAR block conventions, and the real producer's
stale-stat race. The Corporate hook test rejects a malformed archive before
unpacked metadata preparation. Tests were observed failing before implementation.

## Timeline and lessons

| Date          | Observation                                                                                                                                                                                                                                                              | Decision                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| 2026-10-11    | [Windows VM report](https://github.com/Guan21/cc-orca/issues/119#issuecomment-6104674461) recorded a successful NSIS installation followed by startup failure. The same payload failed again after reinstall.                                                            | Block the candidate. Matching host and guest hashes narrowed the failure to the payload produced before installation. |
| 2026-10-12    | [PR #122](https://github.com/Guan21/cc-orca/pull/122) merged at `e6748f19060d326c12d13042ed864b41a904e165`. A [corrected test installer](https://github.com/Guan21/cc-orca/issues/121#issuecomment-6125432126) passed installation, archive and ordinary startup checks. | Close the ASAR incident. Keep the unsigned test installer separate from the post-merge candidate.                     |
| 2026-10-12–13 | The [post-merge #119 run](https://github.com/Guan21/cc-orca/issues/119#issuecomment-6128074762) verified 2,277 packed files and exercised upgrade, renderer hydration, Map, Back, uninstall and reinstall. WIN-08 remained unexercised.                                  | The existing-profile test did not establish clean-install or signing approval. WIN-09 and WIN-10 failed.              |
| 2026-10-17    | A [different candidate on a 3 GiB guest](https://github.com/Guan21/cc-orca/issues/119#issuecomment-6226955810) passed the tested no-source and diagnostic continuity scenarios.                                                                                          | Require ordinary, diagnostic-free recovery on the reviewed RC.                                                        |

**Prevention.** Release engineering must keep mutable diagnostics outside
packaging inputs. A green compile, a file-presence check and a successful
installer exit all missed the shifted payload. The original producer consumed
the file at two different times. Even with exclusions, other inputs could
change during a build.

**Detection.** Packaging maintainers own the two
[archive checks](../config/electron-builder.config.cjs) and the
[Windows package job](../.github/workflows/pr.yml). Preserve the
[real producer race](../config/scripts/verify-packaged-asar-producer.test.mjs)
and [raw-byte fault tests](../config/scripts/verify-packaged-asar-integrity.test.mjs).
Fail before distribution, retain the damaged sample privately and rebuild
from a clean input set. Independently verify unpacked resources and installed
bytes. Offset correction is for forensic analysis only.

**Remaining risks.** Desktop QA owns [#124](https://github.com/Guan21/cc-orca/issues/124)
for unlabelled demo evidence and [#125](https://github.com/Guan21/cc-orca/issues/125)
for lost terminal continuity after daemon timeout on a constrained guest.
Memory pressure was observed, but causality remains unresolved. Security QA
must distinguish the two observed Settings request attempts from proved data
transfer. The [#126 fix](https://github.com/Guan21/cc-orca/issues/119#issuecomment-6146366755)
passed a scoped retest. The [harness reconciliation](./acceptance/issue-126/harness-reconciliation.md)
documents retrospective hashes and changes that never ran in that VM.
Freeze future harness manifests at launch and keep ordinary and diagnostic
results separate. [#119](https://github.com/Guan21/cc-orca/issues/119) remains
the Windows acceptance record.
