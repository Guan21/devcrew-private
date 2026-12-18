export function parseAssignmentArgs(value: unknown, keys: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    Object.keys(value).some((key) => !keys.includes(key))
  ) {
    throw new Error('Assignment unavailable')
  }
  return value as Record<string, unknown>
}
export function isAssignmentId(value: unknown): value is string {
  return (
    typeof value === 'string' && /^[^\p{Cc}\p{Cf}]{1,256}$/u.test(value) && value.trim() === value
  )
}
export const assignmentDisplay = (value: string): string =>
  value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, 256)
