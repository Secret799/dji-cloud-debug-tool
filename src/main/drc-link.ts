import type { ConnectionProfile, MqttMessageRecord, OperationResult, PublishRequest } from '../shared/contracts'
import { decodeDrcReply, DEFAULT_FRAME_OPTIONS, encodeDrcFrame, type DrcFrameOptions } from './drc-frames'
import type { AircraftView } from './drc-aircraft-state'
import { armGateDenial, isCloudControlSource, OSD_MAX_AGE_MS } from './drc-arm-gate'
import type { DrcSession } from './drc-session'
import { simulationBroker } from './drc-simulation'
import { isDrcTelemetryMethod, type DrcTelemetrySource } from './drc-telemetry'
import { drcClientOptions, DrcTransport, drcTransportUrl, type DrcTransportOptions } from './drc-transport'

export const DRC_LINK_DISABLED = '真实 DRC 默认关闭'
// 真实链路必须同时满足：开发版（未打包）且显式设置 DJI_STUDIO_ENABLE_DRC=1。
export const drcLinkAllowed = (isPackaged: boolean, env: Record<string, string | undefined>): boolean =>
  !isPackaged && env.DJI_STUDIO_ENABLE_DRC === '1'
// 设计值：expire_time 为秒级绝对时间；官方说明过期不影响已建立的连接，只需覆盖进入窗口。
const CREDENTIAL_TTL_S = 120
const EXIT_REPLY_WINDOW_MS = 10_000
const GRAB_REPLY_TIMEOUT_MS = 10_000
const ACKED_EVENTS = new Set(['drc_status_notify', 'joystick_invalid_notify'])
const BROKER_ERRORS = new Set(['只支持 TCP 或 TLS 的 MQTT', 'DRC Broker 地址格式无效'])

type Transport = Pick<DrcTransport, 'whenReady' | 'write' | 'close'>
type Request = { tid: string; bid: string }
type Envelope = { tid?: unknown; bid?: unknown; method?: unknown; need_reply?: unknown; data?: { result?: unknown } | null }

export interface DrcLinkEnter {
  profile: ConnectionProfile
  gatewaySn: string
  dockModel: DrcTelemetrySource['dockModel']
  broker: ConnectionProfile
  password: string
  existingClientIds: readonly string[]
  osdFrequency: number
  hsiFrequency: number
  stillAllowed: () => boolean
  // 确认时记录的控制连接 epoch；与当前不一致时拒绝进入。
  expectedEpoch?: number
}

export interface DrcLinkDeps {
  session: DrcSession
  runtime: (profileId: string) => { status: string; epoch: number } | undefined
  publish: (request: PublishRequest) => Promise<OperationResult>
  telemetry: (source: DrcTelemetrySource, payload: Buffer, parsed: unknown) => void
  transport?: (options: DrcTransportOptions) => Transport
  aircraft?: (profileId: string, gatewaySn: string) => AircraftView
  signoff?: ReadonlySet<string>
  frameOptions?: DrcFrameOptions
  clock?: () => number
  monotonic?: () => number
}

interface Owned {
  sessionId: string
  source: DrcTelemetrySource
  bid: string
  enter?: Request
  exit?: Request & { expiresAt: number; settle: (confirmed: boolean) => void }
  grabSentAt: number
  controlSource?: string
  controlSourceFault?: boolean
}

const matches = (request: Request | undefined, message: Envelope): boolean =>
  Boolean(request && message.tid === request.tid && message.bid === request.bid)

// 真实 DRC 链路：进入/退出经常规链路 services 下发并严格匹配回执；杆量、心跳与应急帧只走专用传输。
export class DrcLinkController {
  private owned?: Owned
  private grab?: Request & { profileId: string; gatewaySn: string; epoch: number; settle: (result: 'ok' | 'rejected') => void }
  private entering = false
  private grabSentAt = 0
  private readonly clock: () => number
  private readonly monotonic: () => number

  constructor(private readonly deps: DrcLinkDeps) {
    this.clock = deps.clock ?? Date.now
    this.monotonic = deps.monotonic ?? (() => performance.now())
  }

  owns(sessionId: string): boolean {
    return this.owned?.sessionId === sessionId
  }

  async enter(request: DrcLinkEnter): Promise<OperationResult> {
    const { session } = this.deps
    if (this.entering || !session.available()) return { ok: false, error: '已有 DRC 会话、正在进入或正在恢复 WebDAV' }
    const runtime = this.deps.runtime(request.profile.id)
    if (runtime?.status !== 'connected') return { ok: false, error: '控制连接未就绪' }
    if (request.expectedEpoch !== undefined && runtime.epoch !== request.expectedEpoch) return { ok: false, error: '控制连接已变化，请重新准备' }
    let broker: ReturnType<typeof simulationBroker>
    let url: string
    try {
      broker = simulationBroker(request.broker, request.existingClientIds, [`drc-${request.gatewaySn}`, 'hangarlab-drc'])
      url = drcTransportUrl(request.broker, broker.address)
    } catch (error) {
      return { ok: false, error: error instanceof Error && BROKER_ERRORS.has(error.message) ? error.message : 'DRC Broker 地址格式无效' }
    }
    const { epoch } = runtime
    const { profile, gatewaySn } = request
    const source: DrcTelemetrySource = { profileId: profile.id, gatewaySn, epoch, dockModel: request.dockModel }
    let sessionId: string | undefined
    let transport: Transport | undefined
    this.entering = true
    try {
      // 证书文件等本地准备先于任何下发，失败时不会留下已抢到的控制权。
      const clientOptions = await drcClientOptions(request.broker, request.password, broker.toolClientId)
      // 先经常规链路抢飞行控制权，严格匹配回执且 result 为 0 才建立专用链路；失败或超时不重试。
      const authority = await this.grabAuthority(profile.id, gatewaySn, epoch)
      if (authority) return { ok: false, error: authority }
      const afterGrab = this.deps.runtime(profile.id)
      if (afterGrab?.status !== 'connected' || afterGrab.epoch !== epoch || !request.stillAllowed() || !session.available()) {
        return { ok: false, error: '获取飞行控制权后状态已变化，未进入 DRC' }
      }
      transport = (this.deps.transport ?? (options => new DrcTransport(options)))({
        url,
        clientOptions,
        gatewaySn,
        onMessage: (payload, parsed) => { if (sessionId) this.uplink(sessionId, source, payload, parsed) },
        onLost: () => { if (sessionId && session.snapshot().sessionId === sessionId) void session.stop('DRC 专用链路已断开') },
      })
      await transport.whenReady()
      const current = this.deps.runtime(profile.id)
      if (current?.status !== 'connected' || current.epoch !== epoch || !request.stillAllowed()) throw new Error('changed')
      const link = transport
      sessionId = session.begin({ profileId: profile.id, gatewaySn, epoch }, {
        write: frame => link.write(encodeDrcFrame(frame, this.clock(), this.deps.frameOptions ?? DEFAULT_FRAME_OPTIONS)),
        exit: () => this.exit(sessionId!),
        close: () => link.close(),
      }, () => this.armDenial(sessionId!))
      if (!sessionId) throw new Error('busy')
    } catch {
      transport?.close()
      return { ok: false, error: 'DRC 专用链路未就绪：连接、订阅或状态复核失败' }
    } finally {
      this.entering = false
    }
    const enter = { tid: crypto.randomUUID(), bid: crypto.randomUUID() }
    this.owned = { sessionId, source, bid: enter.bid, enter, grabSentAt: this.grabSentAt }
    this.syncControlSource(this.owned)
    const payload = JSON.stringify({
      ...enter,
      timestamp: this.clock(),
      method: 'drc_mode_enter',
      data: {
        mqtt_broker: {
          address: broker.address,
          client_id: broker.dockClientId,
          username: request.broker.username,
          password: request.password,
          expire_time: Math.floor(this.clock() / 1_000) + CREDENTIAL_TTL_S,
          enable_tls: broker.enableTls,
        },
        osd_frequency: request.osdFrequency,
        hsi_frequency: request.hsiFrequency,
      },
    })
    const sent = await this.services(profile.id, gatewaySn, payload)
    if (sent) return { ok: true }
    void session.stop('进入指令未能下发', false)
    return { ok: false, error: '进入指令未能下发' }
  }

  // 先由会话做安全判定，再调用本方法；返回 true 表示主进程已独占应答，记录需标记 handledByMain。
  handleControlMessage(profileId: string, record: Pick<MqttMessageRecord, 'direction' | 'retain' | 'topic' | 'payload'>): boolean {
    this.observeGrab(profileId, record)
    const owned = this.owned
    if (!owned || owned.source.profileId !== profileId || record.direction !== 'in' || record.retain) return false
    const runtime = this.deps.runtime(profileId)
    if (runtime?.status !== 'connected' || runtime.epoch !== owned.source.epoch) return false
    const base = `thing/product/${owned.source.gatewaySn}/`
    if (record.topic !== `${base}services_reply` && record.topic !== `${base}events`) return false
    let message: Envelope
    try { message = JSON.parse(record.payload) as Envelope } catch { return false }
    if (!message || typeof message !== 'object') return false
    const { session } = this.deps
    const live = session.snapshot().sessionId === owned.sessionId
    if (record.topic === `${base}services_reply`) {
      const accepted = message.data?.result === 0
      if (message.method === 'drc_mode_enter' && matches(owned.enter, message)) {
        owned.enter = undefined
        if (live && accepted) session.acceptEnter(owned.sessionId, owned.source.epoch)
        else if (live) void session.stop('设备拒绝进入 DRC')
      } else if (message.method === 'drc_mode_exit' && matches(owned.exit, message)) {
        const exit = owned.exit!
        owned.exit = undefined
        if (this.monotonic() >= exit.expiresAt) return false
        exit.settle(accepted)
        if (accepted) {
          session.release(owned.sessionId)
          this.owned = undefined
        }
      }
      return false
    }
    if (!live || message.need_reply !== 1 || typeof message.method !== 'string' || !ACKED_EVENTS.has(message.method)
      || typeof message.tid !== 'string' || message.bid !== owned.bid) return false
    void this.deps.publish({
      profileId,
      topic: `${base}events_reply`,
      payload: JSON.stringify({ tid: message.tid, bid: message.bid, timestamp: this.clock(), method: message.method, data: { result: 0 } }),
      qos: 0,
      retain: false,
    }).catch(() => undefined)
    return true
  }

  // 真实会话的解锁门禁：机况、电量、HMS、控制源与签核清单，全部取自主进程可信遥测。
  armDenial(sessionId: string): string | undefined {
    const owned = this.owned
    if (owned?.sessionId !== sessionId) return 'DRC 会话已变化'
    const runtime = this.deps.runtime(owned.source.profileId)
    if (runtime?.status !== 'connected' || runtime.epoch !== owned.source.epoch) return '控制连接已变化'
    this.syncControlSource(owned)
    if (owned.controlSourceFault) return '控制源不是云端或已变化'
    return armGateDenial({
      now: this.monotonic(), epoch: owned.source.epoch, view: this.view(owned), signoff: this.deps.signoff ?? new Set(),
      controlSourceBaseline: owned.controlSource,
    })
  }

  // 常规链路 state 里的 control_source 更新后调用：首个抢权后新鲜值作基准，之后变化即一级停止并置顶提示。
  observeControlSource(profileId: string, aircraftSn: string, epoch: number): void {
    const owned = this.owned
    if (owned?.source.profileId !== profileId || owned.source.epoch !== epoch || this.view(owned).aircraftSn !== aircraftSn) return
    this.syncControlSource(owned)
  }

  // 故障隔离只在设备新鲜上报机场 drc_state=0（未连接）后才允许手动解除。
  release(sessionId: string): OperationResult {
    const owned = this.owned
    const { session } = this.deps
    if (owned?.sessionId !== sessionId || session.snapshot().phase !== 'fault') return { ok: false, error: '没有需要解除隔离的真实 DRC 会话' }
    const runtime = this.deps.runtime(owned.source.profileId)
    const drcState = this.view(owned).drcState
    if (runtime?.status !== 'connected' || drcState?.epoch !== runtime.epoch || drcState.value !== 0
      || this.monotonic() - drcState.at > OSD_MAX_AGE_MS) {
      return { ok: false, error: '需等待机场新鲜上报 drc_state=0（未连接）后才能解除隔离' }
    }
    if (!session.release(sessionId, '机场已上报 DRC 未连接，已解除隔离')) return { ok: false, error: '会话状态已变化' }
    this.owned = undefined
    return { ok: true }
  }

  // 专用链路活跃时，同一机场经常规链路收到的 drc/up 遥测不再投影，避免重复计数。
  coversTelemetry(gatewaySn: string): boolean {
    const owned = this.owned
    const { phase, sessionId } = this.deps.session.snapshot()
    return Boolean(owned && owned.source.gatewaySn === gatewaySn && sessionId === owned.sessionId && phase !== 'fault' && phase !== 'idle')
  }

  private view(owned: Owned): AircraftView {
    return this.deps.aircraft?.(owned.source.profileId, owned.source.gatewaySn) ?? {}
  }

  private syncControlSource(owned: Owned): void {
    const latest = this.view(owned).controlSource
    if (!latest || latest.epoch !== owned.source.epoch || latest.at < owned.grabSentAt || owned.controlSourceFault) return
    if (owned.controlSource === undefined) {
      if (isCloudControlSource(latest.value)) owned.controlSource = latest.value
      else this.controlSourceFault(owned, '控制源不是云端（遥控器或未知格式），已停止杆量')
    } else if (latest.value !== owned.controlSource) {
      this.controlSourceFault(owned, '控制源已变化，已停止杆量；本工具只能确认控制权在某个云端，且抢权后未变化')
    }
  }

  private controlSourceFault(owned: Owned, alert: string): void {
    owned.controlSourceFault = true
    if (this.deps.session.snapshot().sessionId === owned.sessionId) this.deps.session.raiseAlert(alert)
  }

  private grabAuthority(profileId: string, gatewaySn: string, epoch: number): Promise<string | undefined> {
    const request = { tid: crypto.randomUUID(), bid: crypto.randomUUID() }
    return new Promise(resolve => {
      const timer = setTimeout(() => finish('获取飞行控制权超时（10 秒），未进入 DRC'), GRAB_REPLY_TIMEOUT_MS)
      const finish = (error?: string) => {
        clearTimeout(timer)
        if (this.grab?.tid === request.tid) this.grab = undefined
        resolve(error)
      }
      this.grab = { ...request, profileId, gatewaySn, epoch, settle: result => finish(result === 'ok' ? undefined : '设备拒绝飞行控制权请求，未进入 DRC') }
      const payload = JSON.stringify({ ...request, timestamp: this.clock(), method: 'flight_authority_grab', data: {} })
      this.grabSentAt = this.monotonic()
      void this.services(profileId, gatewaySn, payload).then(sent => { if (!sent) finish('飞行控制权请求未能下发，未进入 DRC') })
    })
  }

  private observeGrab(profileId: string, record: Pick<MqttMessageRecord, 'direction' | 'retain' | 'topic' | 'payload'>): void {
    const grab = this.grab
    if (!grab || grab.profileId !== profileId || record.direction !== 'in' || record.retain
      || record.topic !== `thing/product/${grab.gatewaySn}/services_reply`) return
    const runtime = this.deps.runtime(profileId)
    if (runtime?.status !== 'connected' || runtime.epoch !== grab.epoch) return
    let message: Envelope
    try { message = JSON.parse(record.payload) as Envelope } catch { return }
    if (message?.method === 'flight_authority_grab' && matches(grab, message)) grab.settle(message.data?.result === 0 ? 'ok' : 'rejected')
  }

  private exit(sessionId: string): Promise<boolean> {
    const owned = this.owned
    const runtime = owned && this.deps.runtime(owned.source.profileId)
    if (owned?.sessionId !== sessionId || runtime?.status !== 'connected' || runtime.epoch !== owned.source.epoch) {
      return Promise.resolve(false)
    }
    owned.exit?.settle(false)
    const exit = { tid: crypto.randomUUID(), bid: crypto.randomUUID() }
    return new Promise(resolve => {
      owned.exit = { ...exit, expiresAt: this.monotonic() + EXIT_REPLY_WINDOW_MS, settle: resolve }
      const payload = JSON.stringify({ ...exit, timestamp: this.clock(), method: 'drc_mode_exit', data: {} })
      void this.services(owned.source.profileId, owned.source.gatewaySn, payload).then(sent => { if (!sent) resolve(false) })
    })
  }

  // QoS 0：常规链路断线时不会由 MQTT.js 补发进入/退出指令（未核实设备对 QoS 的要求，需台架复核）。
  private async services(profileId: string, gatewaySn: string, payload: string): Promise<boolean> {
    try {
      return (await this.deps.publish({ profileId, topic: `thing/product/${gatewaySn}/services`, payload, qos: 0, retain: false })).ok
    } catch {
      return false
    }
  }

  private uplink(sessionId: string, source: DrcTelemetrySource, payload: Buffer, parsed: unknown): void {
    const { session } = this.deps
    if (session.snapshot().sessionId !== sessionId) return
    if (isDrcTelemetryMethod((parsed as { method?: unknown } | undefined)?.method)) {
      this.deps.telemetry(source, payload, parsed)
      return
    }
    const reply = decodeDrcReply(parsed)
    // 缺顶层 seq 的回包无法关联到本次请求，一律不当作成功。
    if (!reply || reply.seq === undefined || (reply.kind !== 'heartbeat' && reply.result !== 0)) return
    session.reply(sessionId, source.epoch, reply.kind, reply.seq)
  }
}
