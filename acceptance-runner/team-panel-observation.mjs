import { createHash } from 'node:crypto'
import { readFileSync, statfsSync } from 'node:fs'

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

async function expand(details, expect) {
  const summary = details.locator('summary')
  await expect(summary).toBeVisible({ timeout: 15000 })
  if ((await details.getAttribute('open')) === null) {
    await summary.click({ timeout: 10000 })
  }
}

export async function checkAccessDisplay(panel, expect, state, revoked) {
  const { accessHistory, snapshot, members: roster } = state
  if (
    state.mode !== 'hosting' ||
    state.role !== 'host' ||
    !snapshot ||
    accessHistory?.projectId !== snapshot.projectId ||
    accessHistory.hasMore !== false ||
    accessHistory.entries.length !== (revoked ? 3 : 2) ||
    roster.length !== (revoked ? 0 : 1)
  ) {
    throw new Error('Host access state unavailable')
  }
  const history = panel.locator('details[data-lan-access-history]')
  await expand(history, expect)
  const region = history.getByRole('region', { name: 'Access history', exact: true })
  await expect(region).toBeVisible()
  const rows = region.locator('li[data-access-sequence]')
  await expect(rows).toHaveCount(revoked ? 3 : 2, { timeout: 15000 })
  for (const [i, entry] of accessHistory.entries.entries()) {
    const row = rows.nth(i)
    await expect(row).toHaveAttribute('data-access-sequence', String(entry.sequence))
    await expect(row).toHaveAttribute('data-access-action', entry.role === null ? 'revoke' : 'role')
    if (entry.role !== null) {
      await expect(row).toHaveAttribute('data-access-role', entry.role)
    }
    const device = row.locator('code[data-access-device]')
    const operator = row.locator('code[data-access-operator]')
    await expect(device).toBeVisible()
    await expect(device).toHaveText(entry.deviceId)
    await expect(operator).toBeVisible()
    await expect(operator).toHaveText(entry.operatorId)
    await expect(row.locator('time')).toBeVisible()
    await expect(row.locator('time')).toHaveAttribute(
      'datetime',
      new Date(entry.recordedAt).toISOString()
    )
  }
  const members = panel.locator('details[data-lan-members]')
  if (revoked) {
    await expect(members).toHaveCount(0)
    return
  }
  await expand(members, expect)
  const member = members.locator('li[data-lan-member]')
  await expect(member).toHaveCount(1)
  await expect(member).toHaveAttribute('data-lan-member', state.members[0].id)
  const auth = member.locator('time[data-last-authenticated]')
  await expect(auth).toBeVisible()
  await expect(auth).toHaveAttribute(
    'datetime',
    new Date(state.members[0].lastSeenAt).toISOString()
  )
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

// Connection polling only needs the role, device and project or the host roster.
export function connectionStatus(state) {
  const { mode, deviceId, role, error, members, snapshot } = state
  if (mode !== 'hosting' && ('accessHistory' in state || members?.some((m) => 'lastSeenAt' in m))) {
    throw new Error('Unexpected host-only data')
  }
  if (mode === 'hosting') {
    return { mode, deviceId, role, error, members }
  }
  return { mode, deviceId, role, error, snapshot: snapshot && { projectId: snapshot.projectId } }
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
    return `RENDERER_${cause}`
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
export async function observeRendererExit(app, page, onSignature = () => {}) {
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
      // Linux wait status. Keep only bounded signal categories, never the raw report.
      const code = details.exitCode
      if (Number.isInteger(code) && code >= 0 && code <= 65535) {
        const signals = {
          0: 'EXIT',
          4: 'SIGILL',
          5: 'SIGTRAP',
          6: 'SIGABRT',
          7: 'SIGBUS',
          9: 'SIGKILL',
          11: 'SIGSEGV'
        }
        result.signature = signals[code & 127] ?? 'OTHER'
      }
    })
    return result
  })
  return async () => {
    const { reason, signature } = await observation.evaluate((value) => ({ ...value }))
    if (signature) {
      onSignature(signature)
    }
    return reason
  }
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

// Files are scoped to the disposable Linux guest. A counter increase is guest-wide.
export function sampleGuest(read = readFileSync, stat = statfsSync) {
  const metric = (file, field) => {
    try {
      const value = Number(field.exec(read(file, 'utf8'))?.[1])
      if (Number.isSafeInteger(value) && value >= 0) {
        return value
      }
    } catch {
      /* Optional on older kernels. */
    }
    return undefined
  }
  const oom = metric('/proc/vmstat', /^oom_kill\s+(\d+)$/m)
  const memory = metric('/proc/meminfo', /^MemAvailable:\s+(\d+) kB$/m)
  const bucket = (bytes) =>
    bytes < 1048576 ? 0 : 2 ** Math.min(12, Math.floor(Math.log2(bytes / 1048576)))
  let shm
  try {
    const { bavail, bsize } = stat('/dev/shm')
    const bytes = bavail * bsize
    if (Number.isSafeInteger(bytes) && bytes >= 0) {
      shm = bucket(bytes)
    }
  } catch {
    /* Resource probes must not alter the verdict. */
  }
  return { oom, available: memory === undefined ? undefined : bucket(memory * 1024), shm }
}

export function guestDiagnostics(
  getStage,
  bounded,
  clock = () => performance.now(),
  sample = sampleGuest
) {
  const start = clock()
  const elapsed = () => Math.min(3600, Math.max(0, Math.floor((clock() - start) / 1000)))
  const guest = {}
  const initial = sample()
  function record({ oom, available, shm } = sample()) {
    if (available !== undefined) {
      guest.minAvailableMiB = Math.min(guest.minAvailableMiB ?? available, available)
    }
    if (shm !== undefined) {
      guest.minShmMiB = Math.min(guest.minShmMiB ?? shm, shm)
    }
    if (initial.oom !== undefined && oom >= initial.oom) {
      guest.oomKillDelta = Math.min(255, oom - initial.oom)
    }
  }
  record(initial)
  const timer = setInterval(record, 2000)
  timer.unref()
  let readExit
  let registration = 'not-registered'
  return {
    stop: () => clearInterval(timer),
    async attach(app, page) {
      if (guest.crashStage !== undefined) {
        return
      }
      readExit = undefined
      registration = 'not-registered'
      page.once('crash', () => {
        if (guest.crashStage === undefined) {
          guest.crashStage = getStage()
          guest.crashSeconds = elapsed()
          record()
        }
      })
      try {
        readExit = await bounded(
          () =>
            observeRendererExit(app, page, (value) => {
              guest.exitSignature = value
            }),
          3000
        )
      } catch (error) {
        registration =
          error?.message === 'Deadline' ? 'registration-timeout' : 'observer-unavailable'
      }
    },
    async read() {
      record()
      let rendererExit = registration
      if (readExit) {
        try {
          rendererExit = await bounded(readExit, 2000)
        } catch (error) {
          rendererExit = error?.message === 'Deadline' ? 'read-timeout' : 'read-unavailable'
        }
      }
      return { rendererExit, guest: { ...guest, elapsedSeconds: elapsed() } }
    }
  }
}

// Limit each FIFO write to 512 bytes. Wait for the runner before sending the next piece.
export function desktopOutput(write, acknowledge) {
  let sequence = 0
  return async (result) => {
    const payload = Buffer.from(JSON.stringify(result))
    if (payload.length > 256 * 1024 || ++sequence > 65535) {
      throw new Error('Desktop transport limit')
    }
    const digest = createHash('sha256').update(payload).digest('hex')
    for (let offset = 0, index = 0; offset < payload.length; offset += 288, index++) {
      const piece = payload.subarray(offset, offset + 288).toString('base64')
      const line = `DC1 ${sequence} ${index} ${payload.length} ${digest} ${piece}\n`
      write(line)
      if (offset + 288 < payload.length && (await acknowledge()) !== `ACK ${sequence} ${index}`) {
        throw new Error('Desktop transport acknowledgement')
      }
    }
  }
}
