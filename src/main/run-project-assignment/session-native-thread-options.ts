import { SESSION_NATIVE_OFFLINE_THREAD } from './session-native-offline-tool'

export function sessionNativeThreadOptions(
  params: Record<string, unknown>,
  personal: boolean,
  readThreadConfig?: () => Readonly<Record<string, unknown>> | null
): Record<string, unknown> {
  if (!personal) {
    return { ...params, ...SESSION_NATIVE_OFFLINE_THREAD }
  }
  const config = readThreadConfig?.()
  if (!config) {
    throw new Error('PERSONAL_THREAD_CONFIG_UNPROVEN')
  }
  return {
    ...params,
    ephemeral: true,
    sandbox: 'read-only',
    approvalPolicy: 'never',
    config: { ...(params.config as Record<string, unknown> | undefined), ...config }
  }
}
