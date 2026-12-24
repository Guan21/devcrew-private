import {
  getOrcaBuildProfile,
  isCapabilityEnabledForBuildProfile,
  type CorporateBuildCapability,
  type OrcaBuildProfile
} from '../../../../shared/corporate-build-profile'

const SETTINGS_SECTION_CAPABILITY: Partial<Record<string, CorporateBuildCapability>> = {
  'computer-use': 'computer-use',
  'mobile-emulator': 'emulator',
  mobile: 'mobile',
  linear: 'linear',
  'orca-account': 'cloud-relay',
  plugins: 'plugins',
  servers: 'cloud-relay',
  'share-skills': 'skills',
  ssh: 'ssh-remote',
  voice: 'speech'
}

export function isSettingsSectionEnabled(
  id: string,
  profile: OrcaBuildProfile = getOrcaBuildProfile()
): boolean {
  const capability = SETTINGS_SECTION_CAPABILITY[id]
  return capability === undefined || isCapabilityEnabledForBuildProfile(capability, profile)
}
