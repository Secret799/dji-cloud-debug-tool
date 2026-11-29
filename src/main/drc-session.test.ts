import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DrcSession, type DrcFrame, type DrcSnapshot } from './drc-session'
import { beginSimulation, simulationBroker } from './drc-simulation'

const target = { profileId: 'control', gatewaySn: 'DOCK-1', epoch: 7 }
const setup = () => {
  const frames: DrcFrame[] = []
  const states: DrcSnapshot[] = []
  const link = {
    write: vi.fn((frame: DrcFrame) => { frames.push(frame); return true }),
    exit: vi.fn(async () => true),
    close: vi.fn(),
  }
  const session = new DrcSession(state => states.push(state), Date.now, () => true)
  const id = session.begin(target, link)!
  const heartbeat = () => frames.filter(frame => frame.kind === 'heartbeat').at(-1)!.seq
  const reply = (kind: DrcFrame['kind'], seq: number, sessionId = id, epoch = target.epoch) =>
    session.reply(sessionId, epoch, kind, seq)
  const enter = () => { session.acceptEnter(id, target.epoch); reply('heartbeat', heartbeat()) }
  const arm = () => { enter(); expect(session.arm(id)).toBe(true) }
  const count = (kind: DrcFrame['kind']) => frames.filter(frame => frame.kind === kind).length
  return { frames, states, link, session, id, enter, arm, heartbeat, reply, count }
}

describe('DRC simulation session', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('revokes the lease at 500 ms but not at 499 ms', () => {
    const { arm, session, id, count } = setup()
    arm()
    expect(session.renew(id, 1)).toBe(true)
    vi.advanceTimersByTime(499)
    expect(session.snapshot().armed).toBe(true)
    vi.advanceTimersByTime(1)
    expect(session.snapshot().armed).toBe(false)
    expect(count('neutral')).toBe(1)
    expect(session.renew(id, 2)).toBe(false)
  })

  it('stops once across concurrent sources and bounds the disconnect wait at 300 ms', async () => {
    const { arm, session, link, frames, count } = setup()
    arm()
    link.exit.mockImplementation(() => new Promise(() => undefined))
    const first = session.stop('close')
    const second = session.stop('suspend')
    expect(first).toBe(second)
    expect(frames.at(-1)?.kind).toBe('neutral')
    await Promise.resolve()
    expect(link.write.mock.invocationCallOrder.at(-1)!).toBeLessThan(link.exit.mock.invocationCallOrder[0])
    await vi.advanceTimersByTimeAsync(299)
    expect(link.close).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await first
    expect(count('neutral')).toBe(1)
    expect(count('heartbeat')).toBe(1)
    expect(link.exit).toHaveBeenCalledTimes(1)
    expect(link.close).toHaveBeenCalledTimes(1)
    expect(session.snapshot().phase).toBe('fault')
  })

  it('keeps heartbeat and emergency access after blur and upgrades at 60 seconds', async () => {
    const { arm, session, id, link, heartbeat, reply, count } = setup()
    arm()
    session.pause('blur', true)
    expect(session.emergency(id, 'stop')).toBeDefined()
    expect(session.snapshot()).toMatchObject({ phase: 'entered', armed: false })
    for (let elapsed = 1; elapsed < 60; elapsed++) {
      vi.advanceTimersByTime(1_000)
      reply('heartbeat', heartbeat())
    }
    expect(count('heartbeat')).toBe(60)
    expect(link.exit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(link.exit).toHaveBeenCalledTimes(1)
    expect(count('neutral')).toBe(1)
  })

  it('allows 12 seconds to enter and rejects late enter success, old sessions and epochs', async () => {
    const { session, id, heartbeat, reply, link, count } = setup()
    vi.advanceTimersByTime(11_999)
    session.acceptEnter(id, target.epoch - 1)
    reply('heartbeat', heartbeat(), 'old-session')
    expect(session.snapshot().phase).toBe('entering')
    expect(count('heartbeat')).toBe(12)
    await vi.advanceTimersByTimeAsync(1)
    session.acceptEnter(id, target.epoch)
    reply('heartbeat', heartbeat())
    expect(session.snapshot().phase).not.toBe('entered')
    expect(link.close).toHaveBeenCalledTimes(1)
  })

  it('times out at 3 seconds without a new matching heartbeat', async () => {
    const { enter, session, heartbeat, reply, id, link } = setup()
    enter()
    const oldSeq = heartbeat()
    vi.advanceTimersByTime(2_999)
    reply('heartbeat', oldSeq)
    reply('heartbeat', heartbeat(), id, target.epoch + 1)
    expect(link.exit).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(link.exit).toHaveBeenCalledOnce()
    expect(session.snapshot().phase).toBe('idle')
  })

  it('locks the airport across profiles and blocks manual exit and WebDAV restore', async () => {
    const { session, link } = setup()
    const restore = vi.fn(async () => ({ ok: true }))
    expect(session.begin({ ...target, profileId: 'other' }, link)).toBeUndefined()
    expect(session.blocksPublish('thing/product/DOCK-1/services', '{"method":"drc_mode_exit"}')).toBe(true)
    expect(session.blocksPublish('thing/product/DOCK-2/services', '{"method":"drc_mode_exit"}')).toBe(false)
    expect(await session.restore(restore)).toMatchObject({ ok: false })
    expect(restore).not.toHaveBeenCalled()
    await session.stop('close')
    expect(await session.restore(restore)).toEqual({ ok: true })
  })

  it('preserves a local takeover without trying to exit or re-arm', async () => {
    const { arm, session, id, link, count } = setup()
    arm()
    const event = {
      direction: 'in' as const, retain: false, topic: 'thing/product/DOCK-1/events',
      payload: '{"method":"joystick_invalid_notify","data":{"reason":4}}',
    }
    session.observeEvent(target.profileId, target.epoch - 1, event)
    session.observeEvent(target.profileId, target.epoch, { ...event, retain: true })
    session.observeEvent(target.profileId, target.epoch, { ...event, topic: 'thing/product/DOCK-2/events' })
    expect(session.snapshot().armed).toBe(true)
    session.observeEvent(target.profileId, target.epoch, event)
    expect(session.snapshot()).toMatchObject({ armed: false, reason: '控制权已被现场遥控器接管' })
    expect(session.arm(id)).toBe(false)
    await session.stop('close')
    expect(count('neutral')).toBe(1)
    expect(link.exit).not.toHaveBeenCalled()
  })

  it('correlates each emergency by sequence without retransmitting or blocking stop during landing', () => {
    const { enter, session, id, reply, count } = setup()
    enter()
    const landing = session.emergency(id, 'landing')!
    const stop = session.emergency(id, 'stop')!
    expect(stop).not.toBe(landing)
    expect(reply('stop', landing)).toBe(false)
    expect(reply('stop', stop)).toBe(true)
    expect(reply('stop', stop)).toBe(false)
    vi.advanceTimersByTime(2_000)
    expect(session.emergency(id, 'landing')).toBeUndefined()
    expect(count('landing')).toBe(1)
    expect(count('stop')).toBe(1)
  })

  it('never retries a frame rejected by backpressure', () => {
    const { enter, session, id, link, count } = setup()
    enter()
    link.write.mockReturnValueOnce(false)
    expect(session.emergency(id, 'stop')).toBeUndefined()
    vi.advanceTimersByTime(1_000)
    expect(count('stop')).toBe(0)
    expect(link.write.mock.calls.filter(([frame]) => frame.kind === 'stop')).toHaveLength(1)
  })

  it('stops locally without writing on a replaced or disconnected control link', async () => {
    const { arm, session, link, count } = setup()
    arm()
    session.connectionChanged('other', 3, false)
    expect(session.snapshot().armed).toBe(true)
    session.connectionChanged('control', 8, true)
    await session.beforeDisconnect('control')
    expect(count('neutral')).toBe(0)
    expect(link.exit).not.toHaveBeenCalled()
    expect(link.close).toHaveBeenCalledOnce()
  })

  it('keeps session start blocked while a restore is in flight', async () => {
    const { session, link } = setup()
    await session.stop('close')
    let finish!: () => void
    const restoring = session.restore(() => new Promise<void>(resolve => { finish = resolve }))
    expect(session.begin(target, link)).toBeUndefined()
    finish()
    await restoring
    expect(session.begin(target, link)).toBeDefined()
  })

  it('isolates simulated broker IDs and never emits broker credentials', async () => {
    const broker = { protocol: 'mqtts' as const, host: 'broker.example', port: 8883, clientId: 'main', secretFixture: 'fixture' }
    const result = simulationBroker(broker, [broker.clientId])
    expect(result.address).toBe('broker.example:8883')
    expect(result).not.toHaveProperty('secretFixture')
    expect(new Set([broker.clientId, result.dockClientId, result.toolClientId]).size).toBe(3)
    expect(() => simulationBroker({ ...broker, protocol: 'wss' }, [])).toThrow('只支持 TCP 或 TLS 的 MQTT')
    const emit = vi.fn()
    const session = new DrcSession(emit, Date.now)
    expect(beginSimulation(session, target)).toBeDefined()
    await vi.advanceTimersByTimeAsync(0)
    expect(session.snapshot().phase).toBe('entered')
    for (const [state] of emit.mock.calls) {
      expect(Object.keys(state).sort()).toEqual(['armed', 'gatewaySn', 'phase', 'profileId', 'reason', 'sessionId'])
    }
  })
})
