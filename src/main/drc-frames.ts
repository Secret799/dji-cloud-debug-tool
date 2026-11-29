import type { DrcFrame } from './drc-session'

// 帧结构以 DJI Dock 2/3「指令飞行」与「远程控制」页的官方示例为准；seq 一律由主进程会话生成。
export const STICK_NEUTRAL = 1024
const OFFICIAL_SPAN = 660 // 官方杆量范围 [364,1684] = 1024±660

export type StickAxis = 'roll' | 'pitch' | 'throttle' | 'yaw'
export type StickAxes = Record<StickAxis, number>
export interface DrcStickLimits extends StickAxes { lateral: number }

// 设计 §3.5：首发不允许满杆。以下为距中位的最大偏移（设计默认值，签核前不得放宽到 660）。
export const DEFAULT_STICK_LIMITS: Readonly<DrcStickLimits> = { roll: 330, pitch: 330, throttle: 264, yaw: 330, lateral: 330 }

export interface DrcFrameOptions {
  // 未核实，需台架复核：指令飞行页急停示例无顶层 seq，远程控制页与 Topic 定义页示例带 seq。默认带上以便回执关联。
  emergencyStopSeq: boolean
  // 未核实，需台架复核：stick_control 字段表未列 gimbal_pitch，示例为 1024。默认不发；开启时只固定中位。
  gimbalPitch: boolean
}

export const DEFAULT_FRAME_OPTIONS: Readonly<DrcFrameOptions> = { emergencyStopSeq: true, gimbalPitch: false }

const AXES: readonly StickAxis[] = ['roll', 'pitch', 'throttle', 'yaw']
const limitOf = (value: number): number => Number.isFinite(value) ? Math.min(OFFICIAL_SPAN, Math.max(0, Math.trunc(value))) : 0
const channel = (offset: number): number =>
  Math.min(STICK_NEUTRAL + OFFICIAL_SPAN, Math.max(STICK_NEUTRAL - OFFICIAL_SPAN, STICK_NEUTRAL + Math.round(offset)))

// 归一化杆量 [-1,1] → 官方通道值。越界的有限值先裁剪，再按每轴与横向合成上限二次限幅；任一轴非有限返回 undefined，调用方须归中并撤销。
export const stickChannels = (axes: StickAxes, limits: DrcStickLimits = DEFAULT_STICK_LIMITS): StickAxes | undefined => {
  if (!AXES.every(axis => Number.isFinite(axes[axis]))) return undefined
  const offset = {} as StickAxes
  for (const axis of AXES) offset[axis] = Math.min(1, Math.max(-1, axes[axis])) * limitOf(limits[axis])
  const lateral = Math.hypot(offset.roll, offset.pitch)
  const allowed = limitOf(limits.lateral)
  if (lateral > allowed) {
    const scale = lateral ? allowed / lateral : 0
    offset.roll *= scale
    offset.pitch *= scale
  }
  return { roll: channel(offset.roll), pitch: channel(offset.pitch), throttle: channel(offset.throttle), yaw: channel(offset.yaw) }
}

export const stickControlFrame = (seq: number, channels: StickAxes, options: DrcFrameOptions = DEFAULT_FRAME_OPTIONS) => ({
  seq,
  method: 'stick_control',
  data: { ...channels, ...(options.gimbalPitch ? { gimbal_pitch: STICK_NEUTRAL } : {}) },
})

const NEUTRAL: StickAxes = { roll: STICK_NEUTRAL, pitch: STICK_NEUTRAL, throttle: STICK_NEUTRAL, yaw: STICK_NEUTRAL }

export const encodeDrcFrame = (frame: DrcFrame, timestamp: number, options: DrcFrameOptions = DEFAULT_FRAME_OPTIONS): string => {
  const { seq } = frame
  if (frame.kind === 'heartbeat') return JSON.stringify({ seq, method: 'heart_beat', data: { timestamp } })
  if (frame.kind === 'neutral') return JSON.stringify(stickControlFrame(seq, NEUTRAL, options))
  if (frame.kind === 'stick') return JSON.stringify(stickControlFrame(seq, frame.channels ?? NEUTRAL, options))
  if (frame.kind === 'landing') return JSON.stringify({ seq, method: 'drc_emergency_landing', data: {} })
  return JSON.stringify({ ...(options.emergencyStopSeq ? { seq } : {}), method: 'drone_emergency_stop', data: {} })
}

export type DrcReply = { kind: 'heartbeat' | 'stop' | 'landing'; seq?: number; result?: number }

const REPLY_KINDS: Record<string, DrcReply['kind']> = {
  heart_beat: 'heartbeat', drone_emergency_stop: 'stop', drc_emergency_landing: 'landing',
}

// 只解析会话需要关联的上行回包；seq 取与 data 同级的值（data.seq 已废弃）。缺 seq 的急停回包返回 seq 为空，调用方不得当作成功。
export const decodeDrcReply = (parsed: unknown): DrcReply | undefined => {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
  const { method, seq, data } = parsed as Record<string, unknown>
  const kind = typeof method === 'string' && Object.hasOwn(REPLY_KINDS, method) ? REPLY_KINDS[method] : undefined
  if (!kind || !data || typeof data !== 'object' || Array.isArray(data)) return undefined
  const result = (data as Record<string, unknown>).result
  return {
    kind,
    seq: Number.isSafeInteger(seq) && (seq as number) >= 0 ? seq as number : undefined,
    result: Number.isSafeInteger(result) ? result as number : undefined,
  }
}
