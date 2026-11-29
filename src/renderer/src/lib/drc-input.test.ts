import { describe, expect, it } from 'vitest'
import { keyAxes, mergeAxes, pointerAxes, reduceKeys, reducePointer, RELEASED_STICK, renewRequest, trackNonNeutral, type PressedKeys } from './drc-input'

const press = (pressed: PressedKeys, code: string, patch = {}) => reduceKeys(pressed, { type: 'keydown', code, ...patch })
const lift = (pressed: PressedKeys, code: string, patch = {}) => reduceKeys(pressed, { type: 'keyup', code, ...patch })

describe('DRC keyboard input', () => {
  it('keeps a key held across auto-repeat and releases it on keyup', () => {
    let keys: PressedKeys = new Set()
    keys = press(keys, 'KeyW')
    const held = press(keys, 'KeyW', { repeat: true })
    expect(held).toBe(keys)
    expect([...held]).toEqual(['KeyW'])
    expect(keyAxes(held)).toEqual({ roll: 0, pitch: 0, throttle: 1, yaw: 0 })
    expect(lift(held, 'KeyW').size).toBe(0)
  })

  it('combines several held keys and cancels opposite directions on one axis', () => {
    let keys: PressedKeys = new Set()
    for (const code of ['KeyW', 'KeyD', 'ArrowUp', 'ArrowLeft']) keys = press(keys, code)
    expect(keyAxes(keys)).toEqual({ roll: -1, pitch: 1, throttle: 1, yaw: 1 })
    keys = press(keys, 'KeyS')
    expect(keyAxes(keys).throttle).toBe(0)
  })

  it('ignores IME, editable targets, modifier combos and unbound keys but always honours keyup', () => {
    const empty: PressedKeys = new Set()
    expect(press(empty, 'KeyW', { isComposing: true }).size).toBe(0)
    expect(press(empty, 'KeyW', { editable: true }).size).toBe(0)
    expect(press(empty, 'KeyW', { modifier: true }).size).toBe(0)
    expect(press(empty, 'KeyQ').size).toBe(0)
    expect(lift(new Set(['KeyW'] as const), 'KeyW', { editable: true, isComposing: true }).size).toBe(0)
  })
})

describe('DRC pointer stick', () => {
  it('follows only the captured pointer and clamps to the unit circle', () => {
    let stick = reducePointer(RELEASED_STICK, { type: 'pointerdown', pointerId: 1, x: 0.2, y: -0.3, captured: false })
    expect(stick).toBe(RELEASED_STICK)
    stick = reducePointer(stick, { type: 'pointerdown', pointerId: 1, x: 0.2, y: -0.3, captured: true })
    expect(stick).toEqual({ pointerId: 1, x: 0.2, y: -0.3 })
    expect(reducePointer(stick, { type: 'pointermove', pointerId: 2, x: 1, y: 1 })).toBe(stick)
    expect(reducePointer(stick, { type: 'pointerdown', pointerId: 2, x: 1, y: 1, captured: true })).toBe(stick)
    const far = reducePointer(stick, { type: 'pointermove', pointerId: 1, x: 3, y: 4 })
    expect(Math.hypot(far.x, far.y)).toBeCloseTo(1)
    expect(reducePointer(stick, { type: 'pointermove', pointerId: 1, x: Number.NaN, y: 0 })).toEqual({ pointerId: 1, x: 0, y: 0 })
  })

  it.each(['pointerup', 'pointercancel', 'lostpointercapture'] as const)('recentres on %s', (type) => {
    const stick = { pointerId: 7, x: 0.5, y: 0.5 }
    expect(reducePointer(stick, { type, pointerId: 7, x: 0.5, y: 0.5 })).toEqual(RELEASED_STICK)
    expect(reducePointer(stick, { type, pointerId: 8, x: 0, y: 0 })).toBe(stick)
  })

  it('maps both sticks to axes and merges them with keys within [-1, 1]', () => {
    const axes = pointerAxes({ x: 0.5, y: -1 }, { x: -0.25, y: 0.5 })
    expect(axes).toEqual({ yaw: 0.5, throttle: 1, roll: -0.25, pitch: -0.5 })
    expect(mergeAxes(axes, { roll: -1, pitch: 0, throttle: 1, yaw: 0 })).toEqual({ yaw: 0.5, throttle: 1, roll: -1, pitch: -0.5 })
  })
})

describe('DRC input timing and renew payload', () => {
  it('expires continuous non-neutral input at 15 s and resets on neutral', () => {
    const axes = { roll: 0, pitch: 1, throttle: 0, yaw: 0 }
    const start = trackNonNeutral(undefined, axes, 1_000)
    expect(start).toEqual({ since: 1_000, expired: false })
    expect(trackNonNeutral(start.since, axes, 15_999)).toEqual({ since: 1_000, expired: false })
    expect(trackNonNeutral(start.since, axes, 16_000)).toEqual({ since: 1_000, expired: true })
    expect(trackNonNeutral(start.since, { roll: 0, pitch: 0, throttle: 0, yaw: 0 }, 16_000)).toEqual({ since: undefined, expired: false })
  })

  it('builds a sorted key snapshot and sets deadman only while held with non-neutral axes', () => {
    const request = renewRequest('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 3, new Set(['KeyW', 'ArrowUp'] as const), { roll: 0, pitch: 1, throttle: 1, yaw: 0 }, true)
    expect(request).toEqual({ action: 'renew', sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', version: 3, pressedCodes: ['ArrowUp', 'KeyW'], axes: { roll: 0, pitch: 1, throttle: 1, yaw: 0 }, deadman: true })
    expect(renewRequest('x', 4, new Set(), { roll: 0, pitch: 1, throttle: 0, yaw: 0 }, false).deadman).toBe(false)
    expect(renewRequest('x', 5, new Set(), { roll: 0, pitch: 0, throttle: 0, yaw: 0 }, true).deadman).toBe(false)
  })
})
