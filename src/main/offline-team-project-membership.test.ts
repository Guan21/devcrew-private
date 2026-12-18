import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { prepareOfflineTeamMembership, type TeamRole } from './offline-team-project-membership'

const scope = { organizationId: 'org-a', teamId: 'team-a', projectId: 'project-a' }
const { projectId } = scope
const who = { actorId: 'Alice', clientId: 'desktop-a' }
const roles = ['member', 'reviewer', 'tech-lead', 'admin'] as const
const cleanup: (() => void)[] = []

function open(file = ':memory:') {
  const database = new DatabaseSync(file)
  const lifetime = new AbortController()
  cleanup.unshift(() => {
    lifetime.abort()
    database.close()
  })
  return { database, lifetime, ...prepareOfflineTeamMembership(database, lifetime.signal) }
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0)) {
    close()
  }
})

it.each(roles)('requires both membership layers and binds %s to its exact principal', (role) => {
  const access = open()
  expect(access.isScoped(projectId)).toBe(false)
  expect(access.bind(projectId, who)).toBeNull()
  expect(() => access.setProjectRole(scope, who, role)).toThrow()
  expect(access.isScoped(projectId)).toBe(false)
  access.setTeamMember(scope, who, true)
  expect(access.bind(projectId, who)).toBeNull()
  expect(() => access.setProjectRole({ ...scope, teamId: 'other' }, who, role)).toThrow()
  expect(() => access.setProjectRole({ ...scope, organizationId: 'other' }, who, role)).toThrow()
  access.setProjectRole(scope, who, role)
  expect(access.describe(projectId, who)).toEqual({
    ...scope,
    ...who,
    role,
    active: true,
    lastSeenAt: null,
    teamRevision: 1,
    projectRevision: 1
  })
  expect(access.isScoped(projectId)).toBe(true)
  for (const foreign of [
    { ...who, actorId: 'alice' },
    { ...who, clientId: 'desktop-b' }
  ]) {
    expect(access.bind(projectId, foreign)).toBeNull()
    expect(access.describe(projectId, foreign)).toBeNull()
  }
  let current = false
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1234567890123)
  expect(access.bind(projectId, who, () => current)).toBeNull()
  expect(access.describe(projectId, who)?.lastSeenAt).toBeNull()
  current = true
  const session = access.bind(projectId, who, () => current)!
  expect(session(projectId)).toEqual({ ...scope, ...who, role, canPublish: true })
  expect(session('other')).toBeUndefined()
  expect(access.describe(projectId, who)?.lastSeenAt).toBe(1234567890123)
  clock.mockReturnValue(1234567890124)
  current = false
  expect(session(projectId)).toBeUndefined()
  expect(access.bind(projectId, who, () => current)).toBeNull()
  expect(access.describe(projectId, who)?.lastSeenAt).toBe(1234567890123)
  current = true
  expect(access.bind(projectId, who)).not.toBeNull()
  expect(access.describe(projectId, who)?.lastSeenAt).toBe(1234567890124)
  access.lifetime.abort()
  expect(session(projectId)).toBeUndefined()
  expect(access.bind(projectId, who)).toBeNull()
  expect(access.describe(projectId, who)).toBeNull()
  expect(() => access.setTeamMember(scope, who, true)).toThrow()
})

it('retires every prior binding across connections, including revoke and restore', () => {
  const directory = mkdtempSync(join(tmpdir(), 'team-roles-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'members.db')
  const admin = open(path)
  const reader = open(path)
  admin.setTeamMember(scope, who, true)
  admin.setProjectRole(scope, who, 'reviewer')
  const initial = reader.bind(projectId, who)!
  admin.setTeamMember(scope, who, true)
  admin.setProjectRole(scope, who, 'reviewer')
  expect(initial(projectId)?.role).toBe('reviewer')
  admin.setProjectRole(scope, who, 'member')
  expect(initial(projectId)).toBeUndefined()
  admin.setProjectRole(scope, who, 'reviewer')
  expect(initial(projectId)).toBeUndefined()
  expect(reader.describe(projectId, who)).toMatchObject({ teamRevision: 1, projectRevision: 3 })
  const assigned = reader.bind(projectId, who)!
  admin.setTeamMember(scope, who, false)
  expect(reader.describe(projectId, who)).toMatchObject({ active: false, role: 'reviewer' })
  expect(reader.bind(projectId, who)).toBeNull()
  expect(() => admin.setProjectRole(scope, who, 'admin')).toThrow()
  admin.setTeamMember(scope, who, true)
  expect(assigned(projectId)).toBeUndefined()
  expect(reader.describe(projectId, who)).toMatchObject({ teamRevision: 3, projectRevision: 3 })
  const restored = reader.bind(projectId, who)!
  expect(restored(projectId)?.role).toBe('reviewer')
  admin.setProjectRole(scope, who, null)
  expect(reader.describe(projectId, who)).toBeNull()
  expect(reader.bind(projectId, who)).toBeNull()
  expect(reader.isScoped(projectId)).toBe(true)
  admin.setProjectRole(scope, who, 'reviewer')
  expect(restored(projectId)).toBeUndefined()
  const reopened = open(path)
  expect(reopened.describe(projectId, who)?.role).toBe('reviewer')
})

it('never reassigns a project, even after the last role has been removed', () => {
  const access = open()
  const other = { ...scope, organizationId: 'org-b' }
  access.setTeamMember(scope, who, true)
  access.setTeamMember(other, who, true)
  access.setProjectRole(scope, who, 'member')
  expect(() => access.setProjectRole(other, who, null)).toThrow()
  access.setProjectRole(scope, who, null)
  expect(() => access.setProjectRole(other, who, 'admin')).toThrow()
  expect(() => access.set(projectId, who, 'publish')).toThrow()
  expect(access.bind(projectId, who)).toBeNull()
})

it('preserves legacy revocation and refuses projects with pre-existing access or history', () => {
  const access = open()
  access.database.exec(
    "CREATE TABLE team_project_events(project_id TEXT); INSERT INTO team_project_events VALUES ('older')"
  )
  access.set(projectId, who, 'read')
  const old = access.bind(projectId, who)!
  expect(old(projectId)).toEqual({ ...who, projectId, canPublish: false })
  access.set(projectId, who, 'revoked')
  access.set(projectId, who, 'publish')
  expect(old(projectId)).toBeUndefined()
  expect(access.bind(projectId, who)?.(projectId)?.canPublish).toBe(true)
  access.setTeamMember(scope, who, true)
  expect(() => access.setProjectRole(scope, who, 'member')).toThrow()
  expect(() => access.setProjectRole({ ...scope, projectId: 'older' }, who, 'member')).toThrow()
  expect(access.isScoped(projectId)).toBe(false)
  expect(access.isScoped('older')).toBe(false)
})

it('rejects invalid role, active state and malformed or ambiguous identifiers', () => {
  const access = open()
  access.setTeamMember(scope, who, true)
  for (const value of ['', ' ', ' leading', 'trailing ', 'a\0b', 'a\nb', 'a\u0085b', 'a\ud800b']) {
    expect(() => access.setTeamMember({ ...scope, organizationId: value }, who, true)).toThrow()
    expect(() => access.setTeamMember({ ...scope, teamId: value }, who, true)).toThrow()
    expect(() => access.setProjectRole({ ...scope, projectId: value }, who, 'member')).toThrow()
    expect(() => access.setTeamMember(scope, { ...who, actorId: value }, true)).toThrow()
    expect(() => access.setTeamMember(scope, { ...who, clientId: value }, true)).toThrow()
    expect(access.bind(value, who)).toBeNull()
  }
  expect(() => access.setTeamMember(scope, who, 1 as unknown as boolean)).toThrow()
  expect(() => access.setProjectRole(scope, who, 'owner' as TeamRole)).toThrow()
  expect(access.isScoped(projectId)).toBe(false)
})

it('preserves the caller transaction on rollback', () => {
  const access = open()
  access.database.exec('BEGIN IMMEDIATE')
  access.setTeamMember(scope, who, true)
  access.setProjectRole(scope, who, 'admin')
  expect(access.bind(projectId, who)?.(projectId)?.role).toBe('admin')
  access.database.exec('ROLLBACK')
  expect(access.isScoped(projectId)).toBe(false)
  expect(access.bind(projectId, who)).toBeNull()
})
