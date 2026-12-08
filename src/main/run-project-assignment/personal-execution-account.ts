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
    let codexHome: string | null
    if (accountId !== null) {
      codexHome = state.codexRuntimeHome.getSelectedHostAccountCodexHomePath()
    } else if (state.codexRuntimeHome.isHostSystemDefaultRealHome(environment)) {
      codexHome = getSystemCodexHomePath()
    } else {
      const mirror = state.codexRuntimeHome.getMirroredHostHomePathForStatus()
      codexHome = mirror.kind === 'ready' ? mirror.homePath : null
    }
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

export function preparePersonalExecutionAccount(environment: NodeJS.ProcessEnv | null): boolean {
  try {
    const account = readPersonalExecutionAccount(environment)
    const service = state.codexRuntimeHome,
      store = state.store,
      profile = state.activeOrcaProfile
    if (!account || !environment || !service) {
      return false
    }
    const snapshot = JSON.stringify(account)
    if (
      account.accountId === null &&
      !service.isHostSystemDefaultRealHome(environment) &&
      service.prepareForCodexLaunch({ runtime: 'host' }, environment) !== account.codexHome
    ) {
      return false
    }
    return (
      state.codexRuntimeHome === service &&
      state.store === store &&
      state.activeOrcaProfile === profile &&
      JSON.stringify(readPersonalExecutionAccount(environment)) === snapshot
    )
  } catch {
    return false
  }
}

export async function confirmPersonalExecutionTask(
  window: BrowserWindow,
  environment: NodeJS.ProcessEnv | null,
  enabled: () => boolean,
  prompt: string,
  canonicalRoot: string
): Promise<boolean> {
  try {
    if (!enabled()) {
      return false
    }
    const account = readPersonalExecutionAccount(environment)
    const service = state.codexRuntimeHome,
      store = state.store,
      profile = state.activeOrcaProfile
    if (!account) {
      return false
    }
    const snapshot = JSON.stringify(account)
    const result = await dialog.showMessageBox(window, {
      type: 'question',
      title: 'Execute Codex task',
      message: 'Run this read-only task with your configured Codex provider?',
      detail: `Project: ${canonicalRoot}\nAccount: ${account.accountId ?? 'system default'}\nCodex home: ${account.codexHome}\n\n${prompt}\n\nYour configured provider may charge for this request. This is a single task within the current 60-second Project grant.`,
      buttons: ['Cancel', 'Confirm task'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    return (
      result.response === 1 &&
      enabled() &&
      state.codexRuntimeHome === service &&
      state.store === store &&
      state.activeOrcaProfile === profile &&
      JSON.stringify(readPersonalExecutionAccount(environment)) === snapshot
    )
  } catch {
    return false
  }
}
