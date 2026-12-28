import { useRef, useState } from 'react'
import { FileText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { MAX_HARNESS_BYTES } from '../../../../shared/harness/manifest'
import { initialCoverage, parsePbi } from '../../../../shared/harness/studio/workflow'
import type { Rehearsal } from './studio-rehearsal'

type Props = { draft: Rehearsal; onChange: (draft: Rehearsal) => void; onConfirm: () => void }

export function StudioInput({ draft, onChange, onConfirm }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const demo = draft.source === 'demo'
  const pbi = parsePbi(draft.input)
  const criteria = new Map<string, string>()
  for (const { id, text } of pbi.criteria) {
    criteria.set(id, criteria.has(id) ? `${criteria.get(id)}\n${text}` : text)
  }
  function change(input: string, source: 'file' | 'paste') {
    setError('')
    onChange({ ...draft, input, source, coverage: initialCoverage(parsePbi(input), false) })
  }
  async function read(file: File) {
    setBusy(true)
    try {
      if (file.size > MAX_HARNESS_BYTES || !/\.(md|markdown|txt)$/i.test(file.name)) {
        throw new Error('Unsupported file size or content')
      }
      const input = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if (!input.trim() || input.includes('\0')) {
        throw new Error('Unsupported file size or content')
      }
      change(input, 'file')
    } catch {
      setError(
        translate(
          'harness.studioReadError',
          'Choose a non-empty UTF-8 Markdown or text file up to 64 KiB.'
        )
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">
          {demo
            ? translate('harness.studioBuiltin', 'Built-in PBI-042 · Order filters')
            : draft.source === 'file'
              ? translate('harness.studioFile', 'PBI from local file')
              : translate('harness.studioPaste', 'Paste a PBI')}
        </h2>
        {!demo && (
          <>
            <input
              ref={picker}
              hidden
              type="file"
              accept=".md,.markdown,.txt"
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) {
                  void read(file)
                }
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => picker.current?.click()}
            >
              <FileText />
              {translate('harness.studioRead', 'Read PBI.md')}
            </Button>
          </>
        )}
      </div>
      <Textarea
        id="studio-pbi"
        aria-label="PBI"
        disabled={busy}
        readOnly={demo}
        rows={8}
        value={draft.input}
        maxLength={MAX_HARNESS_BYTES}
        placeholder={'Feature: …\nStory: …\nAC1: …\nAC2: …\nConstraints: …\nExpected: …'}
        onChange={(e) => change(e.target.value, 'paste')}
      />
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {!!draft.input && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 break-words text-xs">
          {[
            [translate('harness.studioFeature', 'Feature'), pbi.feature],
            [translate('harness.studioStory', 'User story'), pbi.story],
            [translate('harness.studioLimits', 'Constraints'), pbi.constraints],
            [translate('harness.studioExpected', 'Expected result'), pbi.expected],
            ...criteria
          ].map(([label, value]) => (
            <div className="contents" key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 whitespace-pre-wrap break-all">{value || '—'}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className="text-xs text-muted-foreground">
        {translate(
          'harness.studioScope',
          'This input belongs to one rehearsal. Changing it clears the test plan and review.'
        )}
      </p>
      <Button size="sm" disabled={busy || !draft.input.trim()} onClick={onConfirm}>
        {translate('harness.studioConfirm', 'Confirm input and review')}
      </Button>
    </section>
  )
}
