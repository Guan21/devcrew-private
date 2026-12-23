import { translate } from '@/i18n/i18n'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { getOrcaBuildProfile } from '../../../../shared/corporate-build-profile'
import { Button } from '../ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import { assignmentIntent } from './run-assignment-model'
import { RunAssignmentController } from './run-assignment-controller'

export function RunProjectAssignmentSection({
  local
}: {
  local: boolean
}): React.JSX.Element | null {
  if (!local || getOrcaBuildProfile() === 'corporate') {
    return null
  }
  return <RunProjectAssignmentContent />
}
function RunProjectAssignmentContent(): React.JSX.Element | null {
  const [controller, setController] = useState<RunAssignmentController | null>(null)
  useEffect(() => {
    const next = new RunAssignmentController(window.api.runProjectAssignment)
    setController(next)
    void next.load()
    return () => next.dispose()
  }, [])
  return controller ? <RunProjectAssignmentView controller={controller} /> : null
}

export function RunProjectAssignmentView({
  controller
}: {
  controller: RunAssignmentController
}): React.JSX.Element | null {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot)
  const { options, selection, message, busy } = state
  if (!options?.enabled) {
    return null
  }
  const canAct = !busy && !message
  return (
    <section
      className="mt-6 space-y-3 border-t border-border pt-6"
      aria-label={translate('runProjectAssignment.title', 'Run Project assignment')}
    >
      <div className="space-y-1">
        <h3 className="text-sm font-medium">
          {translate('runProjectAssignment.title', 'Run Project assignment')}
        </h3>
        <p className="text-xs text-muted-foreground">
          {translate('runProjectAssignment.profile', 'Active profile: {{profile}}', {
            profile: options.profile
          })}
        </p>
        <p className="text-xs text-muted-foreground">
          {translate(
            'runProjectAssignment.notice',
            'Manual association only (user_declared). Trusted execution is unavailable. This does not prove Task completion.'
          )}
        </p>
        {selection.summary?.executionIdentity ? (
          <p className="text-xs text-muted-foreground">
            {selection.summary.executionIdentity.reason === 'missing_native_admission'
              ? translate(
                  'runProjectAssignment.admission',
                  'No current local Run admission is available.'
                )
              : translate(
                  'runProjectAssignment.authorization',
                  'Project folder execution authorization is unavailable.'
                )}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Select
          value={selection.runId ?? ''}
          onValueChange={(runId) => void controller.select(runId, null)}
        >
          <SelectTrigger aria-label={translate('runProjectAssignment.run', 'Run')}>
            <SelectValue
              placeholder={translate('runProjectAssignment.chooseRun', 'Choose a Run')}
            />
          </SelectTrigger>
          <SelectContent>
            {options.runs.map((run) => (
              <SelectItem key={run.id} value={run.id}>
                {run.id}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={selection.projectId ?? ''}
          disabled={!selection.runId}
          onValueChange={(projectId) => void controller.select(selection.runId, projectId)}
        >
          <SelectTrigger aria-label={translate('runProjectAssignment.project', 'Project')}>
            <SelectValue
              placeholder={translate('runProjectAssignment.chooseProject', 'Choose a Project')}
            />
          </SelectTrigger>
          <SelectContent>
            {options.projects.map((project) => (
              <SelectItem key={project.id} value={project.id}>
                {project.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="sm" variant="outline" onClick={() => void controller.load()}>
          {translate('runProjectAssignment.refresh', 'Refresh')}
        </Button>
      </div>
      {options.runs.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate('runProjectAssignment.empty', 'No local Runs are available.')}
        </p>
      ) : null}
      {selection.summary ? (
        <p className="text-xs text-muted-foreground">
          {translate('runProjectAssignment.status', 'Status: {{status}}', {
            status: selection.summary.status
          })}
          {selection.summary.projectLabel ? ` · ${selection.summary.projectLabel}` : ''}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={!canAct || !assignmentIntent(selection, 'assign')}
          onClick={() => void controller.mutate('assign')}
        >
          {selection.summary?.projectId
            ? translate('runProjectAssignment.reassign', 'Reassign / reconfirm')
            : translate('runProjectAssignment.assign', 'Assign')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!canAct || !assignmentIntent(selection, 'revoke')}
          onClick={() => void controller.mutate('revoke')}
        >
          {translate('runProjectAssignment.revoke', 'Revoke')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!canAct || !selection.summary}
          onClick={() => void controller.mutate('clear_history')}
        >
          {translate('runProjectAssignment.clear', 'Clear 14-day history')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {translate(
          'runProjectAssignment.retention',
          'History is retained for 14 days. First-ever association uses an explicit assignment action without a popup. Unknown history, reassignment, revocation and cleanup require native confirmation.'
        )}
      </p>
      {message ? (
        <p role="status" className="text-xs text-muted-foreground">
          {message}
        </p>
      ) : null}
    </section>
  )
}
