import type { RuntimeTerminalPromptDelivery } from '../../shared/runtime-terminal-contracts'

const hooks = new WeakMap<object, string>()
const identity = (prompt: RuntimeTerminalPromptDelivery): string =>
  JSON.stringify([prompt.requestId, prompt.processIncarnation, prompt.generation, prompt.provider])

// Local execution evidence never crosses RPC serialization or durable mutation receipts.
export function recordSessionNativeTurnEvidence(
  prompt: RuntimeTerminalPromptDelivery,
  kind: 'hook' | 'lifecycle' | undefined
): RuntimeTerminalPromptDelivery {
  if (kind === 'hook') {
    hooks.set(prompt, identity(prompt))
  }
  return prompt
}

export function hasSessionNativeHookEvidence(prompt: RuntimeTerminalPromptDelivery): boolean {
  return hooks.get(prompt) === identity(prompt)
}
