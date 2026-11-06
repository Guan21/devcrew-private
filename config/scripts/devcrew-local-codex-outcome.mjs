const SHA = /^[0-9a-f]{40}$/
const DIGEST = /^[0-9a-f]{64}$/

export function reportOutcome(report) {
  if (report?.outcome === undefined) {
    if (typeof report?.passed !== 'boolean') {
      throw new Error('Report lacks a terminal validation result')
    }
    if (
      report.passed &&
      typeof report.task === 'string' &&
      JSON.parse(report.task)?.typecheck === 'deferred'
    ) {
      throw new Error('Deferred validation cannot produce a full PASS')
    }
    return report.passed ? 'PASS' : 'FAIL'
  }
  const task = JSON.parse(report.task)
  const proof = report.localValidation
  if (
    report.outcome !== 'LOCAL_READY' ||
    report.passed !== false ||
    report.validation !== 'pending' ||
    report.localChecksPassed !== true ||
    task.typecheck !== 'deferred' ||
    task.publish !== false ||
    !task.workerSha ||
    !['qa', 'repair'].includes(task.mode) ||
    report.id !== task.id ||
    report.sha !== task.sha ||
    report.workerSha !== task.workerSha ||
    !Number.isSafeInteger(report.codex?.successfulCommands) ||
    report.codex.successfulCommands < 1 ||
    report.codex?.headSha !== task.sha ||
    !SHA.test(proof?.tree ?? '') ||
    !DIGEST.test(proof?.fingerprint ?? '') ||
    typeof proof?.root !== 'string' ||
    !Array.isArray(proof.paths) ||
    !proof.paths.length ||
    !Array.isArray(task.files) ||
    proof.paths.length !== task.files.length ||
    new Set(proof.paths).size !== proof.paths.length ||
    proof.paths.some((path) => !task.files.includes(path)) ||
    !Array.isArray(report.steps) ||
    !report.steps.length ||
    report.steps.some(
      (step) => step.passed !== true || /^(?:typecheck|draft-publication)/.test(step.name)
    ) ||
    report.pr ||
    report.typecheckCi ||
    report.typecheckCiPending ||
    (task.mode === 'repair' &&
      (!report.localArtifact ||
        report.localArtifact.parentSha !== task.sha ||
        report.localArtifact.taskId !== report.id ||
        report.localArtifact.workerSha !== report.workerSha ||
        report.localArtifact.fingerprint !== proof.fingerprint ||
        !Array.isArray(report.localArtifact.files) ||
        !report.localArtifact.files.length ||
        report.localArtifact.files.some((path) => !task.files.includes(path)) ||
        report.localArtifact.tree !== proof.tree ||
        !DIGEST.test(report.localArtifact.patchSha256 ?? '')))
  ) {
    throw new Error('LOCAL_READY lacks exact local evidence or includes full publication claims')
  }
  return 'LOCAL_READY'
}
