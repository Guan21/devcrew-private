import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { expect, it, vi, afterEach } from 'vitest'
import { createLanController } from './controller'
import { readLanInvite } from './protocol'
import { parseLanCommand, type LanState } from '../../shared/lan-team'

const network = vi.hoisted(() => ({ available: true }))
vi.mock('./network', () => ({
  listLanAddresses: () => (network.available ? ['127.0.0.1'] : []),
  listLanOptions: () => ({ addresses: network.available ? ['127.0.0.1'] : [] }),
  isOnLan: (address: string) => address === '127.0.0.1',
  advertiseTeam: async () => {},
  discoverTeams: async () => []
}))
vi.mock('../../shared/remote-pairing-address', () => ({
  classifyRemotePairingHostname: (host: string) => (host === '127.0.0.1' ? 'lan' : 'public')
}))

type Controller = ReturnType<typeof createLanController>
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  network.available = true
  for (const close of cleanup.splice(0)) {
    await close()
  }
})
function profile() {
  const root = mkdtempSync(join(tmpdir(), 'lan-pilot-'))
  const dir = join(root, 'team')
  const key = randomBytes(32)
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString(plain: string) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const text = Buffer.concat([cipher.update(plain), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), text])
    },
    decryptString(ciphertext: Buffer) {
      const decipher = createDecipheriv('aes-256-gcm', key, ciphertext.subarray(0, 12))
      decipher.setAuthTag(ciphertext.subarray(12, 28))
      return Buffer.concat([decipher.update(ciphertext.subarray(28)), decipher.final()]).toString()
    }
  }
  let service = createLanController(dir, storage)
  cleanup.unshift(async () => {
    await service.close()
    rmSync(root, { recursive: true, force: true })
  })
  return {
    dir,
    get service() {
      return service
    },
    async restart() {
      await service.close()
      service = createLanController(dir, storage)
      await service.restore()
    }
  }
}
async function until(controller: Controller, test: (s: LanState) => boolean) {
  return vi.waitFor(
    async () => {
      const state = await controller.command({ type: 'status' })
      if (!test(state)) {
        throw new Error(`Waiting for ${state.mode} ${state.error ?? 'ok'}`)
      }
      return state
    },
    { timeout: 6500, interval: 50 }
  )
}
const hostRequest = { type: 'host', address: '127.0.0.1', name: 'Studio' } as const

it('stops an idle host when its selected interface disappears', async () => {
  const a = profile()
  expect((await a.service.command(hostRequest)).mode).toBe('hosting')
  network.available = false
  expect((await a.service.command({ type: 'status' })).mode).toBe('disconnected')
  network.available = true
  expect((await a.service.command({ type: 'invite' })).invitation).toBeUndefined()
  expect((await a.service.command({ type: 'status' })).mode).toBe('disconnected')
  expect((await a.service.command({ type: 'resume' })).mode).toBe('hosting')
})

it('does not start a listener, create an identity or trust arbitrary addresses on first use', async () => {
  const a = profile()
  await a.service.restore()
  expect(await a.service.command({ type: 'status' })).toMatchObject({ mode: 'idle' })
  expect(await a.service.command({ ...hostRequest, address: '0.0.0.0' })).toMatchObject({
    error: 'network'
  })
  expect(
    await a.service.command({ type: 'join', deviceName: 'A', invite: 'secret' })
  ).toMatchObject({ error: 'invalid' })
  expect(existsSync(a.dir)).toBe(false)
  for (const extra of [{ role: 'admin' }, { source: 'file' }, { deviceSecret: 'raw' }]) {
    expect(parseLanCommand({ ...hostRequest, ...extra })).toBeNull()
  }
  expect(
    parseLanCommand({ type: 'publish', taskId: 'test\nnew', action: 'task.started' })
  ).toBeNull()
  expect(
    parseLanCommand({ type: 'publish', taskId: 'test', action: 'review.completed' })
  ).toBeNull()
})

it('requires matching discovery, approval and fresh invitations across three isolated profiles', async () => {
  const a = profile(),
    b = profile(),
    c = profile()
  expect(await a.service.command(hostRequest)).toMatchObject({ mode: 'hosting' })
  const invite = await a.service.command({ type: 'invite' })
  const code = invite.invitation!
  const parsed = readLanInvite(code)!
  expect(parsed.offer.name).toBe('Studio')
  const joinRequest = {
    type: 'join',
    deviceName: 'Laptop',
    invite: code,
    found: parsed.offer
  } as const
  expect(
    await b.service.command({ ...joinRequest, found: { ...parsed.offer, port: 1024 } })
  ).toMatchObject({ error: 'denied' })
  const waiting = await b.service.command(joinRequest)
  expect(waiting.mode).toBe('joining')
  expect(waiting.snapshot).toBeUndefined()
  const request = await until(a.service, (s) => s.pending?.length === 1)
  const id = request.pending![0]!.id
  expect(id).toBe(waiting.deviceId)
  await c.service.command({ ...joinRequest, deviceName: 'Uninvited' })
  await until(c.service, (s) => s.mode === 'idle' && s.error === 'denied')
  expect((await a.service.command({ type: 'approve', id, role: 'member' })).members).toHaveLength(1)
  await until(b.service, (s) => s.mode === 'connected' && s.role === 'member')
  expect(
    (await b.service.command({ type: 'publish', taskId: '准备', action: 'task.started' })).error
  ).toBeUndefined()
  await until(a.service, (s) => s.snapshot?.tasks[0]?.taskId === '准备')
  await until(b.service, (s) => s.snapshot?.tasks[0]?.taskId === '准备')
  expect(
    (await b.service.command({ type: 'publish', action: 'review.requested', taskId: '准备' })).error
  ).toBe('denied')
  await a.service.command({ type: 'publish', taskId: '准备', action: 'review.requested' })
  await a.service.command({ type: 'role', id, role: 'reviewer' })
  const review = await until(b.service, (s) => s.role === 'reviewer' && s.reviews?.length === 1)
  const reviewId = review.reviews![0]!.reviewId
  expect(
    (
      await b.service.command({
        type: 'publish',
        taskId: '准备',
        action: 'review.completed',
        reviewId
      })
    ).error
  ).toBeUndefined()
  await until(a.service, (s) => s.snapshot?.tasks[0]?.reviews.completed === 1)
  await a.service.command({ type: 'stop' })
  await until(b.service, (s) => !s.snapshot && s.mode === 'reconnecting')
  await a.restart()
  expect((await a.service.command({ type: 'status' })).mode).toBe('disconnected')
  expect((await a.service.command({ type: 'resume' })).mode).toBe('hosting')
  await until(b.service, (s) => s.snapshot?.tasks[0]?.reviews.completed === 1)
  await b.restart()
  await until(b.service, (s) => s.role === 'reviewer' && s.mode === 'connected')
  await a.service.command({ type: 'remove', id })
  await until(b.service, (s) => s.mode === 'disconnected' && s.error === 'denied' && !s.snapshot)
  await b.service.command({ type: 'leave' })
  await b.restart()
  expect((await b.service.command({ type: 'status' })).mode).toBe('idle')
  await a.service.command({ type: 'leave' })
  const fresh = await a.service.command(hostRequest)
  expect(fresh.snapshot?.summary.total).toBe(0)
  expect(fresh.members).toEqual([])
}, 30000)
