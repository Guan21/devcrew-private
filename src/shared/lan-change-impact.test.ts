import { expect, it } from 'vitest'
import { lanChangeImpacts } from './lan-change-impact'
import { MAX_SHARED_PATHS, type LanActivity, type LanCollaboration } from './lan-collaboration'

const alice = 'a'.repeat(24)
const bob = 'b'.repeat(24)
function activity(deviceId: string, taskId: string, paths: string[]): LanActivity {
  return { deviceId, taskId, paths, agent: 'manual', phase: 'working' }
}
function view(paths: string[]): LanCollaboration {
  return {
    sessionId: '24b1539c-688a-4ebb-8190-bf07b0f29e10',
    activity: [activity(alice, 'auth', paths)],
    peers: [alice],
    inbox: [],
    ownership: {
      revision: 2,
      assignments: [
        { taskId: 'auth', deviceId: alice, revision: 1 },
        { taskId: 'pay', deviceId: bob, revision: 2 }
      ]
    },
    dependencies: { revision: 1, links: [{ taskId: 'pay', dependsOn: 'auth' }] }
  }
}

it.each([
  ['src/api/users.ts', 'api'],
  ['src/contracts/user.ts', 'api'],
  ['OpenAPI.yaml', 'api'],
  ['src/AuthApi.ts', 'api'],
  ['src/user.types.ts', 'type'],
  ['src/user.d.ts', 'type'],
  ['src/types/customer.ts', 'type'],
  ['db/migrations/001.sql', 'schema'],
  ['prisma/schema.prisma', 'schema'],
  ['db/schema.ts', 'schema'],
  ['app/package.json', 'package'],
  ['pnpm-lock.yaml', 'package'],
  ['Cargo.toml', 'package'],
  ['capital.ts', 'dependency'],
  ['src/typestyle.ts', 'dependency']
])('routes potential impact of %s to the downstream task owner', (path, kind) => {
  expect(lanChangeImpacts(view([path]))).toEqual([
    { sourceTaskId: 'auth', taskId: 'pay', ownerId: bob, path, kind, basis: 'dependency' }
  ])
})

it('prefers direct links and removes withdrawn, reassigned or unowned evidence', () => {
  const live = view(['src/auth.ts'])
  live.activity.push(activity(bob, 'pay', ['src/pay.ts']))
  expect(lanChangeImpacts(live)).toEqual([
    expect.objectContaining({ basis: 'dependency', ownerId: bob })
  ])
  expect(lanChangeImpacts({ ...live, ownership: undefined })).toEqual([])
  expect(lanChangeImpacts({ ...live, activity: live.activity.slice(1) })).toEqual([])
  live.ownership!.assignments[0]!.deviceId = 'c'.repeat(24)
  expect(lanChangeImpacts(live)).toEqual([])
  live.ownership!.assignments = []
  expect(lanChangeImpacts(live)).toEqual([])
})

it('notifies both owners about different files in a matching directory only', () => {
  const live = view([
    'src/x/a.ts',
    'common.ts',
    'src/y/shared.ts',
    'Src/Z/lib.ts',
    'src/x/nested/sub.ts'
  ])
  live.dependencies = { revision: 2, links: [] }
  live.activity.push(
    activity(bob, 'pay', ['src/x/b.ts', 'app.ts', 'src/y/shared.ts', 'src/Z/file.ts'])
  )
  const impacts = lanChangeImpacts(live)
  expect(impacts).toEqual([
    {
      sourceTaskId: 'pay',
      taskId: 'auth',
      ownerId: alice,
      path: 'src/x/b.ts',
      kind: 'module',
      basis: 'directory'
    },
    {
      sourceTaskId: 'auth',
      taskId: 'pay',
      ownerId: bob,
      path: 'src/x/a.ts',
      kind: 'module',
      basis: 'directory'
    }
  ])
  live.activity.reverse()
  expect(lanChangeImpacts(live)).toEqual(impacts)
})

it('does not infer impacts from the same device, the same task or nonshareable paths', () => {
  const live = view(['src/a.ts', 'src/.env', '../hidden', 'src\\a.ts', '/absolute.ts'])
  live.dependencies = undefined
  live.activity.push(activity(alice, 'other', ['src/b.ts']), activity(bob, 'auth', ['src/c.ts']))
  expect(lanChangeImpacts(live)).toEqual([])
  expect(lanChangeImpacts(view(['src/.env', '../hidden', 'src\\a.ts', '/absolute.ts']))).toEqual([])
})

it('bounds each downstream task independently, without repeating paths or depending on sender order', () => {
  const paths = Array.from({ length: MAX_SHARED_PATHS }, (_, i) => `src/${i}.ts`)
  const live = view(paths)
  live.dependencies!.links.push(
    { taskId: 'pay', dependsOn: 'web' },
    { taskId: 'reports', dependsOn: 'web' }
  )
  live.dependencies!.revision = 3
  live.ownership!.assignments.push({ taskId: 'reports', deviceId: bob, revision: 3 })
  live.ownership!.revision = 3
  live.activity.push(
    activity('c'.repeat(24), 'web', ['src/web.ts']),
    activity('d'.repeat(24), 'web', ['src/web.ts'])
  )
  const first = lanChangeImpacts(live)
  expect(first.filter((row) => row.taskId === 'pay')).toHaveLength(MAX_SHARED_PATHS)
  expect(first.filter((row) => row.taskId === 'reports')).toHaveLength(1)
  live.activity.reverse()
  live.dependencies!.links.reverse()
  live.ownership!.assignments.reverse()
  paths.reverse()
  expect(lanChangeImpacts(live)).toEqual(first)
})
