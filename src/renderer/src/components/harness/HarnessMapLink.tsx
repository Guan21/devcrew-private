import { Map as MapIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '../../store'
import { Button } from '../ui/button'
import { DialogClose } from '../ui/dialog'
import { useLanText } from '../project-map/LanTeamControls'
import { harnessMapWorkspace, selectedLocalWorkspace } from '../project-map/map-workspace'
import type { HarnessTarget } from '../../../../shared/harness/control'
import { useHarnessSnapshots } from './map-snapshots'

export function HarnessMapLink({ target }: { target: HarnessTarget }) {
  const text = useLanText()
  const observed = useHarnessSnapshots((rows) =>
    rows.some(
      (row) =>
        row.worktree === target.worktree &&
        row.digest === target.digest &&
        row.run === target.run &&
        row.maxParallel === target.maxParallel
    )
  )
  if (!observed) {
    return null
  }
  function open() {
    const state = useAppStore.getState()
    const tree = harnessMapWorkspace(state, target.worktree)
    if (!tree) {
      return false
    }
    // Select the local checkout without launching a terminal or resuming an agent.
    const activated = state.setActiveWorktree(tree.id, 'local', {
      stateTransition: (current) => ({
        activate: harnessMapWorkspace(current, target.worktree) === tree,
        patch: {}
      })
    })
    const current = useAppStore.getState()
    if (!activated || selectedLocalWorkspace(current)?.harnessTarget !== target.worktree) {
      return false
    }
    current.openProjectMapPage()
    return true
  }
  return (
    <DialogClose asChild>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={(event) => {
          if (!open()) {
            event.preventDefault()
            toast.error(
              text(
                'Target unavailable. Check the local worktree and try again.',
                '目标工作区不可用，请检查本地工作区后重试。'
              )
            )
          }
        }}
      >
        <MapIcon aria-hidden="true" />
        {text('Open target in Project Map', '在项目地图中打开目标工作区')}
      </Button>
    </DialogClose>
  )
}
