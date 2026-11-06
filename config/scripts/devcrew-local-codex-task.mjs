import { validContinuation } from './devcrew-local-codex-continuation.mjs'
const PREFIX = 'DEVCREW_LOCAL_CODEX_TASK_V1\n'
const SHA = /^[0-9a-f]{40}$/
const BRANCH = /^(?:fix|feature|review|chore)\/[a-z0-9][a-z0-9/_-]{3,140}$/
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/

export function parseTrustedTask(comment) {
  if (comment?.user?.login !== 'Guan21' || comment.author_association !== 'OWNER') {
    return null
  }
  if (typeof comment.body !== 'string' || !comment.body.startsWith(PREFIX)) {
    return null
  }
  if (comment.body.length > 7000) {
    throw new Error('Task comment too large')
  }
  const task = JSON.parse(comment.body.slice(PREFIX.length))
  if (!task || Array.isArray(task) || typeof task !== 'object') {
    throw new Error('Invalid task')
  }
  const keys = Object.keys(task)
    .filter(
      (key) =>
        ![
          'workerSha',
          'targetTaskId',
          'resultFormat',
          'auditScope',
          'after',
          'onFailure',
          'typecheck'
        ].includes(key)
    )
    .sort()
    .join(',')
  const publishing = keys === 'branch,files,goal,id,mode,publish,sha'
  const deferred = publishing && task.typecheck === 'deferred' && task.publish === false
  if (
    !validContinuation(task) ||
    (!publishing && keys !== 'branch,goal,id,mode,sha') ||
    typeof task.branch !== 'string' ||
    !BRANCH.test(task.branch) ||
    task.branch.includes('..') ||
    task.branch.includes('//') ||
    /[/.]$/.test(task.branch) ||
    task.branch.split('/').some((part) => part.endsWith('.lock')) ||
    typeof task.sha !== 'string' ||
    !SHA.test(task.sha) ||
    (Object.hasOwn(task, 'workerSha') &&
      (typeof task.workerSha !== 'string' || !SHA.test(task.workerSha))) ||
    typeof task.id !== 'string' ||
    !ID.test(task.id) ||
    !['qa', 'repair', 'diagnose'].includes(task.mode) ||
    (Object.hasOwn(task, 'typecheck') &&
      (!['isolated-ci', 'deferred'].includes(task.typecheck) ||
        !task.workerSha ||
        (task.typecheck === 'deferred'
          ? !deferred || !['qa', 'repair'].includes(task.mode)
          : task.mode !== 'qa' && !publishing))) ||
    (task.mode === 'diagnose'
      ? typeof task.targetTaskId !== 'string' ||
        !ID.test(task.targetTaskId) ||
        task.targetTaskId === task.id ||
        !task.workerSha ||
        publishing ||
        task.resultFormat !== undefined
      : Object.hasOwn(task, 'targetTaskId')) ||
    (Object.hasOwn(task, 'resultFormat') &&
      (!task.workerSha || task.resultFormat !== 'audit' || task.mode !== 'qa')) ||
    (Object.hasOwn(task, 'auditScope') &&
      (task.auditScope !== 'worker' ||
        !task.workerSha ||
        task.resultFormat !== 'audit' ||
        task.mode !== 'qa')) ||
    typeof task.goal !== 'string' ||
    task.goal.length < 12 ||
    task.goal.length > 1400
  ) {
    throw new Error('Task schema invalid')
  }
  if (
    publishing &&
    ((!deferred && (task.mode !== 'repair' || task.publish !== true)) ||
      !Array.isArray(task.files) ||
      task.files.length < 1 ||
      task.files.length > 20 ||
      new Set(task.files).size !== task.files.length ||
      task.files.some(
        (path) =>
          typeof path !== 'string' ||
          !/^src\/(?:main|preload|renderer|shared)\/[a-zA-Z0-9_./-]+\.tsx?$/.test(path) ||
          path.split('/').some((part) => !part || part === '.' || part === '..')
      ) ||
      (deferred &&
        task.mode === 'repair' &&
        !task.files.some((path) => /\.(?:test|spec)\.tsx?$/.test(path))))
  ) {
    throw new Error('Publication requires an explicit source-file allowlist')
  }
  return task
}
