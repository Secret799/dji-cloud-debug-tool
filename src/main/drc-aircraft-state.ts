import type { ConnectionProfile, MqttMessageRecord } from '../shared/contracts'
import { resolveDeviceProvider } from '../shared/device-provider'

// 主进程只读机况：从常规链路的拓扑、OSD（定频）、state（变化推送）与 hms 事件提取 DRC 门禁所需字段。
// 只跟踪受信档案中的 DJI Dock 2/3 及其飞行器；retained 报文、旧 epoch 一律不用。
export type Stamped<T> = { value: T; epoch: number; at: number }

export interface AircraftView {
  aircraftSn?: string
  declaredAircraftSn?: string
  model?: Stamped<string>
  drcState?: Stamped<number>
  hmsBlocking?: Stamped<boolean>
  modeCode?: Stamped<number>
  capacity?: Stamped<number>
  lowThreshold?: Stamped<number>
  seriousThreshold?: Stamped<number>
  firmware?: Stamped<string>
  controlSource?: Stamped<string>
  // 飞行器 OSD 位置：height 为 WGS84 椭球高，elevation 为相对起飞点高度。
  position?: Stamped<{ latitude: number; longitude: number; height: number; elevation?: number }>
  commanderHeight?: Stamped<number>
  dockPosition?: Stamped<{ latitude: number; longitude: number }>
}

type Record_ = Pick<MqttMessageRecord, 'direction' | 'retain' | 'topic' | 'payload'>
type Fields = Omit<AircraftView, 'aircraftSn' | 'declaredAircraftSn'>
type Json = Record<string, unknown>

const isJson = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value)
const integer = (value: unknown): number | undefined => Number.isSafeInteger(value) ? value as number : undefined
const finite = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined
// 经纬度同时为 0 视为未定位。
const coordinates = (data: Json) => {
  const latitude = finite(data.latitude)
  const longitude = finite(data.longitude)
  return latitude !== undefined && longitude !== undefined && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
    && (latitude !== 0 || longitude !== 0) ? { latitude, longitude } : undefined
}
const text = (value: unknown, max = 128): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined
const TOPIC = /^(?:thing|sys)\/product\/([A-Za-z0-9_-]{1,128})\/(osd|state|events|status)$/

export class AircraftStateTracker {
  private readonly fields = new Map<string, Fields>()
  private readonly topology = new Map<string, Stamped<{ sn: string; model: string } | undefined>>()

  constructor(
    private readonly profile: (profileId: string) => Pick<ConnectionProfile, 'devices'> | undefined,
    private readonly now: () => number = () => performance.now(),
    private readonly onControlSource?: (profileId: string, sn: string, epoch: number) => void,
  ) {}

  observe(profileId: string, epoch: number, record: Record_): void {
    if (record.direction !== 'in' || record.retain || record.payload.length > 256 * 1024) return
    const match = TOPIC.exec(record.topic)
    if (!match) return
    const [, sn, channel] = match
    const docks = this.docks(profileId)
    const gateway = docks.has(sn)
    const aircraft = !gateway && [...docks].some(dock => this.aircraftOf(profileId, dock) === sn)
    if (!gateway && !aircraft) return
    let message: Json
    try {
      const parsed: unknown = JSON.parse(record.payload)
      if (!isJson(parsed) || !isJson(parsed.data)) return
      message = parsed
    } catch { return }
    const data = message.data as Json
    const at = this.now()
    const stamp = <T>(value: T | undefined): Stamped<T> | undefined => value === undefined ? undefined : { value, epoch, at }
    const key = `${profileId}:${sn}`
    const set = (patch: Fields) => {
      const next = { ...this.fields.get(key) }
      for (const [field, value] of Object.entries(patch)) if (value) (next as Json)[field] = value
      this.fields.set(key, next)
    }
    if (gateway && channel === 'status' && record.topic.startsWith('sys/') && message.method === 'update_topo' && Array.isArray(data.sub_devices)) {
      const child = data.sub_devices.find(item => isJson(item) && String(item.domain) === '0' && text(item.sn))
      const model = isJson(child) ? [child.domain, child.type, child.sub_type].map(String).join('-') : undefined
      this.topology.set(key, { value: isJson(child) && model ? { sn: String(child.sn), model } : undefined, epoch, at })
    } else if (gateway && channel === 'osd') {
      set({ drcState: stamp(integer(data.drc_state)), dockPosition: stamp(coordinates(data)) })
    } else if (gateway && channel === 'events' && message.method === 'hms' && Array.isArray(data.list)) {
      // 提醒（1）或警告（2）级、且设备类型为飞行器（domain 0）的 HMS 阻止解锁。
      set({ hmsBlocking: stamp(data.list.some(item => isJson(item) && (integer(item.level) ?? 0) >= 1
        && typeof item.device_type === 'string' && item.device_type.startsWith('0-'))) })
    } else if (aircraft && channel === 'osd') {
      const capacity = isJson(data.battery) ? integer(data.battery.capacity_percent) : undefined
      const where = coordinates(data)
      const height = finite(data.height)
      set({
        modeCode: stamp(integer(data.mode_code)), capacity: stamp(capacity),
        position: stamp(where && height !== undefined ? { ...where, height, elevation: finite(data.elevation) } : undefined),
      })
    } else if (aircraft && channel === 'state') {
      const controlSource = stamp(text(data.control_source))
      set({
        controlSource,
        lowThreshold: stamp(integer(data.low_battery_warning_threshold)),
        seriousThreshold: stamp(integer(data.serious_low_battery_warning_threshold)),
        firmware: stamp(text(data.firmware_version, 64)),
        commanderHeight: stamp(finite(data.commander_flight_height)),
      })
      if (controlSource) this.onControlSource?.(profileId, sn, epoch)
    }
  }

  view(profileId: string, gatewaySn: string): AircraftView {
    const gateway = this.fields.get(`${profileId}:${gatewaySn}`) ?? {}
    const topo = this.topology.get(`${profileId}:${gatewaySn}`)
    const aircraftSn = this.aircraftOf(profileId, gatewaySn)
    const aircraft = aircraftSn ? this.fields.get(`${profileId}:${aircraftSn}`) ?? {} : {}
    const model = topo?.value ? { value: topo.value.model, epoch: topo.epoch, at: topo.at } : undefined
    return {
      ...aircraft, drcState: gateway.drcState, hmsBlocking: gateway.hmsBlocking, dockPosition: gateway.dockPosition, model,
      aircraftSn, declaredAircraftSn: this.declared(profileId, gatewaySn),
    }
  }

  clearProfile(profileId: string): void {
    for (const map of [this.fields, this.topology]) for (const key of map.keys()) if (key.startsWith(`${profileId}:`)) map.delete(key)
  }

  // 收到过拓扑就以拓扑为准（拓扑报告无飞行器即视为无）；从未收到拓扑时退回档案中 parentSn 指向该机场的飞行器。
  private aircraftOf(profileId: string, gatewaySn: string): string | undefined {
    const topo = this.topology.get(`${profileId}:${gatewaySn}`)
    return topo ? topo.value?.sn : this.declared(profileId, gatewaySn)
  }

  private declared(profileId: string, gatewaySn: string): string | undefined {
    return this.profile(profileId)?.devices
      .find(device => device.type === 'aircraft' && device.enabled !== false && device.parentSn === gatewaySn)?.sn
  }

  private docks(profileId: string): Set<string> {
    return new Set((this.profile(profileId)?.devices ?? [])
      .filter(device => device.type === 'dock' && device.enabled !== false && resolveDeviceProvider(device) === 'dji'
        && (device.dockModel === 'dock2' || device.dockModel === 'dock3'))
      .map(device => device.sn))
  }
}
