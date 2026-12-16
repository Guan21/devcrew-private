// Observe only after failure, without persisting dialog content or changing selection.
export async function observeTeamPanel(page) {
  try {
    if (page.isClosed()) {
      return 'MAP_CLOSED'
    }
    if ((await page.getByRole('dialog').count()) > 0) {
      return 'MAP_DIALOG'
    }
    const tab = page.getByRole('tab', { name: 'Team', exact: true })
    const selected = await tab.getAttribute('aria-selected', { timeout: 1500 }).catch(() => null)
    if (selected === 'false') {
      return 'MAP_INACTIVE'
    }
    if (selected !== 'true') {
      return 'MAP_TAB_UNKNOWN'
    }
    const panel = page.getByRole('tabpanel', { name: 'Team', exact: true })
    return (await panel.isVisible()) ? 'MAP_VISIBLE_LATE' : 'MAP_HIDDEN'
  } catch {
    return 'MAP_INSPECTION_FAILED'
  }
}
