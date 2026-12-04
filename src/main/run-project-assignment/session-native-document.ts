import type { BrowserWindow, IpcMainInvokeEvent, WebFrameMain } from 'electron'

// The existing packaged Source verifier excludes development; this is isolated-profile identity only.
export class SessionNativeDocument {
  private readonly contents: Electron.WebContents
  private readonly session: Electron.Session
  private frame: WebFrameMain | null = null
  private token: object | null = null
  private disposed = false
  private readonly retire = (): void => {
    this.token = null
    this.frame = null
    this.invalidated()
  }
  private readonly loaded = (): void => {
    this.retire()
    if (
      !this.disposed &&
      !this.window.isDestroyed() &&
      !this.contents.isDestroyed() &&
      this.contents.session === this.session &&
      this.contents.getURL() === this.exactURL &&
      this.contents.mainFrame.url === this.exactURL
    ) {
      this.frame = this.contents.mainFrame
      this.token = Object.freeze({})
    }
  }
  private readonly events = [
    'did-start-navigation',
    'render-process-gone',
    'destroyed',
    'did-fail-load'
  ] as const

  constructor(
    private readonly window: BrowserWindow,
    private readonly exactURL: string,
    private readonly invalidated: () => void
  ) {
    this.contents = window.webContents
    this.session = this.contents.session
    const lifecycle: NodeJS.EventEmitter = this.contents
    for (const event of this.events) {
      lifecycle.on(event, this.retire)
    }
    this.contents.on('did-finish-load', this.loaded)
  }

  current(): object | null {
    try {
      if (
        !this.disposed &&
        this.token &&
        !this.window.isDestroyed() &&
        !this.contents.isDestroyed() &&
        this.contents.session === this.session &&
        this.contents.mainFrame === this.frame &&
        this.contents.getURL() === this.exactURL &&
        this.frame?.url === this.exactURL
      ) {
        return this.token
      }
    } catch {
      /* A lost document is unavailable. */
    }
    if (this.token) {
      this.retire()
    }
    return null
  }

  accepts(event: IpcMainInvokeEvent): boolean {
    return (
      this.current() !== null && event.sender === this.contents && event.senderFrame === this.frame
    )
  }

  dispose(): void {
    this.disposed = true
    this.retire()
    const lifecycle: NodeJS.EventEmitter = this.contents
    for (const event of this.events) {
      lifecycle.removeListener(event, this.retire)
    }
    this.contents.removeListener('did-finish-load', this.loaded)
  }
}
