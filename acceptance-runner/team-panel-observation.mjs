// Observe only after failure, without persisting dialog content or changing selection.
export async function observeTeamPanel(page) {
  try {
    if (page.isClosed()) {
      return 'MAP_CLOSED'
    }
    if ((await page.getByRole('dialog').count()) > 0) {
      return 'MAP_DIALOG'
    }
    const tab = page.getByRole('tab', { name: 'Team', exact: true })
    const selected = await tab.getAttribute('aria-selected', { timeout: 1500 }).catch(() => null)
    if (selected === 'false') {
      return 'MAP_INACTIVE'
    }
    if (selected !== 'true') {
      return 'MAP_TAB_UNKNOWN'
    }
    const panel = page.getByRole('tabpanel', { name: 'Team', exact: true })
    return (await panel.isVisible()) ? 'MAP_VISIBLE_LATE' : 'MAP_HIDDEN'
  } catch {
    return 'MAP_INSPECTION_FAILED'
  }
}

export async function checkProgress(panel, expect, ratio) {
  const tab = panel.getByRole('tab', { name: 'Progress', exact: true })
  await expect(tab).toHaveAttribute('aria-selected', 'true', { timeout: 15000 })
  const progress = panel.getByRole('tabpanel', { name: 'Progress', exact: true })
  await expect(progress.getByText(ratio, { exact: true })).toBeVisible({ timeout: 20000 })
}

export async function checkSuspended(panel, expect) {
  const heading = panel.getByRole('heading', { name: 'Reconnecting\u2026', exact: true })
  await expect(heading).toBeVisible({ timeout: 15000 })
  await expect(panel.locator('[role="tablist"], [aria-label="Project tasks"]')).toHaveCount(0)
}

export async function readTeamStatus(invoke, delay) {
  // The visible Team tab also polls. Retry only an explicit busy status within a fixed window.
  const deadline = performance.now() + 8000
  do {
    const state = await invoke({ type: 'status' })
    if (state.error !== 'busy') {
      return state
    }
    await delay(150)
  } while (performance.now() < deadline)
  throw new Error('Busy')
}

export function watchRenderer(page) {
  let crashed = false
  let navigated = false
  page.on('crash', () => {
    crashed = true
  })
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) {
      navigated = true
    }
  })
  return (error) => {
    const message = String(error?.message ?? '')
    if (crashed || /target crashed|page crashed/i.test(message)) {
      return 'CRASH'
    }
    if (page.isClosed()) {
      return 'CLOSED'
    }
    if (message === 'Deadline' || error?.name === 'TimeoutError') {
      return 'TIMEOUT'
    }
    if (message === 'Busy') {
      return 'BUSY'
    }
    if (message.includes('LAN_BRIDGE_MISSING')) {
      return 'BRIDGE'
    }
    if (/execution context was destroyed|frame was detached/i.test(message)) {
      return 'CONTEXT'
    }
    return navigated ? 'NAVIGATED' : 'CALL'
  }
}

export async function checkRecentActivity(container, expect, labels) {
  const history = container.getByRole('region', { name: 'Recent team activity', exact: true })
  const rows = history.getByRole('listitem')
  await expect(rows).toHaveCount(labels.length, { timeout: 15000 })
  for (const [i, label] of labels.entries()) {
    const row = rows.nth(i)
    await expect(row.getByText(label, { exact: true })).toBeVisible()
    await expect(row.locator('code').filter({ hasText: /^[a-f0-9]{24}$/ })).toHaveCount(1)
  }
}

export async function previewReview(panel, expect) {
  const preview = panel.getByRole('button', { name: 'View evidence for one', exact: true })
  await preview.click({ timeout: 15000 })
  const region = panel.getByRole('region', { name: 'Evidence for one', exact: true })
  await checkRecentActivity(region, expect, ['Review requested', 'Task started'])
  await preview.click()
  await expect(region).toHaveCount(0)
}

export function canSendHandoff(action, state) {
  return (
    action.type === 'handoff' &&
    Object.keys(action).length === 7 &&
    action.taskId === 'two' &&
    action.intent === 'test' &&
    action.targetAgent === 'codex' &&
    !state.error &&
    state.mode === 'hosting' &&
    state.role === 'host' &&
    state.teamId === action.teamId &&
    state.collaboration?.sessionId === action.sessionId &&
    state.collaboration?.peers.includes(action.recipientId) &&
    state.members?.some((m) => m.id === action.recipientId && m.online && m.role === 'reviewer')
  )
}

export async function checkIncomingHandoff(panel, expect, refs, cleared = false) {
  const region = panel.getByRole('region', { name: 'Task handoffs', exact: true })
  if (cleared) {
    await expect(panel.getByRole('button', { name: 'Reconnect', exact: true })).toBeVisible({
      timeout: 15000
    })
    await expect(region).toHaveCount(0)
    for (const ref of refs) {
      await expect(panel.getByText(ref, { exact: true })).toHaveCount(0)
    }
    return
  }
  await expect(region.getByRole('button', { name: 'Copy for Codex', exact: true })).toBeVisible({
    timeout: 15000
  })
  for (const ref of refs) {
    await expect(region.getByText(ref, { exact: true })).toBeVisible()
  }
}

export async function observeDiscovery(page, cause) {
  if (['CRASH', 'CONTEXT', 'NAVIGATED', 'CLOSED'].includes(cause)) {
    return 'RENDERER_' + cause
  }
  const status = await observeTeamPanel(page)
  if (status !== 'MAP_VISIBLE_LATE') {
    return status
  }
  const panel = page.getByRole('tabpanel', { name: 'Team', exact: true })
  if (await panel.locator('fieldset[aria-busy="true"]').count()) {
    return 'SETUP_BUSY'
  }
  if (await panel.getByRole('alert').count()) {
    return 'SETUP_ALERT'
  }
  if (!(await panel.getByRole('heading', { name: 'Join a team', exact: true }).isVisible())) {
    return 'SETUP_ABSENT'
  }
  return 'SETUP_VISIBLE_LATE'
}

// Keep the observation in Main so the first exit survives a renderer crash and reload.
export async function observeRendererExit(app, page) {
  const win = await app.browserWindow(page)
  const observation = await win.evaluateHandle((window) => {
    const result = { reason: 'unobserved' }
    window.webContents.once('render-process-gone', (_event, details) => {
      const allowed = [
        'clean-exit',
        'abnormal-exit',
        'killed',
        'crashed',
        'oom',
        'launch-failed',
        'integrity-failure',
        'memory-eviction'
      ]
      result.reason = allowed.includes(details.reason) ? details.reason : 'other'
    })
    return result
  })
  return () => observation.evaluate((value) => value.reason)
}

export function failureStage(stage, error, child, page, node, rendererCause) {
  if (
    error?.message === 'Deadline' &&
    ['OBSERVE_WINDOW', 'BEFORE_NATIVE_WINDOW', 'AFTER_NATIVE_WINDOW'].includes(stage)
  ) {
    stage = 'WINDOW_DEADLINE'
  }
  if (stage === 'STATUS') {
    const cause =
      child?.exitCode != null || child?.signalCode != null ? 'EXITED' : rendererCause(error)
    stage = `STATUS_${node === '1' ? 'HOST' : 'CLIENT'}_${cause}`
  }
  if (stage.startsWith('DIALOG_') && (child?.exitCode != null || child?.signalCode != null)) {
    stage = 'APP_EXITED'
  } else if (stage === 'DIALOG_IPC' && page?.isClosed()) {
    stage = 'DIALOG_CLOSED'
  }
  return stage
}
