import { expect, it } from 'vitest'
import {
  recordSessionNativeTurnEvidence,
  hasSessionNativeHookEvidence
} from './session-native-turn-evidence'

it('keeps hook provenance private and rejects serialized clones and changed bindings', () => {
  const prompt = {
    requestId: 'request',
    stages: ['input_accepted', 'turn_started'],
    provider: 'codex',
    observation: 'supported',
    processIncarnation: 'incarnation',
    generation: 1,
    baselineWorkingSequence: 0
  } as const
  const input = { ...prompt, stages: [...prompt.stages] }
  expect(hasSessionNativeHookEvidence(input)).toBe(false)
  expect(recordSessionNativeTurnEvidence(input, 'hook')).toBe(input)
  expect(hasSessionNativeHookEvidence(input)).toBe(true)
  expect(JSON.stringify(input)).not.toContain('turnStartEvidence')
  expect(hasSessionNativeHookEvidence(JSON.parse(JSON.stringify(input)))).toBe(false)
  input.requestId = 'another' as 'request'
  expect(hasSessionNativeHookEvidence(input)).toBe(false)
})
