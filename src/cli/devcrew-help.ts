import { isCliCommandEnabledForBuildProfile } from '../shared/corporate-build-profile'
import { findCommandSpec, isCommandGroup, type CommandSpec } from './args'
import { printHelp } from './help'

export function printDevCrewHelp(specs: CommandSpec[], path: string[]): boolean {
  const visible = specs.filter(
    (spec) => !spec.hidden && isCliCommandEnabledForBuildProfile(spec.path, 'devcrew')
  )
  const groups = new Set(visible.map((spec) => spec.path[0]))
  if (path.length === 0) {
    console.log(['DevCrew CLI', 'Usage: orca <command> --help', ...groups].join('\n'))
    return true
  }
  if (!findCommandSpec(visible, path) && !(groups.has(path[0]) && isCommandGroup(path))) {
    console.log('Command unavailable in DevCrew.')
    return false
  }
  printHelp(visible, path)
  return true
}
