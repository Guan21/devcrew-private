export const BETA_PRODUCT_NAME = 'DevCrew Beta'
export const BETA_APP_ID = 'dev.devcrew.beta'

export function isInternalBeta(): boolean {
  return (globalThis as { __DEVCREW_INTERNAL_BETA__?: boolean }).__DEVCREW_INTERNAL_BETA__ === true
}
