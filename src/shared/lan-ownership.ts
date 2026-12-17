import { z } from 'zod'
export const ownerDevice = z.string().regex(/^[0-9a-f]{24}$/)
export const ownerTaskId = z
  .string()
  .min(1)
  .max(80)
  .refine((s) => s.trim() === s && s.isWellFormed() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(s))
export const MAX_LAN_ASSIGNMENTS = 64
export const MAX_LAN_OWNER_HISTORY = 20
export const setOwner = z.strictObject({
  type: z.literal('setOwner'),
  teamId: z.uuid(),
  sessionId: z.uuid(),
  revision: z.number().int().nonnegative(),
  taskId: ownerTaskId,
  deviceId: ownerDevice.nullable()
})
export type LanOwnerCommand = z.infer<typeof setOwner>
const assignment = z.strictObject({
  taskId: ownerTaskId,
  deviceId: ownerDevice,
  revision: z.number().int().positive()
})
export const lanOwnershipState = z
  .strictObject({
    revision: z.number().int().nonnegative(),
    assignments: z.array(assignment).max(MAX_LAN_ASSIGNMENTS)
  })
  .refine(
    ({ revision, assignments }) =>
      assignments.every((row) => row.revision <= revision) &&
      new Set(assignments.map((row) => row.taskId)).size === assignments.length &&
      new Set(assignments.map((row) => row.revision)).size === assignments.length
  )
export type LanOwnershipState = z.infer<typeof lanOwnershipState>
export type LanOwnerHistory = {
  projectId: string
  entries: {
    revision: number
    taskId: string
    deviceId: string | null
    previousDeviceId: string | null
    operatorId: string | null
    action: 'assign' | 'transfer' | 'claim' | 'release' | 'retire'
    recordedAt: number
  }[]
  hasMore: boolean
}
