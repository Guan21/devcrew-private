import { expect, it, vi } from 'vitest'
import { fixture } from './session-native-structured-transport-fixture'

it('rechecks the engine after thread/start and refuses turn/start after listener ownership changes', async () => {
  let verified = true
  const verifyEnvironment = vi.fn(async () => verified)
  const f = fixture({ verifyEnvironment })
  f.request.mockImplementation(async (method: string) => {
    if (method === 'thread/start') {
      verified = false
      return { thread: { id: 'thread' } }
    }
    return { turn: { id: 'turn' } }
  })
  await expect(f.owner.start()).rejects.toThrow('STRUCTURED_ENVIRONMENT_CHANGED')
  expect(f.request).toHaveBeenCalledTimes(1)
  expect(f.request).toHaveBeenCalledWith('thread/start', expect.anything(), expect.anything())
  expect(verifyEnvironment).toHaveBeenCalledTimes(2)
  expect(f.owner.bind({} as never)).toBeNull()
  expect(await f.owner.close()).toBe(true)
})
