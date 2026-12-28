import { useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'
import { MAX_HARNESS_BYTES } from '../../../../shared/harness/manifest'
import { desktopPlan, type DesktopPlan } from './desktop-plan'

const templatesChanged = 'devcrew:harness-templates-changed'
const prefix = 'devcrew.harness-template.v1.'
const templateName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u)
const template = z.strictObject({
  name: templateName,
  content: z.string().max(MAX_HARNESS_BYTES),
  digest: z.string().regex(/^[a-f0-9]{64}$/)
})
type Entry = z.infer<typeof template> & { key: string; raw: string }

function entries() {
  const list: Entry[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key?.startsWith(prefix)) {
      continue
    }
    const raw = localStorage.getItem(key)
    if (!raw) {
      throw new Error('Missing template record')
    }
    const entry = template.parse(JSON.parse(raw))
    list.push({ ...entry, key, raw })
  }
  return list.sort((a, b) => a.name.localeCompare(b.name))
}
function nameKey(name: string) {
  return name.trim().normalize('NFKC').toLowerCase()
}
type Props = {
  onLoad?: (source: string) => void
  plan?: DesktopPlan
  readOnly?: boolean
  defaultOpen?: boolean
}

export function HarnessTemplates({ plan, onLoad, readOnly, defaultOpen }: Props) {
  const id = useId()
  const [name, setName] = useState('')
  const [consent, setConsent] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<Entry>()
  const [items, setItems] = useState<Entry[]>([])
  const session = useRef<AbortController | null>(null)
  const valid = templateName.safeParse(name).success
  function unavailable() {
    setError(
      translate(
        'harness.templateUnavailable',
        'Cannot access or verify these templates. Check local storage or use a saved JSON file.'
      )
    )
  }
  function refresh() {
    try {
      setItems(entries())
      setSelected(undefined)
      setError('')
    } catch {
      unavailable()
    }
  }
  useEffect(() => {
    const current = new AbortController()
    session.current = current
    if (!plan) {
      refresh()
    }
    if (readOnly) {
      window.addEventListener(templatesChanged, refresh)
      window.addEventListener('storage', refresh)
    }
    return () => {
      current.abort()
      window.removeEventListener(templatesChanged, refresh)
      window.removeEventListener('storage', refresh)
    }
  }, [plan, readOnly])
  async function save() {
    if (!plan || !valid || !consent || busy) {
      return
    }
    setBusy(true)
    setError('')
    const token = session.current
    try {
      const { content, digest } = await desktopPlan(plan.content)
      if (!token || token.signal.aborted) {
        return
      }
      if (digest !== plan.digest) {
        throw new Error('Template differs from the review')
      }
      if (entries().some((item) => nameKey(item.name) === nameKey(name))) {
        setError(
          translate(
            'harness.templateDuplicate',
            'A template with this name already exists. Choose another name.'
          )
        )
        return
      }
      // Distinct keys prevent concurrent windows from overwriting another template.
      const key = `${prefix}${crypto.randomUUID()}`
      if (localStorage.getItem(key) !== null) {
        throw new Error('Template ID already exists')
      }
      localStorage.setItem(key, JSON.stringify({ name: name.trim(), content, digest }))
      window.dispatchEvent(new Event(templatesChanged))
      setName('')
      setConsent(false)
      toast.success(translate('harness.templateSaved', 'Template saved on this device'))
    } catch {
      unavailable()
    } finally {
      setBusy(false)
    }
  }
  async function load(item: Entry) {
    const token = session.current
    setBusy(true)
    setError('')
    try {
      const checked = await desktopPlan(item.content)
      if (!token || token.signal.aborted) {
        return
      }
      if (checked.digest !== item.digest || localStorage.getItem(item.key) !== item.raw) {
        throw new Error('Template changed during validation')
      }
      onLoad?.(checked.content)
    } catch {
      unavailable()
    } finally {
      setBusy(false)
    }
  }
  function remove(item: Entry) {
    if (selected !== item || busy) {
      return
    }
    try {
      if (localStorage.getItem(item.key) !== item.raw) {
        throw new Error('Template changed before deletion')
      }
      localStorage.removeItem(item.key)
      window.dispatchEvent(new Event(templatesChanged))
      refresh()
    } catch {
      unavailable()
    }
  }

  return (
    <details
      open={readOnly || defaultOpen || undefined}
      className="rounded-lg border p-3"
      onToggle={(event) => {
        if (!event.currentTarget.open) {
          setSelected(undefined)
          setConsent(false)
        }
      }}
    >
      <summary className="cursor-pointer text-sm font-medium">
        {plan
          ? translate('harness.templateSaveSection', 'Save as a personal template')
          : translate('harness.templates', 'Personal templates')}
      </summary>
      {plan ? (
        <div className="mt-3 space-y-3">
          <div className="space-y-2">
            <Label htmlFor={id}>{translate('harness.templateName', 'Template name')}</Label>
            <Input
              id={id}
              type="text"
              maxLength={80}
              disabled={busy}
              value={name}
              aria-invalid={!!name && !valid}
              onChange={(event) => {
                setName(event.target.value)
                setError('')
              }}
            />
          </div>
          <div className="flex items-start gap-2">
            <Checkbox
              id={`${id}-consent`}
              checked={consent}
              disabled={busy}
              onCheckedChange={(value) => setConsent(value === true)}
            />
            <Label htmlFor={`${id}-consent`} className="text-xs leading-relaxed">
              {translate(
                'harness.templateConsent',
                'Save the entire workflow as plain text in this local profile. I have removed secrets and sensitive data.'
              )}
            </Label>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || !consent || !valid}
            onClick={() => void save()}
          >
            {translate('harness.templateSave', 'Save template')}
          </Button>
        </div>
      ) : (
        <div className="scrollbar-sleek mt-2 max-h-48 divide-y overflow-y-auto">
          {!items.length && !error && (
            <p className="text-xs text-muted-foreground">
              {translate('harness.templateEmpty', 'Save a reviewed workflow to reuse it here.')}
            </p>
          )}
          {items.map((item) => (
            <div key={item.key} className="flex flex-wrap items-center gap-2 py-2">
              <span className="min-w-0 flex-1 break-all text-sm">{item.name}</span>
              {selected === item ? (
                <>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setSelected(undefined)}
                  >
                    {translate('harness.templateCancel', 'Cancel')}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive"
                    onClick={() => remove(item)}
                  >
                    {translate('harness.templateConfirm', 'Confirm delete')}
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void load(item)}
                  >
                    {translate('harness.templateLoad', 'Load')}
                  </Button>
                  {!readOnly && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setSelected(item)}
                    >
                      {translate('harness.templateDelete', 'Delete')}
                    </Button>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      )}
    </details>
  )
}
