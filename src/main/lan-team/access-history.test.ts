import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, onTestFinished } from 'vitest'
import { openOfflineTeamProjectJournal } from '../offline-team-project-journal'
import { principal, teamScope } from './protocol'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'audit-'))
  const path = join(root, 'journal.sqlite')
  const journal = openOfflineTeamProjectJournal(path)
  const other = openOfflineTeamProjectJournal(path)
  onTestFinished(() => {
    other.close()
    journal.close()
    rmSync(root, { recursive: true, force: true })
  })
  const scope = teamScope({ hostKey: 'host', teamId: 'team' })
  const owner = principal('owner')
  const device = principal('original')
  journal.setTeamMember(scope, owner, true)
  journal.setProjectRole(scope, owner, 'tech-lead')
  return { scope, owner, device, journal, other }
}

it('limits the local host view by scope, operator and event count', () => {
  const { scope, owner, device, journal } = setup()
  const second = teamScope({ hostKey: 'host', teamId: 'other' })
  journal.setTeamMember(second, owner, true)
  journal.setProjectRole(second, owner, 'tech-lead')
  journal.syncLanMembers(second, owner, [{ ...device, role: 'member' }])
  for (let i = 0; i < 21; i++) {
    journal.syncLanMembers(scope, owner, [
      { ...device, role: i % 2 === 0 ? 'tech-lead' : 'reviewer' }
    ])
  }
  const history = journal.readLanAccessHistory(scope, owner)!
  expect(history.entries).toHaveLength(20)
  expect(history.hasMore).toBe(true)
  expect(history.entries[0].role).toBe('tech-lead')
  expect(
    history.entries.every(
      (row, i) =>
        row.operatorId === owner.clientId &&
        row.deviceId === device.clientId &&
        row.sequence === history.entries[0].sequence - i
    )
  ).toBe(true)
  expect(journal.readLanAccessHistory(second, owner)?.entries).toHaveLength(1)
  expect(journal.readLanAccessHistory({ ...scope, teamId: 'other' }, owner)).toBeUndefined()
  expect(journal.readLanAccessHistory(scope, device)?.entries ?? []).toEqual([])
})

it('does not let a stale roster undo a project administrator revocation or role restriction', async () => {
  const { scope, owner, device, journal, other } = setup()
  const member = { ...device, role: 'member' as const }
  journal.syncLanMembers(scope, owner, [member])
  const admin = { actorId: 'admin', clientId: 'device' }
  const keys = generateKeyPairSync('ed25519')
  other.setTeamMember(scope, admin, true)
  other.setProjectRole(scope, admin, 'admin')
  other.registerDevice(admin, keys.publicKey)
  const { client } = (await other.authenticateMember(
    scope.projectId,
    admin,
    async (bytes) => sign(null, bytes, keys.privateKey),
    () => true
  ))!
  const peer = principal('peer')
  expect(client.setRole(scope.projectId, device, null)).toBe(true)
  journal.syncLanMembers(scope, owner, [member, { ...peer, role: 'reviewer' }])
  expect(journal.describeMembership(scope.projectId, device)).toBeNull()
  expect(journal.describeMembership(scope.projectId, peer)?.role).toBe('reviewer')
  expect(client.setRole(scope.projectId, device, 'reviewer')).toBe(true)
  journal.syncLanMembers(scope, owner, [member, { ...peer, role: 'member' }])
  expect(journal.describeMembership(scope.projectId, device)?.role).toBe('reviewer')
  expect(
    journal
      .readLanAccessHistory(scope, owner)
      ?.entries.filter((e) => e.deviceId === device.clientId)
  ).toHaveLength(1)
})

it('preserves restrictions set by the project operator before an unrelated roster change', () => {
  const { scope, owner, device, journal, other } = setup()
  const stale = { ...device, role: 'tech-lead' as const }
  journal.syncLanMembers(scope, owner, [stale])
  other.setProjectRole(scope, device, 'reviewer')
  journal.syncLanMembers(scope, owner, [stale])
  expect(journal.describeMembership(scope.projectId, device)?.role).toBe('reviewer')
  other.setProjectRole(scope, device, null)
  journal.syncLanMembers(scope, owner, [stale])
  expect(journal.describeMembership(scope.projectId, device)).toBeNull()
})
