import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  getOrcaBuildProfile,
  normalizeOrcaBuildProfile,
  type OrcaBuildProfile
} from '../shared/corporate-build-profile'

type CliPackageMetadata = {
  orcaBuildProfile?: unknown
  devcrewInternalBeta?: unknown
}

function readCliMetadata(packageJsonPath: string): CliPackageMetadata | null {
  try {
    return JSON.parse(readFileSync(packageJsonPath, 'utf8')) as CliPackageMetadata
  } catch {
    return null
  }
}

export function isPackagedCliBeta(
  packageJsonPath = join(__dirname, '..', 'package.json')
): boolean {
  return readCliMetadata(packageJsonPath)?.devcrewInternalBeta === true
}

export function resolveCliBuildProfile(
  env: Record<string, string | undefined> = process.env,
  packageJsonPath = join(__dirname, '..', 'package.json')
): OrcaBuildProfile {
  const metadata = readCliMetadata(packageJsonPath)
  const marker = metadata?.orcaBuildProfile
  const packagedProfile = marker === undefined ? null : normalizeOrcaBuildProfile(marker)
  if (packagedProfile === 'corporate') {
    return 'corporate'
  }
  if (metadata?.devcrewInternalBeta === true) {
    return 'devcrew'
  }
  if (env.ORCA_BUILD_PROFILE !== undefined) {
    return normalizeOrcaBuildProfile(env.ORCA_BUILD_PROFILE)
  }
  return packagedProfile ?? getOrcaBuildProfile()
}
