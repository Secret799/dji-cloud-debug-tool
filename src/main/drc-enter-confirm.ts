import type { ConnectionProfile, DrcEnterSummary, DrcPrepareEnterRequest } from '../shared/contracts'
import { resolveDeviceProvider } from '../shared/device-provider'
import { simulationBroker } from './drc-simulation'
import type { DrcTelemetrySource } from './drc-telemetry'

export const ENTER_CONFIRM_TTL_MS = 30_000
export const AUTHORITY_NOTICE = '将先获取飞行控制权，成功后才进入 DRC；退出 DRC 不会自动返航或降落'
const BROKER_ERRORS = new Set(['只支持 TCP 或 TLS 的 MQTT', 'DRC Broker 地址格式无效'])

export interface ResolvedDrcEnter {
  request: DrcPrepareEnterRequest
  profile: ConnectionProfile
  broker: ConnectionProfile
  dockModel: DrcTelemetrySource['dockModel']
  summary: DrcEnterSummary
}

// 从已保存档案解析进入目标；只认启用的 DJI Dock 2 / Dock 3。返回字符串表示拒绝原因。
export const resolveDrcEnter = (profiles: readonly ConnectionProfile[], request: DrcPrepareEnterRequest): ResolvedDrcEnter | string => {
  const profile = profiles.find(item => item.id === request.profileId)
  const broker = profiles.find(item => item.id === request.brokerProfileId)
  const dock = profile?.devices.find(device => device.sn === request.gatewaySn && device.type === 'dock' && device.enabled !== false)
  if (!profile || !broker || !dock) return '未找到保存的机场或 Broker'
  const dockModel = dock.dockModel === 'dock2' || dock.dockModel === 'dock3' ? dock.dockModel : undefined
  if (!dockModel || resolveDeviceProvider(dock) !== 'dji') return '真实 DRC 仅支持已保存的 DJI Dock 2 / Dock 3'
  let derived: ReturnType<typeof simulationBroker>
  try {
    derived = simulationBroker(broker, [])
  } catch (error) {
    return error instanceof Error && BROKER_ERRORS.has(error.message) ? error.message : 'DRC Broker 地址格式无效'
  }
  return {
    request, profile, broker, dockModel,
    summary: {
      gatewaySn: request.gatewaySn,
      profileName: profile.name,
      brokerName: broker.name,
      brokerAddress: derived.address,
      enableTls: derived.enableTls,
      osdFrequency: request.osdFrequency,
      hsiFrequency: request.hsiFrequency,
      notice: AUTHORITY_NOTICE,
    },
  }
}

const fingerprint = (resolved: ResolvedDrcEnter): string => JSON.stringify([
  resolved.summary, resolved.dockModel, resolved.profile.id, resolved.profile.updatedAt, resolved.broker.id, resolved.broker.updatedAt,
])

interface Pending {
  id: string
  expiresAt: number
  epoch: number
  senderId: number
  fingerprint: string
  request: DrcPrepareEnterRequest
}

export interface DrcEnterCheck {
  profiles: readonly ConnectionProfile[]
  epoch?: number
  senderId: number
  foreground: boolean
}

// 同一时刻只保留一个短效确认；任何一次 enter 尝试都会作废它，无论成功与否。
export class DrcEnterConfirmations {
  private pending?: Pending

  constructor(private readonly now: () => number = () => performance.now(), private readonly ttlMs = ENTER_CONFIRM_TTL_MS) {}

  issue(resolved: ResolvedDrcEnter, epoch: number, senderId: number): { confirmId: string; expiresInMs: number } {
    const id = crypto.randomUUID()
    this.pending = { id, expiresAt: this.now() + this.ttlMs, epoch, senderId, fingerprint: fingerprint(resolved), request: resolved.request }
    return { confirmId: id, expiresInMs: this.ttlMs }
  }

  take(id: string, check: DrcEnterCheck): ResolvedDrcEnter | string {
    const pending = this.pending
    this.pending = undefined
    if (!pending || pending.id !== id) return '进入确认已失效，请重新准备'
    if (this.now() >= pending.expiresAt) return '进入确认已过期，请重新准备'
    if (!check.foreground || check.senderId !== pending.senderId) return '窗口不在前台'
    if (check.epoch !== pending.epoch) return '控制连接已变化，请重新准备'
    const resolved = resolveDrcEnter(check.profiles, pending.request)
    if (typeof resolved === 'string') return resolved
    return fingerprint(resolved) === pending.fingerprint ? resolved : '机场或连接配置已变化，请重新准备'
  }

  pendingProfileId(): string | undefined {
    return this.pending?.request.profileId
  }

  clear(): void {
    this.pending = undefined
  }
}
