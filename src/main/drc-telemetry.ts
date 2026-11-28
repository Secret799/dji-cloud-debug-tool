import type { DrcTelemetryBatch, DrcTelemetryMethod, DrcTelemetryValues } from '../shared/contracts'

export const MAX_DRC_UP_BYTES = 64 * 1024
const MAX_DEPTH = 8
const MAX_NODES = 4_096
const MAX_SOURCES_PER_BATCH = 8
const MAX_BATCH_BYTES = 16 * 1024

export type DrcTelemetrySource = Pick<DrcTelemetryBatch, 'profileId' | 'gatewaySn' | 'epoch'> & { dockModel: 'dock2' | 'dock3' }

const NUMBER_FIELDS = {
  osd_info_push: ['attitude_head', 'latitude', 'longitude', 'height', 'speed_x', 'speed_y', 'speed_z', 'gimbal_pitch', 'gimbal_roll', 'gimbal_yaw'],
  hsi_info_push: ['up_distance', 'down_distance'],
  delay_info_push: ['sdr_cmd_delay'],
  drc_drone_state_push: ['mode_code'],
} satisfies Record<DrcTelemetryMethod, string[]>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const withinLimits = (value: unknown): boolean => {
  let nodes = 0
  const visit = (item: unknown, depth: number): boolean => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) return false
    if (Array.isArray(item)) return item.length <= 360 && item.every(entry => visit(entry, depth + 1))
    return !isRecord(item) || Object.values(item).every(entry => visit(entry, depth + 1))
  }
  return visit(value, 0)
}

export const parseDrcUplink = (text: string): unknown => {
  try { return JSON.parse(text) as unknown } catch { return undefined }
}

export const isDrcTelemetryMethod = (method: unknown): method is DrcTelemetryMethod =>
  typeof method === 'string' && Object.hasOwn(NUMBER_FIELDS, method)

const delayList = (value: unknown): DrcTelemetryValues['liveview_delay_list'] => {
  if (!Array.isArray(value) || value.length > 8) return undefined
  const list: NonNullable<DrcTelemetryValues['liveview_delay_list']> = []
  for (const item of value) {
    if (!isRecord(item)) continue
    const { video_id, liveview_delay_time } = item
    if (typeof video_id === 'string' && /^[A-Za-z0-9_./:-]{1,64}$/.test(video_id)
      && typeof liveview_delay_time === 'number' && Number.isFinite(liveview_delay_time) && liveview_delay_time >= 0) {
      list.push({ video_id, liveview_delay_time })
    }
  }
  return list.length || value.length === 0 ? list : undefined
}

const projectEnvelope = (parsed: unknown, dockModel: DrcTelemetrySource['dockModel']) => {
  if (!isRecord(parsed) || !isDrcTelemetryMethod(parsed.method) || !isRecord(parsed.data) || !withinLimits(parsed)) return undefined
  const { method, data } = parsed
  const values: DrcTelemetryValues = {}
  const numbers = (fields: readonly string[], valid: (value: number) => boolean) => {
    for (const field of fields) {
      const value = data[field]
      if (typeof value === 'number' && valid(value)) values[field] = value
    }
  }
  numbers(NUMBER_FIELDS[method], number => Number.isFinite(number) && (method === 'osd_info_push' || number >= 0)
    && (method !== 'drc_drone_state_push' || Number.isSafeInteger(number)))
  if (method === 'delay_info_push') {
    if (Array.isArray(data.liveview_delay_list) && data.liveview_delay_list.length > 8) return undefined
    const list = delayList(data.liveview_delay_list)
    if (list) values.liveview_delay_list = list
  }
  if (method === 'drc_drone_state_push') {
    for (const key of ['stealth_state', 'night_lights_state']) {
      const value = data[key]
      if (typeof value === 'boolean' || value === 0 || value === 1) values[key] = Boolean(value)
    }
    if (dockModel === 'dock2') numbers(['landing_type', 'landing_protection_type'], number => Number.isSafeInteger(number) && number >= 0)
  }
  return Object.keys(values).length ? { method, values } : undefined
}

export const projectDrcTelemetry = (payload: Buffer, dockModel: DrcTelemetrySource['dockModel'], parsed?: unknown) =>
  payload.byteLength <= MAX_DRC_UP_BYTES ? projectEnvelope(parsed ?? parseDrcUplink(payload.toString('utf8')), dockModel) : undefined

export class DrcTelemetryBatcher {
  private readonly pending = new Map<string, DrcTelemetryBatch>()
  private timer?: ReturnType<typeof setTimeout>

  constructor(private readonly sink: (batch: DrcTelemetryBatch[]) => void) {}

  offer(source: DrcTelemetrySource, payload: Buffer, parsed?: unknown): void {
    const key = JSON.stringify([source.profileId, source.gatewaySn])
    const prior = this.pending.get(key)
    if (prior ? prior.epoch > source.epoch : this.pending.size >= MAX_SOURCES_PER_BATCH) return
    const sample = projectDrcTelemetry(payload, source.dockModel, parsed)
    if (!sample) return
    const { profileId, gatewaySn, epoch } = source
    const batch = prior?.epoch === epoch ? prior : { profileId, gatewaySn, epoch, samples: {} }
    batch.samples[sample.method] = {
      values: sample.values, count: (batch.samples[sample.method]?.count ?? 0) + 1, receivedAt: performance.now(),
    }
    this.pending.set(key, batch)
    this.timer ??= setTimeout(() => this.flush(), 200)
  }

  clearProfile(profileId: string): void {
    for (const [key, source] of this.pending) if (source.profileId === profileId) this.pending.delete(key)
  }

  clear(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    this.pending.clear()
  }

  private flush(): void {
    const batch: DrcTelemetryBatch[] = []
    let bytes = 2
    for (const source of this.pending.values()) {
      const size = Buffer.byteLength(JSON.stringify(source)) + 1
      if (bytes + size > MAX_BATCH_BYTES) continue
      batch.push(source)
      bytes += size
    }
    this.clear()
    if (batch.length) this.sink(batch)
  }
}
