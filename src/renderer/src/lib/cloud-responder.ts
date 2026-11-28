import type { DeviceProvider, MqttMessageRecord } from '../../../shared/contracts'

export type CloudResponderAction =
  | { kind: 'publish'; topic: string; payload: string }
  | { kind: 'main'; action: string; params: Record<string, unknown> }

export interface ResponderSessionDescriptor {
  method: string
  bid?: string
  flightId?: string
}

export interface CloudResponderOptions {
  enabled?: boolean
  provider?: DeviceProvider
  initiatedSessions?: ReadonlySet<string>
  timestamp?: number
  templates?: Readonly<Record<string, Record<string, unknown>>>
  resourceTemplates?: ReadonlyMap<string, { url: string; fingerprint: string }>
}

const REQUEST_TEMPLATES: Readonly<Record<string, Record<string, unknown>>> = Object.freeze({
  config: {},
  airport_bind_status: {},
  flight_areas_get: {},
  offline_map_get: {},
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

const integer = (value: unknown): number | undefined => {
  const candidate = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  return Number.isInteger(candidate) ? candidate : undefined
}

const containsCredentialKey = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(containsCredentialKey)
  if (!isRecord(value)) return false
  return Object.entries(value).some(([key, item]) => {
    const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, '')
    return /secret|password|passwd|token|accesskey|privatekey|license|appkey|authorization|credential/.test(normalized)
      || containsCredentialKey(item)
  })
}

export const validateResponderTemplate = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value) || containsCredentialKey(value)) throw new Error('应答模板不能包含凭据字段')
  return value
}

export const parseResponderTemplateDraft = (draft: string): Record<string, unknown> => {
  let parsed: unknown
  try {
    parsed = JSON.parse(draft)
  } catch {
    throw new Error('模板 JSON 无效')
  }
  return validateResponderTemplate(parsed)
}

const topicParts = (topic: string): { root: 'sys' | 'thing'; sn: string; kind: 'status' | 'events' | 'requests' } | undefined => {
  const match = topic.match(/^(sys|thing)\/product\/([^/]+)\/(status|events|requests)$/)
  if (!match) return undefined
  return { root: match[1] as 'sys' | 'thing', sn: match[2], kind: match[3] as 'status' | 'events' | 'requests' }
}

const sessionDescriptorFromEnvelope = (envelope: Record<string, unknown>): ResponderSessionDescriptor => {
  const data = isRecord(envelope.data) ? envelope.data : {}
  const output = isRecord(data.output) ? data.output : {}
  const ext = isRecord(output.ext) ? output.ext : {}
  const flightIds = Array.isArray(output.flight_ids) ? output.flight_ids : Array.isArray(data.flight_ids) ? data.flight_ids : []
  return {
    method: text(envelope.method) ?? '',
    bid: text(envelope.bid),
    flightId: text(ext.flight_id) ?? text(data.flight_id) ?? text(envelope.flight_id) ?? text(flightIds[0]),
  }
}

export const resourceKey = (profileId: string, gatewaySn: string, flightId: string): string =>
  [profileId, gatewaySn, flightId].map(encodeURIComponent).join(':')

export const createResponderSessionKey = (gatewaySn: string, descriptor: ResponderSessionDescriptor): string => {
  if (['flighttask_prepare', 'flighttask_progress', 'flighttask_ready'].includes(descriptor.method)) {
    return `${gatewaySn}:flighttask_prepare:${descriptor.flightId ?? ''}`
  }
  const method = ({ ota_progress: 'ota_create', drc_status_notify: 'drc_mode_enter' } as Record<string, string>)[descriptor.method] ?? descriptor.method
  return `${gatewaySn}:${method}:${descriptor.bid ?? descriptor.flightId ?? ''}`
}

export const registerResponderSession = (
  sessions: ReadonlySet<string>,
  gatewaySn: string,
  descriptor: ResponderSessionDescriptor,
): Set<string> => {
  const next = new Set(sessions)
  const key = createResponderSessionKey(gatewaySn, descriptor)
  if (descriptor.method && (descriptor.bid || descriptor.flightId)) {
    next.add(key)
    if (descriptor.bid && descriptor.flightId) {
      next.add(createResponderSessionKey(gatewaySn, { ...descriptor, bid: undefined }))
    }
  }
  return next
}

const shouldReplyToEvent = (
  gatewaySn: string,
  envelope: Record<string, unknown>,
  options: CloudResponderOptions,
): boolean => {
  if (integer(envelope.need_reply) !== 1) return false
  if (options.enabled) return true
  const descriptor = sessionDescriptorFromEnvelope(envelope)
  if (descriptor.method === 'flighttask_ready') {
    const ids = isRecord(envelope.data) ? envelope.data.flight_ids : undefined
    return Array.isArray(ids) && ids.some(flightId => typeof flightId === 'string' && flightId && options.initiatedSessions?.has(createResponderSessionKey(gatewaySn, { ...descriptor, flightId })))
  }
  if (descriptor.method === 'flighttask_progress' && !descriptor.flightId) return false
  return Boolean(options.initiatedSessions?.has(createResponderSessionKey(gatewaySn, descriptor)))
}

export const buildCloudResponderAction = (
  record: MqttMessageRecord,
  options: CloudResponderOptions = {},
): CloudResponderAction | undefined => {
  if (record.direction !== 'in' || record.handledByMain === true) return undefined
  const parts = topicParts(record.topic)
  if (!parts) return undefined

  let envelope: Record<string, unknown>
  try {
    const parsed = JSON.parse(record.payload) as unknown
    if (!isRecord(parsed)) return undefined
    envelope = parsed
  } catch {
    return undefined
  }

  const method = text(envelope.method)
  const tid = text(envelope.tid)
  if (!method || !tid) return undefined
  const bid = text(envelope.bid)
  if (parts.kind === 'events' && !shouldReplyToEvent(parts.sn, envelope, options)) return undefined
  if (parts.kind === 'status' && !options.enabled) return undefined

  const requestData = isRecord(envelope.data) ? envelope.data : {}
  const requestFlightId = text(requestData.flight_id) ?? text((Array.isArray(requestData.flight_ids) ? requestData.flight_ids[0] : undefined))
  const resource = method === 'flighttask_resource_get' && requestFlightId ? options.resourceTemplates?.get(resourceKey(record.profileId, parts.sn, requestFlightId)) : undefined
  if (method === 'flighttask_resource_get' && !resource) return undefined
  // 自动应答关闭时，只回复本工具下发的航线任务所请求的资源，其余请求留给真实云平台。
  if (parts.kind === 'requests' && !options.enabled && !resource) return undefined

  const timestamp = options.timestamp ?? Date.now()
  const data = parts.kind === 'requests'
    ? { result: 0, output: resource ? { file: resource } : options.templates?.[method] ?? REQUEST_TEMPLATES[method] ?? {} }
    : { result: 0 }
  const replyRoot = parts.kind === 'status' ? 'sys' : 'thing'
  return {
    kind: 'publish',
    topic: `${replyRoot}/product/${parts.sn}/${parts.kind}_reply`,
    payload: JSON.stringify({
      tid,
      ...(bid ? { bid } : {}),
      timestamp,
      method,
      data,
    }),
  }
}

export const responderTemplates = (): Readonly<Record<string, Record<string, unknown>>> => REQUEST_TEMPLATES

export const responderSessionsAfterConnectionStatus = (
  sessions: ReadonlyMap<string, ReadonlySet<string>>,
  profileId: string,
  status: 'connected' | 'disconnected' | 'connecting' | 'reconnecting' | 'offline' | 'error',
): Map<string, Set<string>> => {
  const next = new Map<string, Set<string>>()
  sessions.forEach((value, key) => next.set(key, new Set(value)))
  if (status === 'disconnected' || status === 'error') next.delete(profileId)
  return next
}

export const loadResponderTemplates = (): Record<string, Record<string, unknown>> => {
  const templates = { ...REQUEST_TEMPLATES }
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem('dji-cloud-studio.cloud-responder-templates') ?? '{}')
    if (isRecord(stored)) {
      for (const method of Object.keys(templates)) {
        if (isRecord(stored[method]) && !containsCredentialKey(stored[method])) templates[method] = stored[method]
      }
    }
  } catch { return templates }
  return templates
}

export const reportResponderPublish = async (
  publish: () => Promise<{ ok: boolean; error?: string }>,
  notify: (message: string) => void,
): Promise<void> => {
  try {
    const result = await publish()
    if (!result.ok) notify(`云端应答失败：${result.error ?? '发布失败'}`)
  } catch (error) { notify(`云端应答失败：${error instanceof Error ? error.message : String(error)}`) }
}
