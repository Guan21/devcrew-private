import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import { Label } from '../ui/label'
import { Textarea } from '../ui/textarea'
import { useLanText } from './LanTeamControls'

export const defaultTask = 'Summarize this project.'

type Props = { id: string; prompt: string; disabled: boolean; onChange: (prompt: string) => void }

export function SessionNativeTaskField({ id, prompt, disabled, onChange }: Props) {
  const text = useLanText()
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={`${id}-prompt`}>
          {translate('auto.components.projectMap.nativeCodexTask', 'Codex task')}
        </Label>
        <Button
          size="xs"
          variant="outline"
          data-native-architecture
          disabled={disabled || (prompt !== defaultTask && !!prompt.trim())}
          onClick={() => {
            onChange(
              text(
                'Read only. Explain the main modules and their dependencies in this workspace. Cite relative paths and symbols. Identify potential impact of changes and relevant tests. Separate observed facts from hypotheses. Do not modify files or execute project code.',
                '只读分析当前工作区，解释核心模块及依赖关系，引用相对路径和符号，指出变更的潜在影响和相关测试。区分可核实的事实和推测。请勿修改文件或执行项目代码。'
              )
            )
          }}
        >
          {text('Draft architecture analysis', '起草架构分析任务')}
        </Button>
      </div>
      <Textarea
        id={`${id}-prompt`}
        data-native-prompt
        value={prompt}
        maxLength={8000}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.value)
        }}
      />
      <p className="text-muted-foreground">
        {translate(
          'auto.components.projectMap.nativeReadOnlyNotice',
          'Read-only execution. Review the task and account in the native confirmation before executing.'
        )}
      </p>
    </div>
  )
}
