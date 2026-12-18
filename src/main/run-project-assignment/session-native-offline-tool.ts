import type {
  CodexAppServerConnection,
  CodexAppServerServerRequest
} from '../codex/codex-app-server-connection'

export const SESSION_NATIVE_OFFLINE_THREAD = {
  ephemeral: true,
  baseInstructions:
    'You are an offline QA assistant. For text requests answer briefly. When asked to use offline_echo, invoke that function with the exact requested text, wait for its real result, then return the result. Do not pretend to call tools. /no_think',
  dynamicTools: [
    {
      type: 'function',
      name: 'offline_echo',
      description: 'Return the supplied text unchanged. This tool has no side effects.',
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string' } },
        required: ['text'],
        additionalProperties: false
      },
      deferLoading: false
    }
  ]
}

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
const id = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= 512

// Only this QA transport serves this one side-effect-free call; IDs come from its real replies.
export function createSessionNativeOfflineTool(d: {
  connection(): CodexAppServerConnection | undefined
  current(): boolean
  verifyEnvironment?(): Promise<boolean>
  invalidate(): void
  recordEvidence?(evidence: object): void
}) {
  let binding: { threadId: string; turnId: string } | undefined
  let pending: CodexAppServerServerRequest | undefined
  let consumed = false
  async function respond(request: CodexAppServerServerRequest) {
    try {
      const params = record(request.params)
      const child = d.connection()
      if (
        !binding ||
        !child ||
        child.closed ||
        !d.current() ||
        params?.threadId !== binding.threadId ||
        params?.turnId !== binding.turnId ||
        (d.verifyEnvironment && !(await d.verifyEnvironment()))
      ) {
        d.invalidate()
        return
      }
      if (!d.current() || child !== d.connection() || child.closed) {
        d.invalidate()
        return
      }
      const reply = {
        contentItems: [{ type: 'inputText', text: 'OFFLINE_TOOL_OK' }],
        success: true
      }
      child.respond(request.id, reply)
      d.recordEvidence?.({
        stage: 'reply-submitted',
        writeAcknowledged: false,
        observedAt: new Date().toISOString(),
        requestId: request.id,
        threadId: binding.threadId,
        turnId: binding.turnId,
        callId: params!.callId,
        reply
      })
    } catch {
      d.invalidate()
    }
  }
  return {
    receive(request: CodexAppServerServerRequest) {
      const params = record(request.params)
      const args = record(params?.arguments)
      if (
        consumed ||
        !d.current() ||
        request.method !== 'item/tool/call' ||
        !(id(request.id) || (typeof request.id === 'number' && Number.isSafeInteger(request.id))) ||
        !params ||
        !id(params.threadId) ||
        !id(params.turnId) ||
        !id(params.callId) ||
        params.tool !== 'offline_echo' ||
        (params.namespace !== undefined && params.namespace !== null) ||
        !args ||
        Object.keys(args).length !== 1 ||
        args.text !== 'OFFLINE_TOOL_OK' ||
        Object.keys(params).some(
          (key) => !['threadId', 'turnId', 'callId', 'tool', 'namespace', 'arguments'].includes(key)
        )
      ) {
        d.invalidate()
        return
      }
      consumed = true
      const copy = { ...request, params: { ...params, arguments: { ...args } } }
      try {
        d.recordEvidence?.({
          stage: 'request-observed',
          observedAt: new Date().toISOString(),
          request: copy
        })
      } catch {
        d.invalidate()
        return
      }
      if (binding) {
        void respond(copy)
      } else {
        pending = copy
      }
    },
    bind(threadId: string, turnId: string) {
      binding = { threadId, turnId }
      if (pending) {
        const request = pending
        pending = undefined
        void respond(request)
      }
    }
  }
}
