import { isShareablePath, MAX_SHARED_PATHS, type LanCollaboration } from './lan-collaboration'

export type LanChangeImpact = {
  sourceTaskId: string
  taskId: string
  ownerId: string
  path: string
  kind: 'module' | 'api' | 'type' | 'schema' | 'package' | 'dependency'
  basis: 'directory' | 'dependency'
}

const manifests = new Set([
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'cargo.toml',
  'cargo.lock',
  'go.mod',
  'go.sum',
  'pyproject.toml',
  'requirements.txt',
  'poetry.lock',
  'uv.lock',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'gemfile',
  'gemfile.lock',
  'composer.json',
  'composer.lock'
])

// A filename is a hint to review a dependency, never proof that its contract changed.
function potentialKind(path: string): LanChangeImpact['kind'] {
  const file = path.slice(path.lastIndexOf('/') + 1)
  if (manifests.has(file.toLowerCase())) {
    return 'package'
  }
  const tokens = path
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .split(/[./_-]/)
  if (
    tokens.some((t) =>
      ['schema', 'schemas', 'migration', 'migrations', 'prisma', 'sql'].includes(t)
    )
  ) {
    return 'schema'
  }
  if (
    /\.d\.[cm]?ts$/i.test(file) ||
    tokens.some((t) => ['type', 'types', 'interface', 'interfaces'].includes(t))
  ) {
    return 'type'
  }
  if (
    tokens.some((t) =>
      ['api', 'apis', 'openapi', 'swagger', 'contract', 'contracts', 'proto', 'graphql'].includes(t)
    )
  ) {
    return 'api'
  }
  return 'dependency'
}

function directory(path: string) {
  return path.slice(0, path.lastIndexOf('/') + 1)
}

export function lanChangeImpacts(live: LanCollaboration): LanChangeImpact[] {
  if (!live.ownership?.assignments.length) {
    return []
  }
  const owners = new Map(live.ownership.assignments.map((a) => [a.taskId, a.deviceId]))
  const shares = live.activity.flatMap(({ taskId, deviceId, paths }) => {
    if (owners.has(taskId) && owners.get(taskId) !== deviceId) {
      return []
    }
    return paths.filter(isShareablePath).map((path) => ({ taskId, deviceId, path }))
  })
  const links = live.dependencies?.links ?? []
  const result: LanChangeImpact[] = []
  for (const taskId of [...owners.keys()].sort()) {
    const ownerId = owners.get(taskId)!
    const upstream = new Set(
      links.filter((link) => link.taskId === taskId).map((link) => link.dependsOn)
    )
    const downstream = new Set(
      links.filter((link) => link.dependsOn === taskId).map((link) => link.taskId)
    )
    const ownPaths = new Set(shares.filter((s) => s.taskId === taskId).map((s) => s.path))
    const directories = new Set([...ownPaths].map(directory).filter(Boolean))
    const rows = new Map<string, LanChangeImpact>()
    for (const { taskId: sourceTaskId, deviceId, path } of shares) {
      if (sourceTaskId === taskId) {
        continue
      }
      const linked = upstream.has(sourceTaskId)
      if (
        !linked &&
        (deviceId === ownerId ||
          downstream.has(sourceTaskId) ||
          ownPaths.has(path) ||
          !directories.has(directory(path)))
      ) {
        continue
      }
      const basis = linked ? 'dependency' : 'directory'
      const key = JSON.stringify([basis, sourceTaskId, path])
      rows.set(key, {
        taskId,
        ownerId,
        sourceTaskId,
        path,
        basis,
        kind: linked ? potentialKind(path) : 'module'
      })
    }
    // Cap per recipient task so unrelated busy modules cannot crowd it out.
    for (const key of [...rows.keys()].sort().slice(0, MAX_SHARED_PATHS)) {
      result.push(rows.get(key)!)
    }
  }
  return result
}
