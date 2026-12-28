import { useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import type { HarnessManifest } from '../../../../../shared/harness/manifest'
import { validInput } from '../../../../../shared/harness/studio/pbi'
import { extractSuggestions, sessionManifest } from './session-extraction'

export default function SessionDraft({
  onDraft
}: {
  onDraft: (manifest: HarnessManifest) => void
}) {
  const field = useId()
  const input = useRef<HTMLTextAreaElement>(null)
  const [error, setError] = useState('')
  const [suggestions, setSuggestions] = useState<ReturnType<typeof extractSuggestions>>([])
  const [selected, setSelected] = useState<string[]>([])

  function extract() {
    const text = input.current?.value ?? ''
    if (!text.trim() || !validInput(text)) {
      setError(translate('harness.session.size', 'Paste a non-empty excerpt up to 64 KiB.'))
      return
    }
    setError('')
    setSuggestions(extractSuggestions(text))
    if (input.current) {
      input.current.value = ''
    }
  }

  function clear() {
    setSuggestions([])
    setSelected([])
    setError('')
    if (input.current) {
      input.current.value = ''
    }
  }

  function transfer() {
    const accepted = suggestions.filter((item) => selected.includes(item.id))
    if (!accepted.length) {
      return
    }
    try {
      onDraft(sessionManifest(accepted))
      clear()
    } catch {
      setError(
        translate(
          'harness.session.invalid',
          'Could not open this draft. Review your selections and try again.'
        )
      )
    }
  }

  return (
    <section className="space-y-3" aria-labelledby={`${field}-title`}>
      <div className="space-y-1">
        <h3 id={`${field}-title`} className="text-sm font-medium">
          {translate('harness.session.title', 'Reuse steps from one session')}
        </h3>
        <p className="text-xs text-muted-foreground">
          {translate(
            'harness.session.local',
            'Local rules only. AI review has not run. No history is scanned or sent to a model.'
          )}
        </p>
      </div>
      {suggestions.length ? (
        <fieldset className="space-y-2">
          <legend className="text-xs text-muted-foreground">
            {translate(
              'harness.session.hint',
              'Choose suggestions to add to a new seven-stage draft. Check the source references against your session. Past results and approvals do not carry over.'
            )}
          </legend>
          {suggestions.map((item) => (
            <div key={item.id} className="flex items-start gap-2">
              <Checkbox
                className="mt-1"
                id={field + item.id}
                checked={selected.includes(item.id)}
                onCheckedChange={(checked) => {
                  setError('')
                  setSelected((prev) =>
                    checked === true ? [...prev, item.id] : prev.filter((id) => id !== item.id)
                  )
                }}
              />
              <Label
                htmlFor={field + item.id}
                className="block cursor-pointer space-y-1 font-normal leading-snug"
              >
                <span className="block text-xs text-muted-foreground">
                  <span className="font-mono text-foreground">{item.taskId}</span> · {item.source}
                </span>
                <span className="block">{item.change}</span>
              </Label>
            </div>
          ))}
        </fieldset>
      ) : (
        <div className="space-y-2">
          <Label htmlFor={field}>
            {translate('harness.session.excerpt', 'Approved session excerpt')}
          </Label>
          <Textarea
            ref={input}
            id={field}
            rows={4}
            aria-invalid={!!error}
            aria-describedby={`${field}-privacy`}
            spellCheck={false}
            autoComplete="off"
            onChange={() => setError('')}
          />
          <p id={`${field}-privacy`} className="text-xs text-muted-foreground">
            {translate(
              'harness.session.privacy',
              'Use a redacted excerpt up to 64 KiB. Extraction clears the text and keeps only rule suggestions, line numbers and criterion IDs.'
            )}
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {suggestions.length ? (
          <Button type="button" size="sm" disabled={!selected.length} onClick={transfer}>
            {translate('harness.session.transfer', 'Confirm and edit draft')}
          </Button>
        ) : (
          <Button type="button" size="sm" variant="outline" onClick={extract}>
            {translate('harness.session.extract', 'Extract locally')}
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={clear}>
          {translate('harness.session.clearInput', 'Clear')}
        </Button>
      </div>
    </section>
  )
}
