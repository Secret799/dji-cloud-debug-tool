import type { DrcStickAxes } from './contracts'

// 键位白名单（美国手 Mode 2）：WASD 控升降/偏航，方向键控俯仰/横滚。主进程与渲染端共用这一份。
export const DRC_KEY_BINDINGS = {
  KeyW: ['throttle', 1],
  KeyS: ['throttle', -1],
  KeyA: ['yaw', -1],
  KeyD: ['yaw', 1],
  ArrowUp: ['pitch', 1],
  ArrowDown: ['pitch', -1],
  ArrowLeft: ['roll', -1],
  ArrowRight: ['roll', 1],
} as const satisfies Record<string, readonly [keyof DrcStickAxes, 1 | -1]>

export type DrcKeyCode = keyof typeof DRC_KEY_BINDINGS

export const isDrcKeyCode = (code: unknown): code is DrcKeyCode =>
  typeof code === 'string' && Object.hasOwn(DRC_KEY_BINDINGS, code)

export const NEUTRAL_AXES: Readonly<DrcStickAxes> = { roll: 0, pitch: 0, throttle: 0, yaw: 0 }
export const DRC_RENEW_INTERVAL_MS = 150
export const MAX_NON_NEUTRAL_MS = 15_000
