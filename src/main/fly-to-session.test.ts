import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionProfile, FlyToPrepareRequest, FlyToSnapshot, PublishRequest } from '../shared/contracts'
import type { AircraftView } from './drc-aircraft-state'
import { parseStickSignoff } from './drc-arm-gate'
import { FlyToSession } from './fly-to-session'
import { parseFlyToLimits } from './fly-to-target'
import { StrictServiceCaller } from './services-call'

const DOCK = { latitude: 22.5, longitude: 113.9 }
const TARGET = { latitude: 22.50112345, longitude: 113.9, height: 100.04 }
const profile = (patch: Partial<ConnectionProfile> = {}): ConnectionProfile => ({
  id: 'p', name: '台架', updatedAt: 1, devices: [{ id: 'd', sn: 'DOCK-1', name: 'Dock', type: 'dock', enabled: true, dockModel: 'dock2' }],
  ...patch,
} as ConnectionProfile)

const setup = (options: { signoff?: string; limits?: string } = {}) => {
  const published: PublishRequest[] = []
  const snapshots: FlyToSnapshot[] = []
  const runtime = { status: 'connected', epoch: 2 }
  let drcActive = false
  let view: AircraftView = {}
  const stamp = <T>(value: T) => ({ value, epoch: runtime.epoch, at: Date.now() })
  const setView = (mode = 3, patch: Partial<AircraftView> = {}) => {
    view = {
      aircraftSn: 'AIR-1', model: stamp('0-91-1'), firmware: stamp('10.01.0001'), modeCode: stamp(mode),
      position: stamp({ ...DOCK, height: 80, elevation: 25 }), dockPosition: stamp(DOCK), commanderHeight: stamp(80), ...patch,
    }
  }
  setView()
  const publish = async (request: PublishRequest) => { published.push(request); return { ok: true } }
  const caller = new StrictServiceCaller({ publish, runtime: () => runtime })
  const session = new FlyToSession({
    caller, publish, runtime: () => runtime, aircraft: () => view, drcActive: () => drcActive,
    limits: parseFlyToLimits(options.limits ?? '5:300:40:150'), signoff: parseStickSignoff(options.signoff ?? '0-91-1:10.01.0001'),
    onChange: snapshot => snapshots.push(snapshot), now: Date.now, clock: () => 9,
  })
  const check = { profiles: [profile()], senderId: 1, foreground: true }
  const sent = (method: string) => published.filter(item => item.payload.includes(`"method":"${method}"`)).map(item => JSON.parse(item.payload))
  const reply = (method: string, result = 0) => {
    const request = sent(method).at(-1)
    return caller.observe('p', { direction: 'in', retain: false, topic: 'thing/product/DOCK-1/services_reply', payload: JSON.stringify({ ...request, data: { result } }) })
  }
  const event = (method: string, data: object, extra: object = {}) => session.observe('p', {
    direction: 'in', retain: false, topic: 'thing/product/DOCK-1/events',
    payload: JSON.stringify({ tid: 't', bid: 'b', method, need_reply: 1, data, ...extra }),
  })
  const prepare = (request: Partial<FlyToPrepareRequest> = {}) =>
    session.prepare({ kind: 'start', profileId: 'p', gatewaySn: 'DOCK-1', target: TARGET, maxSpeed: 5, ...request } as FlyToPrepareRequest, check)
  // 走完抢权与 fly_to_point 回执，得到一个已被设备接受的任务。
  const start = async () => {
    const prepared = prepare()
    if (!prepared.ok) throw new Error(prepared.error)
    const pending = session.submit(prepared.confirmId, check)
    await vi.advanceTimersByTimeAsync(0)
    reply('flight_authority_grab')
    await vi.advanceTimersByTimeAsync(0)
    reply('fly_to_point')
    expect(await pending).toEqual({ ok: true })
    return session.snapshot().task!.id
  }
  return {
    session, published, snapshots, runtime, check, sent, reply, event, prepare, start, setView,
    setDrc: (active: boolean) => { drcActive = active },
  }
}

describe('FlyTo two-step confirmation', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('returns a redacted summary with ellipsoid height, the 20 m rule and the reported commander height', () => {
    const { prepare } = setup()
    const result = prepare()
    if (!result.ok) throw new Error(result.error)
    expect(result.expiresInMs).toBe(30_000)
    expect(result.summary).toMatchObject({
      kind: 'start', gatewaySn: 'DOCK-1', profileName: '台架', aircraftSn: 'AIR-1', maxSpeed: 5,
      target: { latitude: 22.501123, longitude: 113.9, height: 100 }, commanderFlightHeight: '80.0 m（相对起飞点）',
      aircraftPosition: '22.500000, 113.900000 · 椭球高 80.0 m · 相对起飞点 25.0 m',
    })
    expect(result.summary.notices).toEqual(expect.arrayContaining([
      '将先获取飞行控制权，成功后才下发指点飞行', '高度为 WGS84 椭球高，不是海拔或相对起飞点高度', '飞行器相对起飞点低于 20 m 时会先上升到 20 m',
    ]))
  })

  it('accepts a confirm ID once and rejects it after 30 s, a sender or focus change, an epoch change or an edited dock', async () => {
    const { session, prepare, check, runtime, published, setView } = setup()
    const once = prepare()
    if (!once.ok) throw new Error(once.error)
    const first = session.submit(once.confirmId, check)
    expect(await session.submit(once.confirmId, check)).toEqual({ ok: false, error: '指点飞行确认已失效，请重新准备' })
    vi.advanceTimersByTime(10_000)
    await first
    const cases: [() => void, Parameters<typeof session.submit>[1], string][] = [
      [() => vi.advanceTimersByTime(30_000), check, '指点飞行确认已过期，请重新准备'],
      [() => undefined, { ...check, senderId: 2 }, '窗口不在前台'],
      [() => undefined, { ...check, foreground: false }, '窗口不在前台'],
      [() => { runtime.epoch = 3 }, check, '控制连接已变化，请重新准备'],
      [() => undefined, { ...check, profiles: [profile({ updatedAt: 2 })] }, '机场或连接配置已变化，请重新准备'],
      [() => undefined, { ...check, profiles: [profile({ devices: [] })] }, '未找到保存的机场'],
    ]
    for (const [change, submitCheck, error] of cases) {
      runtime.epoch = 2
      setView()
      const prepared = prepare()
      if (!prepared.ok) throw new Error(prepared.error)
      change()
      const before = published.length
      expect(await session.submit(prepared.confirmId, submitCheck)).toEqual({ ok: false, error })
      expect(published).toHaveLength(before)
    }
  })

  it('is unreachable without the FlyTo sign-off, the site limits or a DJI Dock 2/3', () => {
    expect(setup({ signoff: '' }).prepare()).toEqual({ ok: false, error: '指点飞行未签核' })
    expect(setup({ limits: '' }).prepare()).toMatchObject({ ok: false, error: expect.stringContaining('场地限值未配置') })
    const superdock = setup()
    const dock = { id: 'd', sn: 'DOCK-1', name: 'Dock', type: 'dock' as const, enabled: true, dockModel: 's24m4' as const }
    expect(superdock.session.prepare({ kind: 'start', profileId: 'p', gatewaySn: 'DOCK-1', target: TARGET, maxSpeed: 5 },
      { ...superdock.check, profiles: [profile({ devices: [dock] })] })).toEqual({ ok: false, error: '指点飞行仅支持已保存的 DJI Dock 2 / Dock 3' })
  })

  it('refuses to prepare until commander_flight_height is reported again after a reconnect', () => {
    const { prepare, setView, runtime } = setup()
    setView(3, { commanderHeight: undefined })
    expect(prepare()).toEqual({ ok: false, error: '需要设备在本次连接内上报 commander_flight_height' })
    setView()
    expect(prepare().ok).toBe(true)
    setView()
    runtime.epoch = 3
    setView(3, { commanderHeight: { value: 80, epoch: 2, at: Date.now() } })
    expect(prepare()).toEqual({ ok: false, error: '需要设备在本次连接内上报 commander_flight_height' })
  })

  it('refuses while a DRC session holds the dock or the aircraft is not airborne in manual flight', () => {
    const { prepare, setDrc, setView } = setup()
    setDrc(true)
    expect(prepare()).toEqual({ ok: false, error: '同机场存在 DRC 会话，退出并确认后才能指点飞行' })
    setDrc(false)
    setView(0)
    expect(prepare()).toMatchObject({ ok: false, error: expect.stringContaining('「待机」') })
  })
})

describe('FlyTo start', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('grabs authority first and sends fly_to_point with a main-generated id and normalised point only after result 0', async () => {
    const { start, sent, published } = setup()
    const id = await start()
    expect(published.map(item => JSON.parse(item.payload).method)).toEqual(['flight_authority_grab', 'fly_to_point'])
    expect(sent('fly_to_point')[0].data).toEqual({ fly_to_id: id, max_speed: 5, points: [{ latitude: 22.501123, longitude: 113.9, height: 100 }] })
    expect(id).toMatch(/^[\da-f-]{36}$/)
  })

  it.each([[514301, '设备拒绝飞行控制权请求（514301），未下发指点飞行'], [undefined, '获取飞行控制权超时（10 秒），未下发指点飞行']])(
    'does not send fly_to_point when the grab result is %s', async (result, error) => {
      const { session, prepare, check, reply, sent } = setup()
      const prepared = prepare()
      if (!prepared.ok) throw new Error(prepared.error)
      const pending = session.submit(prepared.confirmId, check)
      await vi.advanceTimersByTimeAsync(0)
      if (result === undefined) await vi.advanceTimersByTimeAsync(10_000)
      else reply('flight_authority_grab', result)
      expect(await pending).toEqual({ ok: false, error })
      expect(sent('fly_to_point')).toEqual([])
      expect(session.snapshot()).toEqual({})
    })

  it('marks a fly_to_point reply timeout as unknown and refuses a second task', async () => {
    const { session, prepare, check, reply } = setup()
    const prepared = prepare()
    if (!prepared.ok) throw new Error(prepared.error)
    const pending = session.submit(prepared.confirmId, check)
    await vi.advanceTimersByTimeAsync(0)
    reply('flight_authority_grab')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await pending).toEqual({ ok: false, error: '等待 fly_to_point 回执超时，状态未知' })
    expect(session.snapshot().task).toMatchObject({ status: 'unknown' })
    expect(prepare()).toEqual({ ok: false, error: '本工具已有指点飞行任务未结束，不能发第二个' })
  })

  it('records a device rejection as terminal so a new task may be prepared', async () => {
    const { session, prepare, check, reply } = setup()
    const prepared = prepare()
    if (!prepared.ok) throw new Error(prepared.error)
    const pending = session.submit(prepared.confirmId, check)
    await vi.advanceTimersByTimeAsync(0)
    reply('flight_authority_grab')
    await vi.advanceTimersByTimeAsync(0)
    reply('fly_to_point', 314001)
    expect(await pending).toEqual({ ok: false, error: '设备拒绝指点飞行（314001）' })
    expect(session.snapshot().task).toMatchObject({ status: 'rejected', result: 314001 })
    expect(prepare().ok).toBe(true)
  })
})

describe('FlyTo progress', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('acknowledges its own progress from main, ignores older progress and never reverts a terminal state', async () => {
    const { start, event, session, published } = setup()
    const id = await start()
    expect(event('fly_to_point_progress', { fly_to_id: id, status: 'wayline_progress', remaining_distance: 50 }, { timestamp: 20 })).toBe(true)
    expect(JSON.parse(published.at(-1)!.payload)).toEqual({ tid: 't', bid: 'b', timestamp: 9, method: 'fly_to_point_progress', data: { result: 0 } })
    expect(published.at(-1)!.topic).toBe('thing/product/DOCK-1/events_reply')
    event('fly_to_point_progress', { fly_to_id: id, status: 'wayline_progress', remaining_distance: 80 }, { timestamp: 10 })
    expect(session.snapshot().task).toMatchObject({ status: 'progress', remainingDistance: 50 })
    event('fly_to_point_progress', { fly_to_id: id, status: 'wayline_ok', remaining_distance: 0 }, { timestamp: 30 })
    for (const status of ['wayline_progress', 'wayline_failed', 'wayline_ok']) {
      expect(event('fly_to_point_progress', { fly_to_id: id, status }, { timestamp: 40 })).toBe(true)
    }
    expect(session.snapshot().task).toMatchObject({ status: 'ok', remainingDistance: 0 })
  })

  it('matches progress that arrives before the fly_to_point reply', async () => {
    const { session, prepare, check, reply, event } = setup()
    const prepared = prepare()
    if (!prepared.ok) throw new Error(prepared.error)
    const pending = session.submit(prepared.confirmId, check)
    await vi.advanceTimersByTimeAsync(0)
    reply('flight_authority_grab')
    await vi.advanceTimersByTimeAsync(0)
    expect(event('fly_to_point_progress', { fly_to_id: session.snapshot().task!.id, status: 'wayline_progress' })).toBe(true)
    reply('fly_to_point')
    await pending
    expect(session.snapshot().task?.status).toBe('progress')
  })

  it('keeps FlyTo and takeoff ids apart and treats active takeoffs and waylines as mutually exclusive', async () => {
    const { start, event, session, published } = setup()
    const id = await start()
    const count = published.length
    expect(event('takeoff_to_point_progress', { flight_id: id, status: 'wayline_ok' })).toBe(false)
    expect(event('fly_to_point_progress', { fly_to_id: 'someone-else', status: 'wayline_ok' })).toBe(false)
    expect(session.snapshot().task?.status).toBe('accepted')
    expect(published).toHaveLength(count)
    const other = setup()
    other.event('takeoff_to_point_progress', { flight_id: 'f1', status: 'wayline_progress' })
    expect(other.prepare()).toEqual({ ok: false, error: '一键起飞进行中，不能指点飞行' })
    other.event('takeoff_to_point_progress', { flight_id: 'f1', status: 'task_finish' })
    expect(other.prepare().ok).toBe(true)
    other.event('flighttask_progress', { output: { status: 'in_progress' } })
    expect(other.prepare()).toEqual({ ok: false, error: '航线任务进行中，不能指点飞行' })
  })

  it('marks the task unknown after 10 s without progress and on a control link change, without ending it', async () => {
    const { start, session, event, runtime } = setup()
    const id = await start()
    await vi.advanceTimersByTimeAsync(9_999)
    expect(session.snapshot().task?.status).toBe('accepted')
    await vi.advanceTimersByTimeAsync(1)
    expect(session.snapshot().task).toMatchObject({ status: 'unknown', reason: '超过 10 秒未收到进度事件，状态未知' })
    event('fly_to_point_progress', { fly_to_id: id, status: 'wayline_progress' })
    expect(session.snapshot().task?.status).toBe('progress')
    runtime.epoch = 3
    session.connectionChanged('p', 3, true)
    expect(session.snapshot().task).toMatchObject({ status: 'unknown', reason: '控制连接已变化，状态未知' })
  })

  it('releases an unknown task only after the aircraft freshly reports it left command flight', async () => {
    const { start, session, setView } = setup()
    const id = await start()
    await vi.advanceTimersByTimeAsync(10_000)
    setView(17)
    expect(session.release(id).ok).toBe(false)
    setView(3)
    expect(session.release('other').ok).toBe(false)
    expect(session.release(id)).toEqual({ ok: true })
    expect(session.snapshot()).toEqual({})
  })
})

describe('FlyTo update and stop', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('updates only its own task in progress, without a task id in the payload', async () => {
    const { start, prepare, session, check, event, setView, reply, sent } = setup()
    const id = await start()
    setView(17)
    const update = { kind: 'update' as const, taskId: id, target: { ...TARGET, height: 120 }, maxSpeed: 4 }
    expect(prepare(update)).toEqual({ ok: false, error: '任务进度不明确，不能更新目标点' })
    event('fly_to_point_progress', { fly_to_id: id, status: 'wayline_progress' })
    expect(prepare({ ...update, taskId: crypto.randomUUID() })).toEqual({ ok: false, error: '只能更新本工具发起的当前指点飞行任务' })
    const prepared = prepare(update)
    if (!prepared.ok) throw new Error(prepared.error)
    expect(prepared.summary.previousTarget).toMatchObject({ height: 100 })
    const pending = session.submit(prepared.confirmId, check)
    await vi.advanceTimersByTimeAsync(0)
    expect(sent('fly_to_point_update')[0].data).toEqual({ max_speed: 4, points: [{ latitude: 22.501123, longitude: 113.9, height: 120 }] })
    reply('fly_to_point_update')
    expect(await pending).toEqual({ ok: true })
    expect(session.snapshot().task).toMatchObject({ id, target: { height: 120 }, maxSpeed: 4 })
  })

  const stopOf = (taskId: string, patch = {}) => ({ profileId: 'p', gatewaySn: 'DOCK-1', taskId, ...patch })

  it('stops its own task with a single call, no confirmation, and waits for progress before reporting it ended', async () => {
    const { start, session, check, setView, reply, sent } = setup()
    const id = await start()
    expect(await session.stop(stopOf(id), check)).toMatchObject({ ok: false, error: expect.stringContaining('不在「指令飞行」状态') })
    expect(sent('fly_to_point_stop')).toEqual([])
    setView(17)
    const pending = session.stop(stopOf(id), check)
    await vi.advanceTimersByTimeAsync(0)
    expect(sent('fly_to_point_stop')).toHaveLength(1)
    expect(sent('fly_to_point_stop')[0].data).toEqual({})
    expect(session.snapshot().task).toMatchObject({ stopPending: true })
    reply('fly_to_point_stop')
    expect(await pending).toEqual({ ok: true })
    expect(session.snapshot().task).toMatchObject({ status: 'accepted', stopRequested: true, stopPending: false })
  })

  it('never stops another task, another dock or a task after the control link changed', async () => {
    const { start, session, check, setView, sent, runtime } = setup()
    const id = await start()
    setView(17)
    const own = '只能结束本工具发起的当前指点飞行任务'
    expect(await session.stop(stopOf(crypto.randomUUID()), check)).toEqual({ ok: false, error: own })
    expect(await session.stop(stopOf(id, { gatewaySn: 'DOCK-2' }), check)).toEqual({ ok: false, error: own })
    expect(await session.stop(stopOf(id, { profileId: 'q' }), check)).toEqual({ ok: false, error: own })
    expect(await session.stop(stopOf(id), { profiles: [] })).toEqual({ ok: false, error: '未找到保存的机场' })
    runtime.epoch = 3
    setView(17)
    expect(await session.stop(stopOf(id), check)).toEqual({ ok: false, error: '控制连接已变化，无法确认任务归属，请由现场处置' })
    expect(sent('fly_to_point_stop')).toEqual([])
  })

  it('keeps one stop in flight and never resends it after a timeout', async () => {
    const { start, session, check, setView, sent } = setup()
    const id = await start()
    setView(17)
    const first = session.stop(stopOf(id), check)
    await vi.advanceTimersByTimeAsync(0)
    expect(await session.stop(stopOf(id), check)).toEqual({ ok: false, error: '结束指令正在等待回执，不会重复下发' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await first).toEqual({ ok: false, error: '结束指点飞行回执超时，以进度事件为准；不会自动重发' })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(sent('fly_to_point_stop')).toHaveLength(1)
    expect(session.snapshot().task?.stopPending).toBe(false)
  })

  it('cannot stop when there is no task or the task already ended', async () => {
    const { session, check, start, event, setView, sent } = setup()
    const none = crypto.randomUUID()
    expect(await session.stop(stopOf(none), check)).toEqual({ ok: false, error: '只能结束本工具发起的当前指点飞行任务' })
    const id = await start()
    event('fly_to_point_progress', { fly_to_id: id, status: 'wayline_ok' })
    setView(17)
    expect(await session.stop(stopOf(id), check)).toEqual({ ok: false, error: '该指点飞行任务已结束' })
    expect(sent('fly_to_point_stop')).toEqual([])
  })

  it('blocks generic FlyTo publishes for the dock while its task is active', async () => {
    const { start, session } = setup()
    expect(session.blocksPublish('thing/product/DOCK-1/services', '{"method":"fly_to_point_stop"}')).toBe(false)
    await start()
    expect(session.busy('p', 'DOCK-1')).toBe(true)
    for (const method of ['fly_to_point', 'fly_to_point_update', 'fly_to_point_stop']) {
      expect(session.blocksPublish('thing/product/DOCK-1/services', JSON.stringify({ method }))).toBe(true)
    }
    expect(session.blocksPublish('thing/product/DOCK-2/services', '{"method":"fly_to_point"}')).toBe(false)
  })
})
