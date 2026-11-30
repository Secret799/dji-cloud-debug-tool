import { mqttJsonMethod } from '../shared/drc-guard'
import type { DrcSnapshot, MqttMessageRecord, OperationResult } from '../shared/contracts'

export type { DrcSnapshot } from '../shared/contracts'
type Action = 'stop' | 'landing'
type Target = { profileId: string; gatewaySn: string; epoch: number }
export type DrcFrame = { kind: 'heartbeat' | 'neutral' | Action; seq: number }
export interface DrcLink {
  write(frame: DrcFrame): boolean
  exit(): Promise<boolean>
  close(): void
}

interface Active {
  id: string
  target: Target
  link: DrcLink
  accepted: boolean
  armGate: () => string | undefined
  alert?: string
  takenOver: boolean
  linkLost: boolean
  version: number
  enteredDeadline: number
  leaseDeadline: number
  heartbeatSeq?: number
  heartbeatAt: number
  nextHeartbeatAt: number
  pending: Map<Action, { seq: number; expiresAt: number }>
}

const restoreError = 'DRC 会话未确认结束，不能恢复 WebDAV 备份'
const runningDeadlineMs = 3_000

export class DrcSession {
  private current?: Active
  private state: DrcSnapshot = { phase: 'idle', armed: false }
  private sequence = 0
  private heartbeatTimer?: ReturnType<typeof setTimeout>
  private leaseTimer?: ReturnType<typeof setTimeout>
  private backgroundTimer?: ReturnType<typeof setTimeout>
  private finishing?: Promise<void>
  private restoring = false

  constructor(
    private readonly onChange: (state: DrcSnapshot) => void,
    private readonly now = () => performance.now(),
    private readonly canArm: (target: Target) => boolean = () => false,
  ) {}

  snapshot(): DrcSnapshot { return { ...this.state } }

  // 机场锁（任意会话占用）与 WebDAV 恢复互斥：两者都空闲才允许开始新会话。
  available(): boolean { return !this.current && !this.restoring }

  // armGate 返回拒绝原因；真实链路由主进程机况门禁提供，模拟会话默认放行。
  begin(target: Target, link: DrcLink, armGate: () => string | undefined = () => undefined): string | undefined {
    if (this.current || this.restoring) return undefined
    const active: Active = {
      id: crypto.randomUUID(), target: { ...target }, link, accepted: false, armGate, takenOver: false, linkLost: false,
      version: -1, enteredDeadline: this.now() + 12_000, leaseDeadline: 0,
      heartbeatAt: 0, nextHeartbeatAt: this.now(), pending: new Map(),
    }
    this.current = active
    this.setState('entering')
    this.tick(active)
    return active.id
  }

  acceptEnter(id: string, epoch: number): void {
    if (this.matches(id, epoch) && this.state.phase === 'entering' && this.now() < this.current!.enteredDeadline) {
      this.current!.accepted = true
    }
  }

  reply(id: string, epoch: number, kind: DrcFrame['kind'], seq: number): boolean {
    const active = this.current
    if (!active || !this.matches(id, epoch) || !this.running() || this.expired(active)) return false
    if (kind === 'heartbeat' && active.heartbeatSeq === seq) {
      active.heartbeatSeq = undefined
      if (active.accepted) {
        active.heartbeatAt = this.now()
        if (this.state.phase === 'entering') {
          this.setState('entered')
          this.scheduleHeartbeat(active)
        }
      }
      return true
    }
    if (kind === 'stop' || kind === 'landing') {
      const request = active.pending.get(kind)
      if (request?.seq === seq && this.now() < request.expiresAt) {
        active.pending.delete(kind)
        return true
      }
    }
    return false
  }

  // 解锁前的全部条件；返回中文拒绝原因供界面回显。
  armBlocker(id: string): string | undefined {
    const active = this.current
    if (!active || active.id !== id) return 'DRC 会话已变化'
    if (active.takenOver) return '控制权已被现场遥控器接管'
    if (this.state.phase !== 'entered' || this.expired(active)) return 'DRC 链路未就绪'
    if (this.state.armed) return '杆量已解锁'
    if (this.backgroundTimer || !this.canArm(active.target)) return '窗口不在前台'
    return active.armGate()
  }

  arm(id: string): boolean {
    const active = this.current
    if (!active || this.armBlocker(id) !== undefined) return false
    this.setState('entered', true)
    this.scheduleLease(active)
    return true
  }

  renew(id: string, version: number): boolean {
    const active = this.current
    if (!active || active.id !== id || !this.state.armed) return false
    const denial = this.now() >= active.leaseDeadline ? '杆量租约超时' : !this.canArm(active.target) ? '窗口不在前台' : active.armGate()
    if (denial) {
      this.pause(denial)
      return false
    }
    if (!Number.isSafeInteger(version) || version <= active.version) return false
    active.version = version
    this.scheduleLease(active)
    return true
  }

  pause(reason: string, background = false): void {
    const active = this.current
    if (!active || !this.running()) return
    if (background && !this.backgroundTimer) {
      this.backgroundTimer = setTimeout(() => void this.stop('窗口失焦已满 60 秒'), 60_000)
    }
    this.disarm(active, reason)
  }

  foreground(): void {
    clearTimeout(this.backgroundTimer)
    this.backgroundTimer = undefined
  }

  observeEvent(profileId: string, epoch: number, record: Pick<MqttMessageRecord, 'direction' | 'retain' | 'topic' | 'payload'>): void {
    const active = this.current
    if (!active || active.target.profileId !== profileId || active.target.epoch !== epoch || active.linkLost
      || record.direction !== 'in' || record.retain || record.topic !== `thing/product/${active.target.gatewaySn}/events`) return
    try {
      const event = JSON.parse(record.payload)
      if (event?.method !== 'joystick_invalid_notify' || event.data?.reason !== 4) return
    } catch { return }
    active.takenOver = true
    this.raiseAlert('控制权已被现场遥控器接管')
  }

  // 置顶提示：一级停止并在本会话内持续显示，不自动抢权、不自动退出。
  raiseAlert(alert: string): void {
    const active = this.current
    if (!active || !this.running()) return
    active.alert = alert
    this.pause(alert)
  }

  emergency(id: string, action: Action): number | undefined {
    const active = this.current
    if (!active || active.id !== id || active.takenOver || this.state.phase !== 'entered'
      || this.expired(active) || (active.pending.get(action)?.expiresAt ?? 0) > this.now()) return undefined
    this.disarm(active, '应急处置', false)
    const seq = this.write(active, action)
    if (seq !== undefined) active.pending.set(action, { seq, expiresAt: this.now() + runningDeadlineMs })
    return seq
  }

  stop(reason: string, canExit = true): Promise<void> {
    if (this.finishing) return this.finishing
    const active = this.current
    if (!active || !this.running()) return Promise.resolve()
    const armed = this.state.armed
    clearTimeout(this.leaseTimer)
    clearTimeout(this.heartbeatTimer)
    this.foreground()
    this.setState('exiting', false, reason)
    if (armed && canExit) this.write(active, 'neutral')
    let deadline: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<boolean>(resolve => { deadline = setTimeout(() => resolve(false), 300) })
    this.finishing = Promise.race([
      timeout,
      Promise.resolve().then(() => canExit && !active.takenOver && !active.linkLost && active.link.exit()).catch(() => false),
    ]).then(confirmed => {
      clearTimeout(deadline)
      try { active.link.close() } catch { confirmed = false }
      if (confirmed) this.current = undefined
      this.finishing = undefined
      this.setState(confirmed ? 'idle' : 'fault', false, reason)
    })
    return this.finishing
  }

  // 解除故障隔离：严格匹配的迟到退出回执，或主进程已确认设备新鲜上报 drc_state=0。
  release(id: string, reason = '设备已确认退出 DRC'): boolean {
    if (this.state.phase !== 'fault' || this.current?.id !== id) return false
    this.current = undefined
    this.setState('idle', false, reason)
    return true
  }

  connectionChanged(profileId: string, epoch: number, connected: boolean): void {
    const active = this.current
    if (active?.target.profileId === profileId && (!connected || active.target.epoch !== epoch)) {
      active.linkLost = true
      void this.stop('控制连接已变化', false)
    }
  }

  beforeDisconnect(profileId?: string): Promise<void> {
    return !profileId || this.current?.target.profileId === profileId
      ? this.stop('连接即将关闭') : Promise.resolve()
  }

  blocksPublish(topic: string, payload: string): boolean {
    return Boolean(this.current && topic === `thing/product/${this.current.target.gatewaySn}/services`
      && mqttJsonMethod(payload) === 'drc_mode_exit')
  }

  async restore<T>(restore: () => Promise<T>): Promise<T | OperationResult> {
    if (this.current || this.restoring) return { ok: false, error: restoreError }
    this.restoring = true
    try { return await restore() } finally { this.restoring = false }
  }

  assertRestoreAllowed(): void {
    if (this.current) throw new Error(restoreError)
  }

  private matches(id: string, epoch: number): boolean {
    return this.current?.id === id && this.current.target.epoch === epoch
  }

  private running(): boolean {
    return this.state.phase === 'entering' || this.state.phase === 'entered'
  }

  private expired(active: Active): boolean {
    return this.now() >= (this.state.phase === 'entering' ? active.enteredDeadline : active.heartbeatAt + runningDeadlineMs)
  }

  private tick(active: Active): void {
    if (this.current !== active || !this.running()) return
    if (this.expired(active)) {
      void this.stop(this.state.phase === 'entering' ? '进入探测超时' : '心跳超时')
      return
    }
    if (this.now() >= active.nextHeartbeatAt) {
      active.heartbeatSeq = this.write(active, 'heartbeat')
      active.nextHeartbeatAt = this.now() + 1_000
    }
    this.scheduleHeartbeat(active)
  }

  private scheduleHeartbeat(active: Active): void {
    clearTimeout(this.heartbeatTimer)
    const deadline = this.state.phase === 'entering' ? active.enteredDeadline : active.heartbeatAt + runningDeadlineMs
    this.heartbeatTimer = setTimeout(() => this.tick(active), Math.max(0, Math.min(active.nextHeartbeatAt, deadline) - this.now()))
  }

  private scheduleLease(active: Active): void {
    clearTimeout(this.leaseTimer)
    active.leaseDeadline = this.now() + 500
    this.leaseTimer = setTimeout(() => {
      if (this.current === active) this.pause('杆量租约超时')
    }, 500)
  }

  private disarm(active: Active, reason: string, neutral = true): void {
    const armed = this.state.armed
    clearTimeout(this.leaseTimer)
    this.setState(this.state.phase, false, active.takenOver ? '控制权已被现场遥控器接管' : reason)
    if (armed && neutral) this.write(active, 'neutral')
  }

  private write(active: Active, kind: DrcFrame['kind']): number | undefined {
    const seq = ++this.sequence
    try { return active.link.write({ kind, seq }) ? seq : undefined } catch { return undefined }
  }

  private setState(phase: DrcSnapshot['phase'], armed = false, reason?: string): void {
    const alert = this.current?.alert
    this.state = { phase, armed, sessionId: this.current?.id, reason, ...(alert ? { alert } : {}) }
    this.onChange(this.snapshot())
  }
}
