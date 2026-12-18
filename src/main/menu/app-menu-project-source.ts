import type { RegisterAppMenuOptions } from './app-menu-register-options'

export function projectSourceSelectionMenuItems(
  options: RegisterAppMenuOptions,
  corporate: boolean
): Electron.MenuItemConstructorOptions[] {
  if (corporate) {
    return []
  }
  return [
    ...(options.onSelectProjectSource
      ? [
          {
            label: 'Select GitHub Project Source...',
            click: (_item: Electron.MenuItem, window: Electron.BaseWindow | undefined) =>
              options.onSelectProjectSource?.(window)
          }
        ]
      : []),
    ...(options.onExportOfflineContext
      ? [
          {
            label: 'Export Offline Task Context...',
            click: (_item: Electron.MenuItem, window: Electron.BaseWindow | undefined) =>
              options.onExportOfflineContext?.(window)
          },
          {
            label: 'Revoke Context Export',
            click: (_item: Electron.MenuItem, window: Electron.BaseWindow | undefined) =>
              options.onRevokeOfflineContext?.(window)
          }
        ]
      : [])
  ]
}
