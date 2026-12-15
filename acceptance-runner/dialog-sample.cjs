const { app, dialog, BrowserWindow } = require('electron')
if (
  process.platform !== 'win32' ||
  process.env.ORCA_DISPOSABLE_NATIVE_UI !== '1' ||
  process.env.ORCA_BACKGROUND_LAUNCH !== '1' ||
  process.env.RUNNER_ENVIRONMENT !== 'github-hosted'
) {
  throw new Error('CI only')
}
app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    const scope = JSON.parse(process.env.QA_SAMPLE)
    const controller = new AbortController()
    const guard = setTimeout(() => controller.abort(), 85000)
    const result = await dialog.showMessageBox(win, {
      title: 'DevCrew Harness',
      type: 'question',
      message: 'Start this workflow?',
      detail: [
        `Run: ${scope.run}`,
        `Local worktree: ${scope.worktree}`,
        `Workflow SHA-256: ${scope.digest}`,
        `Execution SHA-256: ${scope.executionDigest}`,
        'Up to 2 starts, 1 in parallel. Scheduling window: 5 min.',
        'Estimated allowance: 45 US cents.',
        'This approval can start workers, modify files and incur provider charges. Actual charges are uncapped. Active workers may continue after scheduling pauses.'
      ].join('\n'),
      buttons: ['Cancel', 'Start'],
      cancelId: 0,
      defaultId: 0,
      noLink: true,
      signal: controller.signal
    })
    clearTimeout(guard)
    const ok = result.response === 0 && !win.isVisible()
    win.destroy()
    app.exit(ok ? 0 : 2)
  })
  .catch(() => app.exit(3))
