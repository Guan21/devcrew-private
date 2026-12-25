import type { LanIdentity, LanSaved } from './identity'
import type { TeamChannel } from './secure-socket'
import * as protocol from './protocol'
import type { Failure } from './protocol'

export class Rejected extends Error {
  constructor(readonly reason: Failure) {
    super('Team connection unavailable')
  }
}

type Device = ReturnType<typeof protocol.principal>
export function challengeBytes(frame: unknown, projectId: string, device: Device) {
  const { bytes } = protocol.challenge.parse(frame)
  const raw = Buffer.from(bytes, 'base64')
  const proof = protocol.proofBody.parse(JSON.parse(raw.toString('utf8')))
  if (
    raw.toString('base64') !== bytes ||
    !raw.equals(Buffer.from(JSON.stringify(proof))) ||
    proof.projectId !== projectId ||
    proof.clientId !== device.clientId ||
    proof.actorId !== device.actorId
  ) {
    throw new Rejected('invalid')
  }
  return raw
}

export async function signWithin(identity: LanIdentity, channel: TeamChannel, bytes: Uint8Array) {
  const stopped = Promise.withResolvers<never>()
  const stop = () => stopped.reject(new Rejected('network'))
  const timer = setTimeout(stop, 5000)
  channel.signal.addEventListener('abort', stop, { once: true })
  try {
    const signed = await Promise.race([identity.sign(bytes), stopped.promise])
    return Buffer.from(signed).toString('base64')
  } finally {
    clearTimeout(timer)
    channel.signal.removeEventListener('abort', stop)
  }
}

export async function sendHello(
  identity: LanIdentity,
  link: TeamChannel,
  team: NonNullable<LanSaved['joined']>,
  version: string,
  secret: string | undefined,
  check: () => void
) {
  const enrollment =
    secret === undefined
      ? undefined
      : await signWithin(identity, link, protocol.enrollmentBytes(team, identity.publicKey, secret))
  check()
  link.send(
    protocol.hello.parse({
      type: 'hello',
      ...(protocol.isLiveProtocol(version) ? { live: true } : {}),
      ...(protocol.supportsOverlaps(version) ? { overlap: true } : {}),
      teamId: team.teamId,
      name: team.deviceName,
      publicKey: identity.publicKey,
      secret,
      enrollment
    })
  )
}
