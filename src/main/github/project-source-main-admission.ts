import {
  SOURCE_LIFECYCLE_DOMAINS,
  SOURCE_READINESS_GATES,
  type MainSelectedPrCompositionOptions
} from './project-source-composition-contract'

export type MainSourceOperationAdmission = Pick<
  MainSelectedPrCompositionOptions,
  'readiness' | 'lifecycle'
>

/** Capture the reviewed producers once; a replaced options object cannot grant admission. */
export class MainProjectSourceAdmission {
  private readonly cleanup: (() => void)[] = []
  private readonly listeners = new Set<() => void>()
  private available = false
  private epoch = 0
  private checking = false
  readonly readiness: MainSelectedPrCompositionOptions['readiness']
  readonly lifecycle: MainSelectedPrCompositionOptions['lifecycle']

  constructor(
    enabled: boolean,
    options: MainSourceOperationAdmission | undefined,
    private readonly retire: () => void
  ) {
    const producers = Object.freeze({ ...options?.readiness })
    this.lifecycle = Object.freeze(
      Object.fromEntries(
        SOURCE_LIFECYCLE_DOMAINS.map((domain) => [
          domain,
          (listener: () => void) => this.subscribeChanges(listener)
        ])
      )
    )
    if (
      !enabled ||
      !options ||
      SOURCE_READINESS_GATES.some((gate) => typeof producers[gate] !== 'function') ||
      SOURCE_LIFECYCLE_DOMAINS.some((domain) => typeof options.lifecycle?.[domain] !== 'function')
    ) {
      return
    }
    this.readiness = Object.freeze(
      Object.fromEntries(
        SOURCE_READINESS_GATES.map((gate) => [gate, () => this.check(producers[gate]!)])
      )
    )
    const epoch = this.epoch
    try {
      for (const domain of SOURCE_LIFECYCLE_DOMAINS) {
        const unsubscribe = options.lifecycle![domain]!(() => this.invalidate())
        if (typeof unsubscribe !== 'function') {
          throw new Error('SOURCE_UNAVAILABLE')
        }
        this.cleanup.push(unsubscribe)
        if (this.epoch !== epoch) {
          throw new Error('SOURCE_UNAVAILABLE')
        }
      }
      this.available = true
    } catch {
      this.dispose()
    }
  }

  readonly subscribeChanges = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private invalidate(): void {
    this.epoch++
    this.retire()
    this.listeners.forEach((listener) => listener())
  }

  // A failed gate retires the binding even if no lifecycle event was emitted.
  private check(producer: () => boolean): boolean {
    if (!this.available || this.checking) {
      return false
    }
    this.checking = true
    const epoch = this.epoch
    try {
      if (producer() === true) {
        return this.available && this.epoch === epoch
      }
    } catch {
      // Unavailable evidence has the same effect as an explicit denial.
    } finally {
      this.checking = false
    }
    if (this.available && this.epoch === epoch) {
      this.invalidate()
    }
    return false
  }

  ready(): boolean {
    return SOURCE_READINESS_GATES.every((gate) => this.readiness?.[gate]?.() === true)
  }

  dispose(): void {
    this.available = false
    this.epoch++
    for (const unsubscribe of this.cleanup.splice(0)) {
      try {
        unsubscribe()
      } catch {
        /* Retire every producer independently. */
      }
    }
    this.listeners.clear()
  }
}
