import { describe, expect, it, vi } from 'vitest'
import type { RegisterAppMenuOptions } from './app-menu-register-options'
import { projectSourceSelectionMenuItems } from './app-menu-project-source'

describe('offline Context native menu', () => {
  it('connects explicit export and revoke actions and omits them for Corporate', () => {
    const exportContext = vi.fn()
    const revoke = vi.fn()
    const options = {
      onExportOfflineContext: exportContext,
      onRevokeOfflineContext: revoke
    } as unknown as RegisterAppMenuOptions
    const items = projectSourceSelectionMenuItems(options, false)
    expect(items.map((item) => item.label)).toEqual([
      'Export Offline Task Context...',
      'Revoke Context Export'
    ])
    const window = {} as Electron.BrowserWindow
    const menuItem = {} as Electron.MenuItem
    const event = {} as Electron.KeyboardEvent
    items[0]!.click?.(menuItem, window, event)
    items[1]!.click?.(menuItem, window, event)
    expect(exportContext).toHaveBeenCalledWith(window)
    expect(revoke).toHaveBeenCalledWith(window)
    expect(projectSourceSelectionMenuItems(options, true)).toEqual([])
  })
})
