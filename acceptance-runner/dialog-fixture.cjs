const { app, BrowserWindow, dialog } = require('electron')
const { env } = process
if (
  env.GITHUB_REPOSITORY !== 'Guan21/devcrew-private' ||
  env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
  env.ORCA_BACKGROUND_LAUNCH !== '1' ||
  process.platform !== 'linux' ||
  process.getuid() === 0 ||
  process.versions.electron !== '43.6.0' ||
  app.commandLine.hasSwitch('no-sandbox')
) {
  process.exit(2)
}

app.whenReady().then(async () => {
  const parent = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false }
  })
  await dialog.showMessageBox(parent, {
    type: 'question',
    title: 'LAN team',
    message: 'Host a LAN team?',
    detail: 'Controlled fixture',
    buttons: ['Cancel', 'Confirm'],
    cancelId: 0,
    defaultId: 0,
    noLink: true,
    signal: AbortSignal.timeout(20000)
  })
  app.quit()
})
