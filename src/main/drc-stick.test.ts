import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_STICK_LIMITS } from './drc-frames'
import { DrcKeyTracker } from './drc-keys'
import { DrcSession, STICK_INTERVAL_MS, type DrcFrame } from './drc-session'

const target = { profileId: 'control', gatewaySn: 'DOCK-1', epoch: 1 }
const FORWARD = { roll: 0, pitch: 1, throttle: 0, yaw: 0 }

const setup = () => {
  const frames: (DrcFrame & { at: number })[] = []
  const keys = new DrcKeyTracker()
  let focused = true
  const session = new DrcSession(() => undefined, Date.now, () => focused, codes => keys.matches(codes))
  const id = session.begin(target, {
    write: frame => { frames.push({ ...frame, at: Date.now() }); return true },
    exit: async () => true,
    close: () => undefined,
  })!
  session.acceptEnter(id, 1)
  session.reply(id, 1, 'heartbeat', frames.at(-1)!.seq)
  expect(session.arm(id)).toBe(true)
  let version = 0
  const renew = (axes = FORWARD, pressedCodes: string[] = [], deadman = true) => session.renew(id, ++version, { pressedCodes, axes, deadman })
  const sticks = () => frames.filter(frame => frame.kind === 'stick')
  // 每 150 ms 续租一次，模拟渲染端节拍；心跳回包保持链路在线。
  const hold = async (ms: number, axes = FORWARD) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 150) {
      renew(axes)
      const beat = frames.filter(frame => frame.kind === 'heartbeat').at(-1)
      if (beat) session.reply(id, 1, 'heartbeat', beat.seq)
      await vi.advanceTimersByTimeAsync(150)
    }
  }
  return { session, id, frames, keys, renew, sticks, hold, blur: () => { focused = false } }
}

describe('DRC stick loop', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('sends stick_control at 8 Hz, keeping every gap within the 5–10 Hz band', async () => {
    const { sticks, hold } = setup()
    await hold(1_050)
    const frames = sticks()
    expect(frames.length).toBeGreaterThanOrEqual(8)
    expect(frames.length).toBeLessThanOrEqual(10)
    const gaps = frames.slice(1).map((frame, index) => frame.at - frames[index].at)
    expect(gaps.every(gap => gap === STICK_INTERVAL_MS)).toBe(true)
    expect(gaps.every(gap => gap >= 100 && gap <= 200)).toBe(true)
  })

  it('applies the secondary limiter to renewed axes', async () => {
    const { sticks, renew } = setup()
    renew({ roll: 1, pitch: 0, throttle: -1, yaw: 0 })
    await vi.advanceTimersByTimeAsync(STICK_INTERVAL_MS)
    expect(sticks().at(-1)!.channels).toEqual({
      roll: 1024 + DEFAULT_STICK_LIMITS.roll, pitch: 1024, throttle: 1024 - DEFAULT_STICK_LIMITS.throttle, yaw: 1024,
    })
  })

  it('sends neutral when the deadman is not held', async () => {
    const { sticks, renew } = setup()
    renew(FORWARD, [], false)
    await vi.advanceTimersByTimeAsync(STICK_INTERVAL_MS)
    expect(sticks().at(-1)!.channels).toEqual({ roll: 1024, pitch: 1024, throttle: 1024, yaw: 1024 })
  })

  it('stops after a stall instead of catching up', async () => {
    const { session, sticks, frames, renew } = setup()
    renew()
    vi.setSystemTime(Date.now() + 400)
    const before = sticks().length
    await vi.advanceTimersByTimeAsync(STICK_INTERVAL_MS)
    expect(session.snapshot()).toMatchObject({ armed: false, reason: '杆量节拍卡顿，已停发' })
    expect(sticks().length).toBe(before)
    expect(frames.at(-1)!.kind).toBe('neutral')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sticks().length).toBe(before)
  })

  it('recentres and disarms after 15 s of continuous non-neutral input', async () => {
    const { session, hold, frames, sticks } = setup()
    await hold(14_850)
    expect(session.snapshot().armed).toBe(true)
    await hold(300)
    expect(session.snapshot()).toMatchObject({ armed: false, reason: '连续杆量已达 15 秒，已归中；请松开后重新解锁' })
    const count = sticks().length
    await vi.advanceTimersByTimeAsync(500)
    expect(sticks().length).toBe(count)
    expect(frames.some(frame => frame.kind === 'neutral')).toBe(true)
  })

  it('disarms when the renderer key snapshot disagrees with main', () => {
    const { session, keys, renew } = setup()
    keys.observe({ type: 'keyDown', code: 'KeyW' })
    expect(renew(FORWARD, ['KeyW'])).toBe(true)
    keys.observe({ type: 'keyDown', code: 'ArrowUp' })
    expect(renew(FORWARD, ['KeyW'])).toBe(false)
    expect(session.snapshot()).toMatchObject({ armed: false, reason: '按键状态与主进程不一致' })
  })

  it('stops stick frames immediately on blur and on lease timeout', async () => {
    const blurred = setup()
    blurred.renew()
    blurred.session.pause('窗口离开前台', true)
    const count = blurred.sticks().length
    await vi.advanceTimersByTimeAsync(1_000)
    expect(blurred.sticks().length).toBe(count)
    const expired = setup()
    await vi.advanceTimersByTimeAsync(500)
    expect(expired.session.snapshot()).toMatchObject({ armed: false, reason: '杆量租约超时' })
  })
})

describe('main key tracker', () => {
  it('treats auto-repeat as held, supports several keys and clears on blur', () => {
    const keys = new DrcKeyTracker()
    keys.observe({ type: 'keyDown', code: 'KeyW' })
    keys.observe({ type: 'keyDown', code: 'KeyW' })
    keys.observe({ type: 'keyDown', code: 'ArrowLeft' })
    keys.observe({ type: 'keyDown', code: 'KeyQ' })
    expect(keys.matches(['ArrowLeft', 'KeyW'])).toBe(true)
    expect(keys.matches(['KeyW'])).toBe(false)
    keys.observe({ type: 'keyUp', code: 'KeyW' })
    expect(keys.matches(['ArrowLeft'])).toBe(true)
    keys.clear()
    expect(keys.matches([])).toBe(true)
  })
})
