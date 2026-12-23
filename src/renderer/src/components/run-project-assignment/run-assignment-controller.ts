import { translate } from '@/i18n/i18n'
import type {
  RunAssignmentOptions,
  RunProjectAssignmentApi
} from '../../../../shared/run-project-assignment'
import {
  assignmentIntent,
  createAssignmentSelection,
  receiveAssignment,
  selectAssignment
} from './run-assignment-model'

export class RunAssignmentController {
  private state = {
    options: null as RunAssignmentOptions | null,
    selection: createAssignmentSelection(),
    busy: false,
    message: ''
  }
  private selectionId: string | null = null
  private listeners = new Set<() => void>()
  private disposed = false
  private loadGeneration = 0
  constructor(private readonly api: RunProjectAssignmentApi) {}
  snapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private update(patch: Partial<typeof this.state>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((listener) => listener())
  }
  dispose() {
    this.disposed = true
    this.loadGeneration++
    this.selectionId = null
    this.update({ options: null, selection: createAssignmentSelection(), busy: false })
  }
  async load() {
    if (this.disposed) {
      return
    }
    const generation = ++this.loadGeneration
    this.selectionId = null
    this.update({
      options: null,
      busy: false,
      selection: selectAssignment(this.state.selection, null, null),
      message: ''
    })
    try {
      const options = await this.api.options()
      if (!this.disposed && generation === this.loadGeneration) {
        this.update({ options })
      }
    } catch {
      if (!this.disposed && generation === this.loadGeneration) {
        this.update({
          message: translate('runProjectAssignment.unavailable', 'Run assignment is unavailable.')
        })
      }
    }
  }
  async select(runId: string | null, projectId: string | null) {
    if (this.disposed || !this.state.options?.enabled) {
      return
    }
    if (runId && !this.state.options.runs.some((run) => run.id === runId)) {
      return
    }
    if (projectId && !this.state.options.projects.some((project) => project.id === projectId)) {
      return
    }
    this.selectionId = null
    const selection = selectAssignment(this.state.selection, runId, projectId)
    this.update({ selection, busy: false, message: '' })
    if (!runId) {
      return
    }
    try {
      const response = await this.api.select({ runId, projectId })
      if (this.disposed || this.state.selection.generation !== selection.generation) {
        return
      }
      const received = receiveAssignment(this.state.selection, selection.generation, response.view)
      if (received !== this.state.selection) {
        this.selectionId = response.selectionId
        this.update({ selection: received })
      }
    } catch {
      if (!this.disposed && this.state.selection.generation === selection.generation) {
        this.update({
          message: translate(
            'runProjectAssignment.unavailableSelection',
            'Selection is unavailable. Refresh and select again.'
          )
        })
      }
    }
  }
  async mutate(action: 'assign' | 'revoke' | 'clear_history') {
    const selection = this.state.selection
    const selectionId = this.selectionId
    if (
      this.disposed ||
      !this.state.options?.enabled ||
      !selectionId ||
      this.state.busy ||
      !selection.summary
    ) {
      return
    }
    if (action !== 'clear_history' && !assignmentIntent(selection, action)) {
      return
    }
    this.selectionId = null
    this.update({ busy: true, message: '' })
    try {
      const result = await this.api.mutate({ selectionId, action })
      if (this.disposed || this.state.selection.generation !== selection.generation) {
        return
      }
      this.update({
        selection: receiveAssignment(this.state.selection, selection.generation, result.view),
        busy: false,
        message:
          result.status === 'cancelled'
            ? translate(
                'runProjectAssignment.cancelled',
                'Action cancelled. Refresh and select again to continue.'
              )
            : translate(
                'runProjectAssignment.saved',
                'Saved. Refresh and select again before another action.'
              )
      })
    } catch {
      if (!this.disposed && this.state.selection.generation === selection.generation) {
        this.update({
          busy: false,
          message: translate(
            'runProjectAssignment.changed',
            'Assignment changed or is unavailable. Refresh and select again.'
          )
        })
      }
    }
  }
}
