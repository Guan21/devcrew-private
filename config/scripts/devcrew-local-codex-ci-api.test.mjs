import { expect, it, vi } from 'vitest'
import { checksApiRequest } from './devcrew-local-codex-ci-api.mjs'

it('retries a truncated read response and retains the exact API target', async () => {
  vi.useFakeTimers()
  try {
    const command = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('Command failed'), {
          localOutput: '\nunexpected end of JSON input\n'
        })
      )
      .mockResolvedValueOnce('{"id":123}')
    const result = checksApiRequest(
      command,
      'root',
      'Guan21/devcrew-checks-private',
      '/git/ref/heads/main'
    )
    await vi.advanceTimersByTimeAsync(1000)
    await expect(result).resolves.toEqual({ id: 123 })
    expect(command).toHaveBeenCalledTimes(2)
    expect(command.mock.calls[0]).toEqual(command.mock.calls[1])
  } finally {
    vi.useRealTimers()
  }
})

it('does not replay a dispatch with an ambiguous response', async () => {
  const command = vi.fn().mockRejectedValue(
    Object.assign(new Error('Command failed'), {
      localOutput: 'unexpected end of JSON input',
      localProcess: { exitCode: 1 }
    })
  )
  await expect(
    checksApiRequest(
      command,
      'root',
      'Guan21/devcrew-checks-private',
      '/actions/workflows/456/dispatches',
      'POST',
      { ref: 'main' }
    )
  ).rejects.toMatchObject({
    localProcess: { exitCode: 1 },
    localOutput: expect.stringContaining('POST /actions/workflows/456/dispatches failed after 1')
  })
  expect(command).toHaveBeenCalledTimes(1)
})

it('does not retry an authorization failure', async () => {
  const command = vi.fn().mockRejectedValue(
    Object.assign(new Error('Command failed'), {
      localOutput: 'HTTP 403: Resource not accessible'
    })
  )
  await expect(
    checksApiRequest(command, 'root', 'Guan21/devcrew-checks-private', '/actions/workflows')
  ).rejects.toThrow()
  expect(command).toHaveBeenCalledTimes(1)
})

it('bounds empty read retries and reports the failing endpoint', async () => {
  vi.useFakeTimers()
  try {
    const command = vi.fn().mockResolvedValue('')
    const result = checksApiRequest(
      command,
      'root',
      'Guan21/devcrew-checks-private',
      '/git/trees/a'
    ).catch((error) => error)
    await vi.advanceTimersByTimeAsync(3000)
    expect(await result).toMatchObject({
      localOutput: expect.stringContaining('GET /git/trees/a failed after 3')
    })
    expect(command).toHaveBeenCalledTimes(3)
  } finally {
    vi.useRealTimers()
  }
})
