export class NativeLaunchCapabilityExpiry {
  private timer?: ReturnType<typeof setTimeout>
  private revision = 0

  reset(deadlines: number[], now: () => number, expire: () => void, failed: () => void): void {
    const revision = ++this.revision
    clearTimeout(this.timer)
    this.timer = undefined
    if (deadlines.length === 0) {
      return
    }
    try {
      const current = now()
      if (revision !== this.revision) {
        return
      }
      this.timer = setTimeout(
        () => {
          if (revision !== this.revision) {
            return
          }
          try {
            expire()
          } catch {
            if (revision === this.revision) {
              failed()
            }
          }
        },
        Math.max(1, Math.min(...deadlines) - current)
      )
      this.timer.unref?.()
    } catch {
      if (revision === this.revision) {
        failed()
      }
    }
  }
}
