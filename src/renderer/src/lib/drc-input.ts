import type { DrcSimulationRequest, DrcStickAxes } from '../../../shared/contracts'
import { DRC_KEY_BINDINGS, isDrcKeyCode, MAX_NON_NEUTRAL_MS, NEUTRAL_AXES, type DrcKeyCode } from '../../../shared/drc-keys'

// 实时飞控输入纯逻辑：键盘按住集合、指针摇杆、合成杆量与续租载荷。主进程仍以自己的按键快照与租约为准。
export type PressedKeys = ReadonlySet<DrcKeyCode>

export interface KeyInput {
  type: 'keydown' | 'keyup'
  code: string
  repeat?: boolean
  isComposing?: boolean
  editable?: boolean
  modifier?: boolean
}

// 输入法组合、可编辑区域与带 Ctrl/Alt/Meta 的组合键不会新增按键；keyup 无论落在哪里都移出，避免卡键。
// repeat 只表示仍按住，不产生新动作。
export const reduceKeys = (pressed: PressedKeys, input: KeyInput): PressedKeys => {
  if (!isDrcKeyCode(input.code)) return pressed
  if (input.type === 'keyup') {
    if (!pressed.has(input.code)) return pressed
    const next = new Set(pressed)
    next.delete(input.code)
    return next
  }
  if (input.isComposing || input.editable || input.modifier || pressed.has(input.code)) return pressed
  return new Set(pressed).add(input.code)
}

const clamp = (value: number) => Math.max(-1, Math.min(1, value))

// 多键同时有效；同一轴相反方向相互抵消。
export const keyAxes = (pressed: PressedKeys): DrcStickAxes => {
  const axes = { ...NEUTRAL_AXES }
  for (const code of pressed) {
    const [axis, sign] = DRC_KEY_BINDINGS[code]
    axes[axis] = clamp(axes[axis] + sign)
  }
  return axes
}

export interface PointerStick { pointerId?: number; x: number; y: number }
export interface PointerInput {
  type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'lostpointercapture'
  pointerId: number
  x: number
  y: number
  captured?: boolean
}

export const RELEASED_STICK: Readonly<PointerStick> = { x: 0, y: 0 }

// 指针摇杆只跟随取得 pointer capture 的那根指针；抬起、取消或丢失 capture 立即回中。坐标归一化到单位圆内。
export const reducePointer = (stick: PointerStick, input: PointerInput): PointerStick => {
  if (input.type === 'pointerdown') {
    if (stick.pointerId !== undefined || !input.captured) return stick
  } else if (input.pointerId !== stick.pointerId) {
    return stick
  } else if (input.type !== 'pointermove') {
    return RELEASED_STICK
  }
  const x = Number.isFinite(input.x) ? input.x : 0
  const y = Number.isFinite(input.y) ? input.y : 0
  const length = Math.hypot(x, y)
  const scale = length > 1 ? 1 / length : 1
  return { pointerId: input.pointerId, x: x * scale, y: y * scale }
}

// 左摇杆：横向偏航、纵向升降；右摇杆：横向横滚、纵向俯仰（屏幕 y 向下为正，故取反）。
export const pointerAxes = (left: PointerStick, right: PointerStick): DrcStickAxes =>
  ({ yaw: left.x, throttle: -left.y, roll: right.x, pitch: -right.y })

export const mergeAxes = (a: DrcStickAxes, b: DrcStickAxes): DrcStickAxes =>
  ({ roll: clamp(a.roll + b.roll), pitch: clamp(a.pitch + b.pitch), throttle: clamp(a.throttle + b.throttle), yaw: clamp(a.yaw + b.yaw) })

export const isNeutralAxes = (axes: DrcStickAxes): boolean => Object.values(axes).every(value => value === 0)

// 连续非中位计时：到 15 秒视为超时，调用方须归中并要求重新解锁。
export const trackNonNeutral = (since: number | undefined, axes: DrcStickAxes, now: number) => {
  const next = isNeutralAxes(axes) ? undefined : since ?? now
  return { since: next, expired: next !== undefined && now - next >= MAX_NON_NEUTRAL_MS }
}

export const renewRequest = (
  sessionId: string, version: number, pressed: PressedKeys, axes: DrcStickAxes, held: boolean,
): Extract<DrcSimulationRequest, { action: 'renew' }> => ({
  action: 'renew', sessionId, version, pressedCodes: [...pressed].sort(), axes, deadman: held && !isNeutralAxes(axes),
})
