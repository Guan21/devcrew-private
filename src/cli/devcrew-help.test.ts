import { afterEach, expect, it, vi } from 'vitest'
import { printDevCrewHelp } from './devcrew-help'
import { COMMAND_SPECS } from './specs'
import { validateCommandAndFlags } from './args'

afterEach(() => {
  vi.restoreAllMocks()
})

it('only advertises active groups in DevCrew help', () => {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  expect(printDevCrewHelp(COMMAND_SPECS, [])).toBe(true)
  const groups = String(output.mock.calls[0][0]).split('\n')
  expect(groups).toEqual(expect.arrayContaining(['skills', 'harness', 'orchestration', 'account']))
  for (const group of ['computer', 'emulator', 'environment', 'linear', 'serve', 'host']) {
    expect(groups).not.toContain(group)
    expect(printDevCrewHelp(COMMAND_SPECS, [group])).toBe(false)
    const spec = COMMAND_SPECS.find((candidate) => candidate.path[0] === group)
    if (!spec) {
      throw new Error(group)
    }
    expect(() =>
      validateCommandAndFlags(
        COMMAND_SPECS,
        { commandPath: spec.path, flags: new Map() },
        'devcrew'
      )
    ).toThrow('unavailable')
  }
})
it.each([
  ['host', 'ssh:work'],
  ['host', 'runtime:work'],
  ['environment', 'office'],
  ['pairing-code', 'old']
])('does not silently retarget --%s to the local machine', (key, value) => {
  expect(() =>
    validateCommandAndFlags(
      COMMAND_SPECS,
      { commandPath: ['status'], flags: new Map([[key, value]]) },
      'devcrew'
    )
  ).toThrow('Remote targets')
})

it('retains local recipe validation but rejects provisioning with removed transports', () => {
  const commandPath = ['vm', 'recipe', 'doctor']
  const flags = new Map<string, string | boolean>([['recipe-id', 'local']])
  expect(() =>
    validateCommandAndFlags(COMMAND_SPECS, { commandPath, flags }, 'devcrew')
  ).not.toThrow()
  for (const flag of ['connect', 'provision']) {
    const remote = new Map(flags).set(flag, true)
    expect(() =>
      validateCommandAndFlags(COMMAND_SPECS, { commandPath, flags: remote }, 'devcrew')
    ).toThrow('Remote targets')
  }
})
