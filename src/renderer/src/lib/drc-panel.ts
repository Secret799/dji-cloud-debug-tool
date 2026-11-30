import type { DjiDevice, DrcSimulationRequest, DrcSnapshot, DrcStickAxes, DrcTelemetryBatch, OperationResult } from '../../../shared/contracts'
import { resolveDeviceProvider } from '../../../shared/device-provider'
import { renewRequest, trackNonNeutral, type PressedKeys } from './drc-input'

// 实时飞控面板纯逻辑。渲染端的禁用状态只是显示，安全判定以主进程返回为准。
export const DRC_EXIT_NOTICE = '退出 DRC 不会自动返航或降落，飞行器可能保持悬停，请确认由返航或现场遥控器接管。'
export const DRC_LANDING_NOTICE = '不会回舱，落地后需人工拾取'
export const DRC_DISABLED_REASON = '真实 DRC 默认关闭：仅开发版设置 DJI_STUDIO_ENABLE_DRC=1 后可用'
export const DRC_TELEMETRY_STALE_MS = 2_000
export const DRC_TAKEOVER_ALERT = '控制权已被现场遥控器接管'

export type DrcEntry = { visible: false } | { visible: true; enabled: boolean; reason?: string }

// 只对启用的 DJI Dock 2 / Dock 3 显示页签；SuperDock、其他机型与未保存设备不显示。
export const drcEntry = (device: DjiDevice | undefined, linkEnabled: boolean): DrcEntry => {
  if (!device || device.type !== 'dock' || device.enabled === false || resolveDeviceProvider(device) !== 'dji'
    || (device.dockModel !== 'dock2' && device.dockModel !== 'dock3')) return { visible: false }
  return linkEnabled ? { visible: true, enabled: true } : { visible: true, enabled: false, reason: DRC_DISABLED_REASON }
}

export type DrcStatusTone = 'idle' | 'entering' | 'disarmed' | 'armed' | 'exiting' | 'fault'
export interface DrcStatusView { tone: DrcStatusTone; label: string; detail: string }

export const drcStatusView = (state: DrcSnapshot): DrcStatusView => {
  if (state.phase === 'entering') return { tone: 'entering', label: '进入中', detail: '正在获取控制权并建立 DRC 链路' }
  if (state.phase === 'entered' && state.armed) return { tone: 'armed', label: '正在控制', detail: '杆量每 150 ms 续租，松开或失焦立即归中' }
  if (state.phase === 'entered') return { tone: 'disarmed', label: '已进入未解锁', detail: '已进入 DRC，杆量未解锁' }
  if (state.phase === 'exiting') return { tone: 'exiting', label: '退出中', detail: '正在停发并退出 DRC' }
  if (state.phase === 'fault') return { tone: 'fault', label: '已停发（设备未确认）', detail: '本地已停发，设备是否退出 DRC 尚未确认' }
  return { tone: 'idle', label: '未连接', detail: '未进入 DRC' }
}

// 会话是否属于当前机场；另一台机场占用时本页只读。
export const drcOwnership = (state: DrcSnapshot, profileId: string, gatewaySn: string): 'none' | 'mine' | 'other' => {
  if (!state.sessionId) return 'none'
  return state.profileId === profileId && state.gatewaySn === gatewaySn ? 'mine' : 'other'
}

// 应急按钮始终显示；不可用时给原因而不是隐藏。紧急降落发出后急停仍可用（由主进程按方法分别限流）。
export const drcEmergencyBlocker = (state: DrcSnapshot, mine: boolean): string | undefined => {
  if (!mine || state.phase !== 'entered') return '未进入 DRC'
  // 与主进程一致：只有遥控器夺权（reason=4）会拒绝应急帧；控制源变化不阻止急停。
  if (state.alert === DRC_TAKEOVER_ALERT) return '控制权已被现场遥控器接管，请由现场处置'
  return undefined
}

const number = (value: unknown, digits = 1, unit = ''): string =>
  typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(digits)}${unit}` : '—'

export interface DrcInstrumentRow { label: string; value: string }
export interface DrcInstrumentView { status: 'empty' | 'stale' | 'fresh'; rows: DrcInstrumentRow[] }

// 投影批次 + 渲染端收到时间；超过 2 s 整块置灰。高度基准未核实，只作显示。
export const drcInstrumentView = (batch: DrcTelemetryBatch | undefined, receivedAt: number | undefined, now: number): DrcInstrumentView => {
  if (!batch || receivedAt === undefined) return { status: 'empty', rows: [] }
  const osd = batch.samples.osd_info_push?.values ?? {}
  const hsi = batch.samples.hsi_info_push?.values ?? {}
  const delay = batch.samples.delay_info_push?.values ?? {}
  const drone = batch.samples.drc_drone_state_push?.values ?? {}
  const horizontal = typeof osd.speed_x === 'number' && typeof osd.speed_y === 'number' ? Math.hypot(osd.speed_x, osd.speed_y) : undefined
  return {
    status: now - receivedAt > DRC_TELEMETRY_STALE_MS ? 'stale' : 'fresh',
    rows: [
      { label: '高度（基准未核实）', value: number(osd.height, 1, ' m') },
      { label: '水平速度', value: number(horizontal, 1, ' m/s') },
      { label: '垂直速度', value: number(osd.speed_z, 1, ' m/s') },
      { label: '航向', value: number(osd.attitude_head, 1, '°') },
      { label: '云台俯仰', value: number(osd.gimbal_pitch, 1, '°') },
      { label: '上方避障', value: number(hsi.up_distance, 0, ' mm') },
      { label: '下方避障', value: number(hsi.down_distance, 0, ' mm') },
      { label: '图传指令延时', value: number(delay.sdr_cmd_delay, 0, ' ms') },
      { label: '飞行器 mode_code', value: number(drone.mode_code, 0) },
    ],
  }
}

type RenewRequest = Extract<DrcSimulationRequest, { action: 'renew' }>

// 每 150 ms 由调用方触发一次；只允许一条续租在途，未回不积压。连续非中位达 15 s 时回调并停止发送。
export class DrcRenewLoop {
  private version = 0
  private inFlight = false
  private since?: number

  constructor(
    private readonly send: (request: RenewRequest) => Promise<OperationResult>,
    private readonly onExpired: () => void,
  ) {}

  tick(sessionId: string, pressed: PressedKeys, axes: DrcStickAxes, held: boolean, now: number): boolean {
    if (this.inFlight) return false
    const timing = trackNonNeutral(this.since, axes, now)
    this.since = timing.since
    if (timing.expired) {
      this.since = undefined
      this.onExpired()
      return false
    }
    this.inFlight = true
    void this.send(renewRequest(sessionId, ++this.version, pressed, axes, held))
      .catch(() => undefined)
      .finally(() => { this.inFlight = false })
    return true
  }

  reset(): void {
    this.since = undefined
  }
}
