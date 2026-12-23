import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import type { SessionNativeExecutionApi } from '../../../../shared/session-native-execution'
import { translate } from '@/i18n/i18n'
import { Input } from '../ui/input'
import { Label } from '../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'

type Props = {
  api?: SessionNativeExecutionApi
  projectId: string
  id: string
  value: string
  disabled: boolean
  setWorkspaceId: Dispatch<SetStateAction<string>>
  onChange(value: string): void
}

export function SessionNativeWorkspaceField({
  api,
  projectId,
  id,
  value,
  disabled,
  setWorkspaceId,
  onChange
}: Props): React.JSX.Element {
  const [choices, setChoices] = useState<readonly { id: string; label: string }[]>([])
  useEffect(() => {
    if (!api?.workspaces) {
      return
    }
    let disposed = false
    void api
      .workspaces({ projectId })
      .then((items) => {
        if (disposed) {
          return
        }
        const valid = Array.isArray(items)
          ? items.filter(
              (item) =>
                item && typeof item.id === 'string' && item.id && typeof item.label === 'string'
            )
          : []
        setChoices(valid)
        setWorkspaceId((current) =>
          valid.some((item) => item.id === current) ? current : (valid[0]?.id ?? '')
        )
      })
      .catch(() => {
        if (!disposed) {
          setChoices([])
          setWorkspaceId('')
        }
      })
    return () => {
      disposed = true
    }
  }, [api, projectId, setWorkspaceId])
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>
        {translate('auto.components.projectMap.nativeWorkspace', 'Workspace')}
      </Label>
      {api?.workspaces ? (
        <Select value={value} onValueChange={onChange} disabled={disabled || !choices.length}>
          <SelectTrigger id={id} data-native-workspace-select className="w-full">
            <SelectValue
              placeholder={translate(
                'auto.components.projectMap.nativeWorkspaceMissing',
                'No local workspace available'
              )}
            />
          </SelectTrigger>
          <SelectContent>
            {choices.map((choice) => (
              <SelectItem key={choice.id} value={choice.id}>
                {choice.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Input
          id={id}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </div>
  )
}
