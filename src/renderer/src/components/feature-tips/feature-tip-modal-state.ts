import { isCapabilityEnabledForBuildProfile } from '../../../../shared/corporate-build-profile'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { FeatureInteractionState } from '../../../../shared/feature-interactions'
import {
  FEATURE_TIPS,
  getCompletedFeatureTipIds,
  getOrderedUnseenFeatureTips,
  isFeatureTipId,
  type FeatureTip,
  type FeatureTipId
} from '../../../../shared/feature-tips'

export function isFeatureTipAvailable(tip: FeatureTip): boolean {
  return tip.id !== 'voice-dictation' || isCapabilityEnabledForBuildProfile('speech')
}

export function getFeatureTipForModal(args: {
  cliInstalled: boolean
  modalData: Record<string, unknown>
  seenTipIds: readonly FeatureTipId[]
  featureInteractions: FeatureInteractionState
  settings: { voice?: GlobalSettings['voice'] } | null | undefined
}): FeatureTip | null {
  const modalTipId = isFeatureTipId(args.modalData.tipId) ? args.modalData.tipId : null
  if (modalTipId) {
    return FEATURE_TIPS.find((tip) => tip.id === modalTipId && isFeatureTipAvailable(tip)) ?? null
  }

  const pendingTips = getOrderedUnseenFeatureTips({
    seenTipIds: new Set(args.seenTipIds),
    completedTipIds: getCompletedFeatureTipIds({
      cliInstalled: args.cliInstalled,
      voiceDictationEnabled: args.settings?.voice?.enabled === true,
      featureInteractions: args.featureInteractions
    })
  })

  return pendingTips.find(isFeatureTipAvailable) ?? null
}
