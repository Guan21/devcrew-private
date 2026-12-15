import assert from 'node:assert/strict'

const views = [
  ['mapActivity', 'Activity', 'activity'],
  ['mapProgress', 'Progress', 'progress'],
  ['mapEvidence', 'Task evidence', 'tasks']
]

export const mapStages = [
  'mapWorkspace',
  'mapPersonal',
  ...views.map(([name]) => name),
  'mapTeamIdle'
]

export async function exerciseMap({
  page,
  expect,
  stage,
  checkHidden,
  worktreeId,
  run,
  executionDigest,
  dispatches
}) {
  const role = (owner, type, name) => owner.getByRole(type, { name, exact: true })
  const modes = role(page, 'tablist', 'Work mode')
  const personal = role(page, 'tabpanel', 'Personal')
  const tabs = role(personal, 'tablist', 'Project views')
  await stage('mapWorkspace', async () => {
    assert(typeof worktreeId === 'string' && worktreeId.length > 0)
    assert(/^run_[a-zA-Z0-9_-]{1,120}$/.test(run))
    await page.keyboard.press('Escape')
    await expect(page.locator('#harness-run')).toHaveCount(0)
    // The active coordinator checkout is deliberately different from the worker target.
    const row = page
      .locator(
        `[data-worktree-sidebar] [role="option"][data-worktree-id=${JSON.stringify(worktreeId)}]`
      )
      .first()
    await row.locator('[data-worktree-card-surface]').first().click({ timeout: 20000 })
    await expect(row).toHaveAttribute('aria-current', 'page', { timeout: 15000 })
    await checkHidden()
  })
  await stage('mapPersonal', async () => {
    await role(page, 'button', 'Project Map').click({ timeout: 20000 })
    await expect(role(modes, 'tab', 'Personal')).toHaveAttribute('aria-selected', 'true', {
      timeout: 15000
    })
    await expect(role(tabs, 'tab', 'Architecture')).toHaveAttribute('aria-selected', 'true')
    await expect(role(personal, 'tabpanel', 'Architecture')).toBeVisible()
    for (const [, name] of views) {
      await expect(role(tabs, 'tab', name)).toBeVisible()
    }
    await checkHidden()
  })
  const failed = []
  for (const [key, name, marker] of views) {
    await checkHidden()
    // Keep independent tab verdicts even if another view is missing its snapshot.
    await stage(key, async () => {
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
    }).catch(() => failed.push(key))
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
  assert.equal(failed.length, 0)
}
