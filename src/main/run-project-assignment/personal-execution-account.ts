import { getSelectedCodexAccountIdForTarget } from '../codex-accounts/runtime-selection'
import { getSystemCodexHomePath } from '../codex/codex-home-paths'
import { mainProcessState as state } from '../startup/main-process-state'
import { dialog, type BrowserWindow } from 'electron'

export function readPersonalExecutionAccount(environment: NodeJS.ProcessEnv | null) {
  try {
    if (!environment || !state.store || !state.activeOrcaProfile || !state.codexRuntimeHome) {
      return null
    }
    const accountId = getSelectedCodexAccountIdForTarget(state.store.getSettings(), {
      runtime: 'host'
    })
    const codexHome =
      accountId === null
        ? state.codexRuntimeHome.isHostSystemDefaultRealHome()
          ? getSystemCodexHomePath()
          : null
        : state.codexRuntimeHome.getSelectedHostAccountCodexHomePath()
    return codexHome
      ? {
          profileId: state.activeOrcaProfile.profile.id,
          accountId,
          codexHome,
          environment: Object.fromEntries(
            Object.entries(environment).filter(
              (entry): entry is [string, string] => entry[1] !== undefined
            )
          )
        }
      : null
  } catch {
    return null
  }
}

export async function confirmPersonalExecutionTask(
  window: BrowserWindow,
  environment: NodeJS.ProcessEnv | null,
  enabled: () => boolean,
  prompt: string,
  canonicalRoot: string
): Promise<boolean> {
  const account = readPersonalExecutionAccount(environment)
  if (!account || !enabled()) {
    return false
  }
  return (
    (
      await dialog.showMessageBox(window, {
        type: 'question',
        title: 'Execute Codex task',
        message: 'Run this read-only task with your configured Codex provider?',
        detail: `Project: ${canonicalRoot}\nAccount: ${account.accountId ?? 'system default'}\nCodex home: ${account.codexHome}\n\n${prompt}\n\nYour configured provider may charge for this request. This is a single task within the current 60-second Project grant.`,
        buttons: ['Cancel', 'Confirm task'],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      })
    ).response === 1
  )
}
