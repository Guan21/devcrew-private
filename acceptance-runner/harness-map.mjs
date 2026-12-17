import assert from 'node:assert/strict'

const views = [
  ['mapActivity', 'Activity', 'activity'],
  ['mapProgress', 'Progress', 'progress'],
  ['mapEvidence', 'Task evidence', 'tasks']
]

export const mapStages = [
  'mapLink',
  'mapWorkspace',
  'mapRoute',
  'mapPersonal',
  'mapArchitecture',
  'mapContractCapture',
  'mapContractCompare',
  'mapContractClear',
  'mapViewTabs',
  ...views.map(([name]) => name),
  'mapTeamIdle',
  'mapBack',
  'mapReentry'
]

export async function exerciseMap({
  page,
  expect,
  stage,
  checkHidden,
  worktreeId,
  editContract,
  run,
  executionDigest,
  dispatches
}) {
  const role = (owner, type, name) => owner.getByRole(type, { name, exact: true })
  const modes = role(page, 'tablist', 'Work mode')
  const personal = role(page, 'tabpanel', 'Personal')
  const tabs = role(personal, 'tablist', 'Project views')
  await stage('mapLink', async () => {
    assert(typeof worktreeId === 'string' && worktreeId.length > 0)
    assert(/^run_[a-zA-Z0-9_-]{1,120}$/.test(run))
    const link = role(page, 'button', 'Open target in Project Map')
    await expect(link).toBeVisible({ timeout: 15000 })
    await checkHidden()
  })
  await stage('mapWorkspace', async () => {
    await role(page, 'button', 'Open target in Project Map').click({ timeout: 15000 })
    await expect(page.locator('#harness-run')).toHaveCount(0)
    await checkHidden()
  })
  const failed = []
  const record = (key, work) => stage(key, work).catch(() => failed.push(key))
  await record('mapRoute', async () => {
    // The full-page map replaces the sidebar with titlebar navigation.
    await expect(role(page, 'button', 'Close DevCrew Project Map')).toBeVisible({ timeout: 15000 })
    await expect(role(page, 'button', 'Project Map')).toHaveCount(0)
  })
  await stage('mapPersonal', async () => {
    await expect(role(modes, 'tab', 'Personal')).toHaveAttribute('aria-selected', 'true', {
      timeout: 20000
    })
    await expect(personal).toBeVisible({ timeout: 10000 })
  })
  await checkHidden()
  await record('mapArchitecture', async () => {
    await expect(role(tabs, 'tab', 'Architecture')).toHaveAttribute('aria-selected', 'true')
    await expect(role(personal, 'tabpanel', 'Architecture')).toBeVisible()
  })
  const architecture = role(personal, 'tabpanel', 'Architecture')
  const capture = role(architecture, 'button', 'Capture baseline')
  const changes = role(architecture, 'region', 'Contract changes')
  await checkHidden()
  await record('mapContractCapture', async () => {
    await capture.click({ timeout: 15000 })
    await expect(architecture).toContainText('Baseline captured', { timeout: 15000 })
  })
  if (!failed.includes('mapContractCapture')) {
    await checkHidden()
    await record('mapContractCompare', async () => {
      editContract()
      await role(architecture, 'button', 'Compare changes').click({ timeout: 10000 })
      await expect(changes).toBeVisible({ timeout: 20000 })
      const row = changes.locator('li[data-change="changed"]')
      await expect(row).toBeVisible({ timeout: 15000 })
      for (const value of ['Changed', 'contract.ts', 'DevCrewInstallContract']) {
        await expect(row).toContainText(value)
      }
    })
    await checkHidden()
    await record('mapContractClear', async () => {
      await role(architecture, 'button', 'Clear baseline').click({ timeout: 10000 })
      await expect(architecture).not.toContainText('Baseline captured')
      await expect(changes.locator('li[data-change="changed"]')).toHaveCount(0)
      await expect(capture).toBeVisible()
    })
  }
  await record('mapViewTabs', async () => {
    for (const [, name] of views) {
      await expect(role(tabs, 'tab', name)).toBeVisible()
    }
  })
  for (const [key, name, marker] of views) {
    await checkHidden()
    // Keep independent tab verdicts even if another view is missing its snapshot.
    await record(key, async () => {
      const tab = role(tabs, 'tab', name)
      await tab.click({ timeout: 10000 })
      await expect(tab).toHaveAttribute('aria-selected', 'true')
      const panel = role(personal, 'tabpanel', name)
      await expect(panel).toBeVisible()
      const summary = panel.locator(`[data-harness-map="${marker}"]`)
      await expect(summary).toBeVisible({ timeout: 10000 })
      await expect(summary.getByText(run, { exact: true })).toBeVisible()
      if (marker === 'progress') {
        await expect(summary.getByText('2 / 2', { exact: true })).toBeVisible()
      } else {
        for (const task of ['make', 'verify']) {
          await expect(summary.getByText(task, { exact: true })).toBeVisible()
        }
      }
      if (marker === 'tasks') {
        await expect(summary.getByText(executionDigest, { exact: true })).toBeVisible()
        for (const id of dispatches) {
          await expect(summary).toContainText(id)
        }
      }
      await expect(panel.locator('[data-harness-action]')).toHaveCount(0)
    })
  }
  await checkHidden()
  await stage('mapTeamIdle', async () => {
    const team = role(modes, 'tab', 'Team')
    await team.click({ timeout: 10000 })
    await expect(team).toHaveAttribute('aria-selected', 'true')
    const panel = role(page, 'tabpanel', 'Team')
    await expect(role(panel, 'heading', 'Create a team')).toBeVisible({ timeout: 15000 })
    await expect(role(panel, 'heading', 'Join a team')).toBeVisible()
    await expect(panel.locator('[data-harness-map]')).toHaveCount(0)
    await expect(panel).not.toContainText(run)
    await expect(role(panel, 'tablist', 'Project views')).toHaveCount(0)
    await checkHidden()
  })
  await stage('mapBack', async () => {
    await role(page, 'button', 'Close DevCrew Project Map').click({ timeout: 10000 })
    await expect(modes).toHaveCount(0)
    await expect(role(page, 'button', 'Project Map')).toBeVisible({ timeout: 15000 })
    await checkHidden()
  })
  await stage('mapReentry', async () => {
    await role(page, 'button', 'Project Map').click({ timeout: 10000 })
    await expect(role(modes, 'tab', 'Personal')).toHaveAttribute('aria-selected', 'true')
    await role(tabs, 'tab', 'Task evidence').click({ timeout: 10000 })
    const summary = personal.locator('[data-harness-map="tasks"]')
    await expect(summary.getByText(run, { exact: true })).toBeVisible()
    await expect(summary.getByText(executionDigest, { exact: true })).toBeVisible()
    await checkHidden()
  })
  assert.equal(failed.length, 0)
}
