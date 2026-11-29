import type {
  ConnectionProfile, FlyToPrepareRequest, FlyToPrepareResult, FlyToSnapshot, FlyToStopRequest, FlyToSummary, FlyToTarget, FlyToTaskSnapshot,
  MqttMessageRecord, OperationResult, PublishRequest,
} from '../shared/contracts'
import { resolveDeviceProvider } from '../shared/device-provider'
import { mqttJsonMethod } from '../shared/drc-guard'
import type { AircraftView } from './drc-aircraft-state'
import { OSD_MAX_AGE_MS } from './drc-arm-gate'
import {
  distanceMeters, FLYTO_ACTIVE_MODE_CODE, flyToStartDenial, flyToStopDenial, flyToUpdateDenial, normalizeTarget,
  type FlyToContext, type FlyToLimits,
} from './fly-to-target'
import type { StrictServiceCaller } from './services-call'

export const FLYTO_CONFIRM_TTL_MS = 30_000
export const FLYTO_REPLY_TIMEOUT_MS = 10_000
export const FLYTO_PROGRESS_TIMEOUT_MS = 10_000
const EXTERNAL_HOLD_MS = 30_000
const TERMINAL: ReadonlySet<string> = new Set(['ok', 'failed', 'cancel', 'rejected'])
const PROGRESS_STATUS: Record<string, FlyToTaskSnapshot['status']> = {
  wayline_progress: 'progress', wayline_ok: 'ok', wayline_failed: 'failed', wayline_cancel: 'cancel',
}
const TAKEOFF_TERMINAL = new Set(['wayline_ok', 'wayline_failed', 'wayline_cancel', 'task_finish'])
const FLIGHTTASK_ACTIVE = new Set(['sent', 'in_progress', 'paused'])
const FLYTO_METHODS = new Set(['fly_to_point', 'fly_to_point_update', 'fly_to_point_stop'])
const EVENTS_TOPIC = /^thing\/product\/([A-Za-z0-9_-]{1,128})\/events$/

type Record_ = Pick<MqttMessageRecord, 'direction' | 'retain' | 'topic' | 'payload'>
type Json = Record<string, unknown>
const isJson = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value)
const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined

export interface FlyToDeps {
  caller: Pick<StrictServiceCaller, 'call'>
  publish: (request: PublishRequest) => Promise<OperationResult>
  runtime: (profileId: string) => { status: string; epoch: number } | undefined
  aircraft: (profileId: string, gatewaySn: string) => AircraftView
  drcActive: (profileId: string, gatewaySn: string) => boolean
  limits?: FlyToLimits
  signoff: ReadonlySet<string>
  onChange: (snapshot: FlyToSnapshot) => void
  now?: () => number
  clock?: () => number
}

export interface FlyToCheck { profiles: readonly ConnectionProfile[]; senderId: number; foreground: boolean }

interface Task extends FlyToTaskSnapshot { epoch: number; lastEventAt: number }
interface Pending {
  id: string
  expiresAt: number
  epoch: number
  senderId: number
  fingerprint: string
  request: FlyToPrepareRequest
  target: FlyToTarget
}

const fmt = (target: FlyToTarget) => `${target.latitude.toFixed(6)}, ${target.longitude.toFixed(6)} · 椭球高 ${target.height.toFixed(1)} m`

// 指点飞行的唯一权威：两步确认、先抢权、按 fly_to_id 关联进度；同一时刻只有一个本工具任务。
export class FlyToSession {
  private task?: Task
  private pending?: Pending
  private submitting = false
  private progressTimer?: ReturnType<typeof setTimeout>
  private readonly external = new Map<string, { label: string; until: number }>()
  private readonly now: () => number
  private readonly clock: () => number

  constructor(private readonly deps: FlyToDeps) {
    this.now = deps.now ?? (() => performance.now())
    this.clock = deps.clock ?? Date.now
  }

  snapshot(): FlyToSnapshot {
    if (!this.task) return {}
    const { epoch: _epoch, lastEventAt: _at, ...task } = this.task
    return { task: { ...task, target: { ...task.target } } }
  }

  // 本工具任务未结束（或正在提交）时占用该机场，DRC 进入与通用 FlyTo 发布都须让路。
  busy(profileId: string, gatewaySn: string): boolean {
    const task = this.task
    return this.submitting || Boolean(task && task.profileId === profileId && task.gatewaySn === gatewaySn && !TERMINAL.has(task.status))
  }

  blocksPublish(topic: string, payload: string): boolean {
    const sn = /^thing\/product\/([A-Za-z0-9_-]{1,128})\/services$/.exec(topic)?.[1]
    const task = this.task
    return Boolean(sn && FLYTO_METHODS.has(mqttJsonMethod(payload)) && task && task.gatewaySn === sn && !TERMINAL.has(task.status))
  }

  prepare(request: FlyToPrepareRequest, check: FlyToCheck): FlyToPrepareResult {
    const profile = this.resolve(check.profiles, request)
    if (typeof profile === 'string') return { ok: false, error: profile }
    if (!check.foreground) return { ok: false, error: '窗口不在前台' }
    const epoch = this.epoch(request.profileId)
    if (epoch === undefined) return { ok: false, error: '控制连接未就绪' }
    const target = normalizeTarget(request.target)
    const denial = this.denial(request, target, epoch)
    if (denial) return { ok: false, error: denial }
    const id = crypto.randomUUID()
    this.pending = {
      id, expiresAt: this.now() + FLYTO_CONFIRM_TTL_MS, epoch, senderId: check.senderId, request, target,
      fingerprint: this.fingerprint(profile, request.gatewaySn),
    }
    return { ok: true, confirmId: id, expiresInMs: FLYTO_CONFIRM_TTL_MS, summary: this.summary(request, target, profile) }
  }

  async submit(confirmId: string, check: FlyToCheck): Promise<OperationResult> {
    const pending = this.pending
    this.pending = undefined
    if (!pending || pending.id !== confirmId) return { ok: false, error: '指点飞行确认已失效，请重新准备' }
    if (this.now() >= pending.expiresAt) return { ok: false, error: '指点飞行确认已过期，请重新准备' }
    if (!check.foreground || check.senderId !== pending.senderId) return { ok: false, error: '窗口不在前台' }
    const { request, target, epoch } = pending
    if (this.epoch(request.profileId) !== epoch) return { ok: false, error: '控制连接已变化，请重新准备' }
    const profile = this.resolve(check.profiles, request)
    if (typeof profile === 'string') return { ok: false, error: profile }
    if (this.fingerprint(profile, request.gatewaySn) !== pending.fingerprint) return { ok: false, error: '机场或连接配置已变化，请重新准备' }
    if (this.submitting) return { ok: false, error: '另一条指点飞行指令正在提交' }
    const denial = this.denial(request, target, epoch)
    if (denial) return { ok: false, error: denial }
    this.submitting = true
    try {
      if (request.kind === 'start') return await this.start(request, target, epoch)
      return await this.update(request, target, epoch)
    } finally {
      this.submitting = false
    }
  }

  // 一键结束：不经两步确认，只针对本工具当前任务；复查机场、连接 epoch 与任务归属，同一时刻只有一条在途，从不自动重发。
  async stop(request: FlyToStopRequest, check: Pick<FlyToCheck, 'profiles'>): Promise<OperationResult> {
    const task = this.task
    if (!task || task.id !== request.taskId || task.profileId !== request.profileId || task.gatewaySn !== request.gatewaySn) {
      return { ok: false, error: '只能结束本工具发起的当前指点飞行任务' }
    }
    if (TERMINAL.has(task.status)) return { ok: false, error: '该指点飞行任务已结束' }
    if (task.status === 'sending') return { ok: false, error: '等待 fly_to_point 回执后才能结束' }
    if (task.stopPending) return { ok: false, error: '结束指令正在等待回执，不会重复下发' }
    const profile = this.resolve(check.profiles, request)
    if (typeof profile === 'string') return { ok: false, error: profile }
    const epoch = this.epoch(task.profileId)
    if (epoch === undefined || epoch !== task.epoch) return { ok: false, error: '控制连接已变化，无法确认任务归属，请由现场处置' }
    const denial = flyToStopDenial({ now: this.now(), epoch, view: this.deps.aircraft(task.profileId, task.gatewaySn) })
    if (denial) return { ok: false, error: denial }
    task.stopPending = true
    this.emit()
    const outcome = await this.deps.caller.call(task.profileId, task.gatewaySn, epoch, 'fly_to_point_stop', {}, FLYTO_REPLY_TIMEOUT_MS)
    task.stopPending = false
    if (this.task !== task) return { ok: false, error: '任务已变化' }
    if (!('result' in outcome)) {
      this.emit()
      return { ok: false, error: `结束指点飞行回执${outcome.error === 'timeout' ? '超时' : '未能下发'}，以进度事件为准；不会自动重发` }
    }
    if (outcome.result !== 0) {
      this.emit()
      return { ok: false, error: `设备拒绝结束指点飞行（${outcome.result}）` }
    }
    task.stopRequested = true
    this.emit()
    return { ok: true }
  }

  // 只读跟踪：本工具任务按 fly_to_id；一键起飞与航线进度只用于互斥，从不与 fly_to_id 混用。返回 true 表示主进程已应答。
  observe(profileId: string, record: Record_): boolean {
    if (record.direction !== 'in' || record.retain) return false
    const sn = EVENTS_TOPIC.exec(record.topic)?.[1]
    if (!sn) return false
    let message: Json
    try {
      const parsed: unknown = JSON.parse(record.payload)
      if (!isJson(parsed) || !isJson(parsed.data)) return false
      message = parsed
    } catch { return false }
    const data = message.data as Json
    if (message.method === 'takeoff_to_point_progress' || message.method === 'flighttask_progress') {
      const takeoff = message.method === 'takeoff_to_point_progress'
      const status = takeoff ? data.status : isJson(data.output) ? data.output.status : undefined
      const active = typeof status === 'string' && (takeoff ? !TAKEOFF_TERMINAL.has(status) : FLIGHTTASK_ACTIVE.has(status))
      const key = `${profileId}:${sn}`
      if (active) this.external.set(key, { label: takeoff ? '一键起飞进行中，不能指点飞行' : '航线任务进行中，不能指点飞行', until: this.now() + EXTERNAL_HOLD_MS })
      else this.external.delete(key)
      return false
    }
    const task = this.task
    if (message.method !== 'fly_to_point_progress' || !task || task.profileId !== profileId || task.gatewaySn !== sn
      || data.fly_to_id !== task.id) return false
    this.apply(task, message, data)
    if (message.need_reply === 1 && typeof message.tid === 'string' && typeof message.bid === 'string') {
      void this.deps.publish({
        profileId, topic: `thing/product/${sn}/events_reply`, qos: 0, retain: false,
        payload: JSON.stringify({ tid: message.tid, bid: message.bid, timestamp: this.clock(), method: 'fly_to_point_progress', data: { result: 0 } }),
      }).catch(() => undefined)
    }
    return true
  }

  connectionChanged(profileId: string, epoch: number, connected: boolean): void {
    if (!connected) for (const key of this.external.keys()) if (key.startsWith(`${profileId}:`)) this.external.delete(key)
    if (this.pending?.request.profileId === profileId) this.pending = undefined
    const task = this.task
    if (task?.profileId === profileId && !TERMINAL.has(task.status) && (!connected || epoch !== task.epoch)) this.unknown(task, '控制连接已变化，状态未知')
  }

  // 「状态未知」只能人工解除，且须机场新鲜上报飞行器已不在指令飞行状态；终态可直接清除。
  release(taskId: string): OperationResult {
    const task = this.task
    if (!task || task.id !== taskId) return { ok: false, error: '没有该指点飞行任务' }
    if (!TERMINAL.has(task.status)) {
      if (task.status !== 'unknown') return { ok: false, error: '任务进行中，不能解除跟踪' }
      const epoch = this.epoch(task.profileId)
      const mode = this.deps.aircraft(task.profileId, task.gatewaySn).modeCode
      if (epoch === undefined || mode?.epoch !== epoch || this.now() - mode.at > OSD_MAX_AGE_MS || mode.value === FLYTO_ACTIVE_MODE_CODE) {
        return { ok: false, error: '需等待飞行器新鲜上报已不在「指令飞行」状态后才能解除跟踪' }
      }
    }
    clearTimeout(this.progressTimer)
    this.task = undefined
    this.emit()
    return { ok: true }
  }

  private async start(request: Extract<FlyToPrepareRequest, { kind: 'start' }>, target: FlyToTarget, epoch: number): Promise<OperationResult> {
    const { profileId, gatewaySn } = request
    const grab = await this.deps.caller.call(profileId, gatewaySn, epoch, 'flight_authority_grab', {}, FLYTO_REPLY_TIMEOUT_MS)
    if (!('result' in grab)) return { ok: false, error: grab.error === 'timeout' ? '获取飞行控制权超时（10 秒），未下发指点飞行' : '飞行控制权请求未能下发' }
    if (grab.result !== 0) return { ok: false, error: `设备拒绝飞行控制权请求（${grab.result}），未下发指点飞行` }
    const again = this.epoch(profileId) === epoch ? this.denial(request, target, epoch) : '控制连接已变化'
    if (again) return { ok: false, error: `获取飞行控制权后状态已变化，未下发指点飞行：${again}` }
    // 先登记再下发：进度事件可能早于回执到达。
    const task: Task = { id: crypto.randomUUID(), profileId, gatewaySn, epoch, status: 'sending', target, maxSpeed: request.maxSpeed, lastEventAt: 0 }
    this.task = task
    this.emit()
    const outcome = await this.deps.caller.call(profileId, gatewaySn, epoch, 'fly_to_point',
      { fly_to_id: task.id, max_speed: request.maxSpeed, points: [target] }, FLYTO_REPLY_TIMEOUT_MS)
    if (this.task !== task) return { ok: false, error: '任务已变化' }
    if (!('result' in outcome)) {
      this.unknown(task, outcome.error === 'timeout' ? '等待 fly_to_point 回执超时，状态未知' : '指令下发失败，设备是否收到未知')
      return { ok: false, error: task.reason! }
    }
    if (outcome.result !== 0) {
      if (!TERMINAL.has(task.status)) Object.assign(task, { status: 'rejected', result: outcome.result, reason: '设备拒绝指点飞行' })
      clearTimeout(this.progressTimer)
      this.emit()
      return { ok: false, error: `设备拒绝指点飞行（${outcome.result}）` }
    }
    if (task.status === 'sending') task.status = 'accepted'
    if (!TERMINAL.has(task.status)) this.armProgressTimer(task)
    this.emit()
    return { ok: true }
  }

  private async update(request: Extract<FlyToPrepareRequest, { kind: 'update' }>, target: FlyToTarget, epoch: number): Promise<OperationResult> {
    const task = this.task!
    const outcome = await this.deps.caller.call(request.profileId, request.gatewaySn, epoch, 'fly_to_point_update',
      { max_speed: request.maxSpeed, points: [target] }, FLYTO_REPLY_TIMEOUT_MS)
    if (this.task !== task) return { ok: false, error: '任务已变化' }
    if (!('result' in outcome)) {
      if (!TERMINAL.has(task.status)) this.unknown(task, '更新回执超时，目标点状态未知')
      return { ok: false, error: `更新目标点回执${outcome.error === 'timeout' ? '超时' : '未能下发'}，以进度事件为准` }
    }
    if (outcome.result !== 0) return { ok: false, error: `设备拒绝更新目标点（${outcome.result}）` }
    Object.assign(task, { target, maxSpeed: request.maxSpeed })
    this.emit()
    return { ok: true }
  }

  private apply(task: Task, message: Json, data: Json): void {
    const status = typeof data.status === 'string' ? PROGRESS_STATUS[data.status] : undefined
    if (!status || TERMINAL.has(task.status)) return
    const at = finite(message.timestamp)
    if (status === 'progress' && at !== undefined && at < task.lastEventAt) return
    if (at !== undefined) task.lastEventAt = Math.max(task.lastEventAt, at)
    Object.assign(task, {
      status, reason: undefined, result: finite(data.result),
      remainingDistance: finite(data.remaining_distance), remainingTime: finite(data.remaining_time),
    })
    if (TERMINAL.has(status)) clearTimeout(this.progressTimer)
    else this.armProgressTimer(task)
    this.emit()
  }

  private armProgressTimer(task: Task): void {
    clearTimeout(this.progressTimer)
    this.progressTimer = setTimeout(() => {
      if (this.task === task && !TERMINAL.has(task.status)) this.unknown(task, '超过 10 秒未收到进度事件，状态未知')
    }, FLYTO_PROGRESS_TIMEOUT_MS)
  }

  private unknown(task: Task, reason: string): void {
    clearTimeout(this.progressTimer)
    Object.assign(task, { status: 'unknown', reason })
    this.emit()
  }

  private denial(request: FlyToPrepareRequest, target: FlyToTarget, epoch: number): string | undefined {
    const { profileId, gatewaySn } = request
    const external = this.external.get(`${profileId}:${gatewaySn}`)
    const ctx: FlyToContext = {
      now: this.now(), epoch, view: this.deps.aircraft(profileId, gatewaySn), limits: this.deps.limits, signoff: this.deps.signoff,
      drcActive: this.deps.drcActive(profileId, gatewaySn), externalTask: external && external.until > this.now() ? external.label : undefined,
    }
    const task = this.task
    if (request.kind === 'start') {
      if (task && !TERMINAL.has(task.status)) return '本工具已有指点飞行任务未结束，不能发第二个'
      return flyToStartDenial(ctx, target, request.maxSpeed)
    }
    if (!task || task.id !== request.taskId || task.profileId !== profileId || task.gatewaySn !== gatewaySn) {
      return '只能更新本工具发起的当前指点飞行任务'
    }
    if (TERMINAL.has(task.status)) return '该指点飞行任务已结束'
    return task.status === 'progress' ? flyToUpdateDenial(ctx, target, request.maxSpeed) : '任务进度不明确，不能更新目标点'
  }

  private summary(request: FlyToPrepareRequest, target: FlyToTarget, profile: ConnectionProfile): FlyToSummary {
    const view = this.deps.aircraft(request.profileId, request.gatewaySn)
    const position = view.position?.value
    const commander = view.commanderHeight
    const dock = view.dockPosition?.value
    const height = ['高度为 WGS84 椭球高，不是海拔或相对起飞点高度', '飞行器相对起飞点低于 20 m 时会先上升到 20 m',
      '飞行器会先爬升到指点飞行高度 commander_flight_height（相对起飞点，全局生效）']
    return {
      kind: request.kind, gatewaySn: request.gatewaySn, profileName: profile.name, aircraftSn: view.aircraftSn ?? '未知',
      taskId: request.kind === 'start' ? undefined : request.taskId,
      target, previousTarget: request.kind === 'update' ? this.task?.target : undefined,
      maxSpeed: request.maxSpeed,
      aircraftPosition: position ? `${fmt(position)}${position.elevation === undefined ? '' : ` · 相对起飞点 ${position.elevation.toFixed(1)} m`}` : '未知',
      distanceFromDock: target && dock && this.deps.limits
        ? `${distanceMeters(dock, target).toFixed(0)} m（区域边界 ${this.deps.limits.radius} m）` : undefined,
      commanderFlightHeight: commander && commander.epoch === this.epoch(request.profileId) ? `${commander.value.toFixed(1)} m（相对起飞点）` : '未知',
      notices: request.kind === 'start' ? ['将先获取飞行控制权，成功后才下发指点飞行', ...height]
        : ['只更新本工具当前任务的目标点；更新指令不携带任务 ID', ...height],
    }
  }

  private resolve(profiles: readonly ConnectionProfile[], request: Pick<FlyToPrepareRequest, 'profileId' | 'gatewaySn'>): ConnectionProfile | string {
    const profile = profiles.find(item => item.id === request.profileId)
    const dock = profile?.devices.find(device => device.sn === request.gatewaySn && device.type === 'dock' && device.enabled !== false)
    if (!profile || !dock) return '未找到保存的机场'
    if (resolveDeviceProvider(dock) !== 'dji' || (dock.dockModel !== 'dock2' && dock.dockModel !== 'dock3')) return '指点飞行仅支持已保存的 DJI Dock 2 / Dock 3'
    return profile
  }

  private fingerprint(profile: ConnectionProfile, gatewaySn: string): string {
    return JSON.stringify([profile.id, profile.updatedAt, profile.devices.find(device => device.sn === gatewaySn)?.dockModel])
  }

  private epoch(profileId: string): number | undefined {
    const runtime = this.deps.runtime(profileId)
    return runtime?.status === 'connected' ? runtime.epoch : undefined
  }

  private emit(): void {
    this.deps.onChange(this.snapshot())
  }
}
