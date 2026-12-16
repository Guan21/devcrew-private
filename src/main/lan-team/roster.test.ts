import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { it, expect } from 'vitest'
import { openOfflineTeamProjectJournal } from '../offline-team-project-journal'
import { teamScope, principal } from './protocol'

it('restricts reconciliation to LAN device roles in the selected project and preserves other memberships', () => {
  const directory = mkdtempSync(join(tmpdir(), 'lan-scope-'))
  const journal = openOfflineTeamProjectJournal(join(directory, 'test.sqlite'))
  const host = principal('host')
  const device = principal('device')
  const team = teamScope({ teamId: 'alpha', hostKey: 'key' })
  const otherTeam = teamScope({ teamId: 'beta', hostKey: 'key' })
  const otherProject = { ...team, projectId: 'other' }
  const separate = { actorId: 'operator', clientId: 'test' }
  try {
    journal.setTeamMember(team, host, true)
    journal.setProjectRole(team, host, 'tech-lead')
    journal.setTeamMember(team, separate, true)
    journal.setProjectRole(team, separate, 'reviewer')
    journal.setTeamMember(otherTeam, device, true)
    journal.setProjectRole(otherTeam, device, 'reviewer')
    journal.setTeamMember(team, device, true)
    journal.setProjectRole(team, device, 'member')
    journal.setProjectRole(otherProject, device, 'reviewer')
    journal.syncLanMembers(team, host, [])
    expect(journal.describeMembership(team.projectId, device)).toBeNull()
    expect(journal.describeMembership(team.projectId, separate)).toMatchObject({
      role: 'reviewer',
      active: true
    })
    expect(journal.describeMembership(otherTeam.projectId, device)).toMatchObject({
      role: 'reviewer',
      active: true
    })
    expect(journal.describeMembership(otherProject.projectId, device)).toMatchObject({
      role: 'reviewer',
      active: true
    })
  } finally {
    journal.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('refuses a host in its own member list and cannot grant admin or act for another team', () => {
  const directory = mkdtempSync(join(tmpdir(), 'lan-scope-'))
  const journal = openOfflineTeamProjectJournal(join(directory, 'test.sqlite'))
  const host = principal('host')
  const guest = principal('guest')
  const team = teamScope({ teamId: 'alpha', hostKey: 'key' })
  try {
    journal.setTeamMember(team, host, true)
    journal.setProjectRole(team, host, 'tech-lead')
    expect(() => journal.syncLanMembers(team, host, [{ ...host, role: 'tech-lead' }])).toThrow()
    expect(() =>
      journal.syncLanMembers(team, host, [{ ...guest, role: 'admin' as never }])
    ).toThrow()
    expect(() => journal.syncLanMembers({ ...team, teamId: 'beta' }, host, [])).toThrow()
    journal.setTeamMember(team, guest, true)
    journal.setProjectRole(team, guest, 'admin')
    expect(() => journal.syncLanMembers(team, host, [{ ...guest, role: 'member' }])).toThrow()
    expect(journal.describeMembership(team.projectId, guest)).toMatchObject({
      role: 'admin',
      active: true
    })
  } finally {
    journal.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it.each(['retained', 'cleared', 'never granted'])(
  'does not revive an operator-disabled member when syncing another role (%s LAN role)',
  (prior) => {
    const directory = mkdtempSync(join(tmpdir(), 'lan-disabled-'))
    const journal = openOfflineTeamProjectJournal(join(directory, 'test.sqlite'))
    const host = principal('host')
    const member = principal('member')
    const peer = principal('peer')
    const team = teamScope({ teamId: 'alpha', hostKey: 'key' })
    const other = { ...team, projectId: 'other' }
    try {
      journal.setTeamMember(team, host, true)
      journal.setProjectRole(team, host, 'tech-lead')
      const role = { ...member, role: 'member' as const }
      if (prior !== 'never granted') {
        journal.syncLanMembers(team, host, [role])
        journal.setProjectRole(other, member, 'reviewer')
      }
      journal.setTeamMember(team, member, false)
      if (prior === 'cleared') {
        journal.syncLanMembers(team, host, [])
      }
      expect(() =>
        journal.syncLanMembers(team, host, [{ ...peer, role: 'member' }, role])
      ).toThrow()
      expect(journal.describeMembership(team.projectId, peer)).toBeNull()
      if (prior !== 'never granted') {
        expect(journal.describeMembership(other.projectId, member)).toMatchObject({ active: false })
      }
      journal.setTeamMember(team, member, true)
      journal.syncLanMembers(team, host, [role])
      expect(journal.describeMembership(team.projectId, member)).toMatchObject({
        active: true,
        role: 'member'
      })
    } finally {
      journal.close()
      rmSync(directory, { recursive: true, force: true })
    }
  }
)

it('allows a host to admit a previously removed LAN-only member again', () => {
  const directory = mkdtempSync(join(tmpdir(), 'lan-readmit-'))
  const journal = openOfflineTeamProjectJournal(join(directory, 'test.sqlite'))
  const host = principal('host')
  const member = { ...principal('member'), role: 'member' as const }
  const team = teamScope({ teamId: 'alpha', hostKey: 'key' })
  try {
    journal.setTeamMember(team, host, true)
    journal.setProjectRole(team, host, 'tech-lead')
    journal.syncLanMembers(team, host, [member])
    journal.syncLanMembers(team, host, [])
    journal.syncLanMembers(team, host, [member])
    expect(journal.describeMembership(team.projectId, member)).toMatchObject({
      active: true,
      role: 'member'
    })
  } finally {
    journal.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
