function counts(summary) {
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) {
    throw new Error('Expected a queue summary.')
  }
  const { total, open, review, done } = summary
  if (
    ![total, open, review, done].every((n) => Number.isSafeInteger(n) && n >= 0 && n <= 100) ||
    open + review + done !== total
  ) {
    throw new Error('Invalid task counts.')
  }
  return { total, open, review, done }
}

export async function summarize(baseUrl, tasks) {
  if (!Array.isArray(tasks) || tasks.length > 100) {
    throw new Error('Provide a JSON array of up to 100 tasks.')
  }
  const response = await fetch(new URL('/summary', baseUrl), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'error',
    body: JSON.stringify(tasks)
  })
  if (response.status !== 200 || response.redirected) {
    if (response.status === 400) {
      throw new Error('Check each task ID and status. IDs must be unique.')
    }
    if (response.status === 413) {
      throw new Error('Keep the request under 64 KiB.')
    }
    throw new Error('Unable to load the summary.')
  }
  const result = counts(await response.json())
  if (result.total !== tasks.length) {
    throw new Error('The total does not match the task count.')
  }
  return result
}

export function renderSummary(summary) {
  const { total, open, review, done } = counts(summary)
  return `<dl>
    <div><dt>Total</dt><dd>${total}</dd></div>
    <div><dt>Open</dt><dd>${open}</dd></div>
    <div><dt>Review</dt><dd>${review}</dd></div>
    <div><dt>Done</dt><dd>${done}</dd></div>
  </dl>`
}
