// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { newRehearsal, reviewDraft } from '../studio-rehearsal'
import { inspectResponse, reviewFingerprint } from './review-response'
import ReviewSuggestions from './ReviewSuggestions'

const sample = () => reviewDraft(newRehearsal('demo'))
const feedback = {
  ac: 'AC3',
  task: 'test',
  evidence: '清空旧列表',
  append: 'After an empty response check that earlier records have disappeared.'
}
const review = sample()
const response = { ...feedback, fingerprint: reviewFingerprint(review, 'salt') }

it.each([
  { fingerprint: 'a'.repeat(64) },
  { ac: 'AC1' },
  { ac: 'AC32' },
  { task: 'design' },
  { task: 'gone' },
  { evidence: 'invented quote' },
  { append: 'token=EXAMPLE_SECRET' },
  { append: 'https://example.internal' },
  { append: '<script>alert(1)</script>' },
  { append: 'Verify\u202e text' },
  { append: 'x'.repeat(481) },
  { approve: true }
])('rejects mismatched or unsafe data %j', (patch) => {
  expect(() => inspectResponse(review, 'salt', JSON.stringify({ ...response, ...patch }))).toThrow()
})

it('rejects duplicate keys, changed data and replay after discard', () => {
  const raw = JSON.stringify(response)
  expect(() => inspectResponse(review, 'salt', raw.replace('{', '{"ac":"AC3",'))).toThrow()
  expect(() => inspectResponse(review, 'other', raw)).toThrow()
  const changed = sample()
  changed.coverage![1].plan = 'new plan'
  expect(() => inspectResponse(changed, 'salt', raw)).toThrow()
})

let container: HTMLDivElement
let root: Root
const onChange = vi.fn()

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  onChange.mockReset()
})

function show(snapshot = review) {
  act(() => root.render(<ReviewSuggestions review={snapshot} onChange={onChange} />))
}
function click(name: string) {
  const button = [...container.querySelectorAll('button')].find((b) =>
    b.textContent?.includes(name)
  )
  act(() => button!.click())
}
function inspect() {
  show()
  expect(container.querySelector('textarea')).toBeNull()
  click('I have approval')
  const [prompt, input] = container.querySelectorAll('textarea')
  expect(prompt.value).not.toMatch(/PBI-042|订单|清空旧列表/)
  const { fingerprint } = JSON.parse(prompt.value.split('\n').at(-1)!)
  input.value = JSON.stringify({ ...feedback, fingerprint })
  click('Check suggestion')
  expect(container.querySelector('ins')?.textContent).toContain(feedback.append)
  expect(onChange).not.toHaveBeenCalled()
}

it('only adds the inspected line on confirmation, preserving approval waits and missing coverage', () => {
  inspect()
  click('Accept addition')
  expect(onChange).toHaveBeenCalledTimes(1)
  const expected = structuredClone(review.draft)
  const test = expected.tasks.find((t) => t.id === 'test')!
  test.spec = [test.spec, feedback.append].join('\n')
  expect(onChange).toHaveBeenCalledWith(expected)
  const next = reviewDraft({ ...newRehearsal('demo'), manifest: expected })
  expect(next.issues.map((i) => i.code)).toEqual(
    expect.arrayContaining(['missing-test', 'design-approval'])
  )
  expect(container.querySelector('ins')).toBeNull()
})

it('drops an open proposal when review changes', () => {
  inspect()
  show(sample())
  expect(container.querySelector('ins')).toBeNull()
  expect(onChange).not.toHaveBeenCalled()
})

it('keeps corporate builds on local rules', () => {
  vi.stubGlobal('__ORCA_BUILD_PROFILE__', 'corporate')
  show()
  expect(container.querySelector('button')).toBeNull()
  expect(() => inspectResponse(review, 'salt', JSON.stringify(response))).toThrow()
})
