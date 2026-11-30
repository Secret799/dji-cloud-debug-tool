import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionProfile, DrcSnapshot, PublishRequest } from '../shared/contracts'
import { DRC_LINK_DISABLED, drcLinkAllowed, DrcLinkController } from './drc-link'
import type { AircraftView } from './drc-aircraft-state'
import { parseStickSignoff } from './drc-arm-gate'
import { DrcSession } from './drc-session'
import type { DrcTransportOptions } from './drc-transport'
import { redactMqttMessageRecord } from './mqtt-message-redaction'

const SECRET = 'drc-secret-fixture'
const profile = (id: string, patch: Partial<ConnectionProfile> = {}): ConnectionProfile => ({
  id, name: id, protocol: 'mqtts', host: 'broker.example', port: 8883, path: '', clientId: `${id}-client`, username: 'dock-user',
  password: '', mqttVersion: '3.1.1', clean: true, keepalive: 60, connectTimeout: 10, reconnectPeriod: 3, rejectUnauthorized: true,
  caPath: '', certPath: '', keyPath: '', devices: [], subscriptions: [], createdAt: 1, updatedAt: 1, ...patch,
})

const setup = (brokerPatch: Partial<ConnectionProfile> = {}) => {
  const states: DrcSnapshot[] = []
  const session = new DrcSession(state => states.push(state), Date.now, () => true)
  const published: PublishRequest[] = []
  const frames: string[] = []
  const runtime = { status: 'connected', epoch: 4 }
  let options: DrcTransportOptions | undefined
  let ready!: () => void
  const transport = {
    whenReady: vi.fn(() => new Promise<void>(resolve => { ready = resolve })),
    write: vi.fn((payload: string) => { frames.push(payload); return true }),
    close: vi.fn(),
  }
  const telemetry = vi.fn()
  const publish = vi.fn(async (request: PublishRequest) => { published.push(request); return { ok: true } })
  let aircraft: AircraftView = {}
  const link = new DrcLinkController({
    aircraft: () => aircraft, signoff: parseStickSignoff('0-91-1:10.01.0001'),
    session, publish, telemetry, clock: () => 1_700_000_000_000, monotonic: Date.now,
    runtime: id => id === 'control' ? runtime : undefined,
    transport: transportOptions => { options = transportOptions; return transport },
  })
  const control = profile('control', { protocol: 'mqtt' })
  const input = (patch: Partial<Parameters<DrcLinkController['enter']>[0]> = {}) => ({
    profile: control, gatewaySn: 'DOCK-1', dockModel: 'dock2' as const, broker: profile('broker', brokerPatch), password: SECRET,
    existingClientIds: ['control-client', 'broker-client'], osdFrequency: 10, hsiFrequency: 1, stillAllowed: () => true, ...patch,
  })
  const message = (topic: string, body: object, retain = false) =>
    ({ direction: 'in' as const, retain, topic: `thing/product/DOCK-1/${topic}`, payload: JSON.stringify(body) })
  const grabs = () => published.filter(item => item.payload.includes('flight_authority_grab'))
  const grant = (data: object = { result: 0 }, patch: object = {}, retain = false) => {
    const { tid, bid } = JSON.parse(grabs().at(-1)!.payload)
    link.handleControlMessage('control', message('services_reply', { tid, bid, method: 'flight_authority_grab', data, ...patch }, retain))
  }
  const enter = async (patch: Parameters<typeof input>[0] = {}) => {
    const pending = link.enter(input(patch))
    await vi.advanceTimersByTimeAsync(0)
    if (grabs().length) grant()
    await vi.advanceTimersByTimeAsync(0)
    ready?.()
    return pending
  }
  const enterRequest = () => JSON.parse(published.find(item => item.payload.includes('drc_mode_enter'))!.payload)
  const accept = () => {
    const { tid, bid } = enterRequest()
    link.handleControlMessage('control', message('services_reply', { tid, bid, method: 'drc_mode_enter', data: { result: 0 } }))
  }
  const uplink = (body: object) => options!.onMessage(Buffer.from(JSON.stringify(body)), body)
  const lastSeq = (method: string) => JSON.parse(frames.filter(frame => frame.includes(method)).at(-1)!).seq as number
  const enterAndBeat = async () => {
    expect(await enter()).toEqual({ ok: true })
    accept()
    uplink({ method: 'heart_beat', seq: lastSeq('heart_beat'), data: { timestamp: 1 } })
    expect(session.snapshot().phase).toBe('entered')
  }
  const setAircraft = (patch: Partial<AircraftView>) => { aircraft = { ...aircraft, ...patch } }
  return { setAircraft, states, session, published, frames, runtime, transport, telemetry, link, enter, input, grabs, grant, message, enterRequest, accept, uplink, lastSeq, enterAndBeat, options: () => options! }
}

describe('DRC real link controller', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('is reachable only in development builds with DJI_STUDIO_ENABLE_DRC=1', () => {
    expect(drcLinkAllowed(false, { DJI_STUDIO_ENABLE_DRC: '1' })).toBe(true)
    expect(drcLinkAllowed(true, { DJI_STUDIO_ENABLE_DRC: '1' })).toBe(false)
    expect(drcLinkAllowed(false, {})).toBe(false)
    expect(drcLinkAllowed(false, { DJI_STUDIO_ENABLE_DRC: 'true', DJI_STUDIO_ENABLE_DRC_SIMULATION: '1' })).toBe(false)
    expect(DRC_LINK_DISABLED).toBe('真实 DRC 默认关闭')
  })

  it('writes nothing and publishes no enter until the dedicated link has its SUBACK', async () => {
    const { link, transport, published, session, input, grant, grabs } = setup()
    const pending = link.enter(input({ dockModel: 'dock3' }))
    await vi.advanceTimersByTimeAsync(0)
    grant()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(transport.write).not.toHaveBeenCalled()
    expect(published).toEqual(grabs())
    expect(session.snapshot().phase).toBe('idle')
    void pending
  })

  it('assembles drc_mode_enter in main with host:port, TLS, distinct client ids and an absolute expire_time', async () => {
    const { enter, enterRequest, published, options, frames } = setup()
    expect(await enter()).toEqual({ ok: true })
    expect(published[1]).toMatchObject({ profileId: 'control', topic: 'thing/product/DOCK-1/services', qos: 0, retain: false })
    const request = enterRequest()
    expect(request).toMatchObject({ method: 'drc_mode_enter', timestamp: 1_700_000_000_000, data: { osd_frequency: 10, hsi_frequency: 1 } })
    const broker = request.data.mqtt_broker
    expect(broker).toMatchObject({ address: 'broker.example:8883', username: 'dock-user', password: SECRET, enable_tls: true, expire_time: 1_700_000_120 })
    const tool = options().clientOptions.clientId
    expect(broker.client_id).toMatch(/^drc-DOCK-1-[\da-f]{12}$/)
    expect(new Set([broker.client_id, tool, 'control-client', 'broker-client']).size).toBe(4)
    expect(JSON.parse(frames[0])).toMatchObject({ method: 'heart_beat' })
  })

  it('rejects ws and wss brokers before opening any connection', async () => {
    for (const protocol of ['ws', 'wss'] as const) {
      const { enter, transport, published } = setup({ protocol })
      expect(await enter()).toEqual({ ok: false, error: '只支持 TCP 或 TLS 的 MQTT' })
      expect(transport.whenReady).not.toHaveBeenCalled()
      expect(published).toEqual([])
    }
  })

  it('accepts only the strictly matching enter reply on the same epoch, within the probe window', async () => {
    const { enter, enterRequest, link, message, session, uplink, lastSeq, runtime } = setup()
    await enter()
    const { tid, bid } = enterRequest()
    const ok = { result: 0 }
    link.handleControlMessage('control', message('services_reply', { tid, bid: 'other', method: 'drc_mode_enter', data: ok }))
    link.handleControlMessage('control', message('services_reply', { tid, bid, method: 'drc_mode_exit', data: ok }))
    link.handleControlMessage('control', message('services_reply', { tid, bid, method: 'drc_mode_enter', data: ok }, true))
    link.handleControlMessage('other', message('services_reply', { tid, bid, method: 'drc_mode_enter', data: ok }))
    runtime.epoch = 5
    link.handleControlMessage('control', message('services_reply', { tid, bid, method: 'drc_mode_enter', data: ok }))
    runtime.epoch = 4
    uplink({ method: 'heart_beat', seq: lastSeq('heart_beat'), data: {} })
    expect(session.snapshot().phase).toBe('entering')
    link.handleControlMessage('control', message('services_reply', { tid, bid, method: 'drc_mode_enter', data: ok }))
    await vi.advanceTimersByTimeAsync(1_000)
    uplink({ method: 'heart_beat', seq: lastSeq('heart_beat'), data: {} })
    expect(session.snapshot().phase).toBe('entered')
  })

  it('drops an enter success that arrives after the 12 s probe window', async () => {
    const { enter, enterRequest, link, message, session } = setup()
    await enter()
    const { tid, bid } = enterRequest()
    await vi.advanceTimersByTimeAsync(12_000)
    link.handleControlMessage('control', message('services_reply', { tid, bid, method: 'drc_mode_enter', data: { result: 0 } }))
    expect(session.snapshot().phase).not.toBe('entered')
  })

  it('exits through services and releases only on a strictly matching, timely exit reply', async () => {
    const { enterAndBeat, session, published, link, message, transport } = setup()
    await enterAndBeat()
    const stopping = session.stop('主动退出')
    await vi.advanceTimersByTimeAsync(0)
    const exit = JSON.parse(published.at(-1)!.payload)
    expect(exit).toMatchObject({ method: 'drc_mode_exit', data: {} })
    link.handleControlMessage('control', message('services_reply', { tid: exit.tid, bid: 'x', method: 'drc_mode_exit', data: { result: 0 } }))
    await vi.advanceTimersByTimeAsync(300)
    await stopping
    expect(session.snapshot().phase).toBe('fault')
    expect(transport.close).toHaveBeenCalled()
    link.handleControlMessage('control', message('services_reply', { tid: exit.tid, bid: exit.bid, method: 'drc_mode_exit', data: { result: 0 } }))
    expect(session.snapshot().phase).toBe('idle')
  })

  it('discards an exit reply that arrives after its reply window', async () => {
    const { enterAndBeat, session, published, link, message } = setup()
    await enterAndBeat()
    void session.stop('主动退出')
    await vi.advanceTimersByTimeAsync(10_000)
    const exit = JSON.parse(published.at(-1)!.payload)
    link.handleControlMessage('control', message('services_reply', { tid: exit.tid, bid: exit.bid, method: 'drc_mode_exit', data: { result: 0 } }))
    expect(session.snapshot().phase).toBe('fault')
  })

  it('runs a second-level stop when the dedicated link drops and never reconnects', async () => {
    const { enterAndBeat, session, options, transport, published } = setup()
    await enterAndBeat()
    options().onLost()
    expect(session.snapshot().phase).toBe('exiting')
    await vi.advanceTimersByTimeAsync(300)
    expect(transport.close).toHaveBeenCalledTimes(1)
    expect(transport.whenReady).toHaveBeenCalledTimes(1)
    expect(published.filter(item => item.payload.includes('drc_mode_exit'))).toHaveLength(1)
  })

  it('refuses to arm a real session without a passing gate and keeps emergency stop correlated by seq', async () => {
    const { enterAndBeat, session, frames, uplink } = setup()
    await enterAndBeat()
    const id = session.snapshot().sessionId!
    expect(session.arm(id)).toBe(false)
    const seq = session.emergency(id, 'stop')!
    expect(JSON.parse(frames.at(-1)!)).toEqual({ seq, method: 'drone_emergency_stop', data: {} })
    expect(frames.some(frame => frame.includes('stick_control'))).toBe(false)
    uplink({ method: 'drone_emergency_stop', data: { result: 0 } })
    expect(session.emergency(id, 'stop')).toBeUndefined()
    uplink({ method: 'drone_emergency_stop', seq, data: { result: 0 } })
    expect(session.emergency(id, 'stop')).toBeDefined()
  })

  it('forwards DRC telemetry from the dedicated link to the projector', async () => {
    const { enterAndBeat, uplink, telemetry } = setup()
    await enterAndBeat()
    uplink({ method: 'osd_info_push', data: { height: 1 } })
    expect(telemetry).toHaveBeenCalledWith({ profileId: 'control', gatewaySn: 'DOCK-1', epoch: 4, dockModel: 'dock2' }, expect.any(Buffer), expect.anything())
  })

  it('acknowledges owned DRC events from main and never claims external sessions', async () => {
    const { enterAndBeat, enterRequest, link, message, published, runtime } = setup()
    await enterAndBeat()
    const { bid } = enterRequest()
    const event = (body: object) => link.handleControlMessage('control', message('events', body))
    expect(event({ tid: 't1', bid, method: 'drc_status_notify', need_reply: 1, timestamp: 5, data: { drc_state: 2, result: 0 } })).toBe(true)
    expect(JSON.parse(published.at(-1)!.payload)).toEqual({ tid: 't1', bid, timestamp: 1_700_000_000_000, method: 'drc_status_notify', data: { result: 0 } })
    expect(published.at(-1)).toMatchObject({ topic: 'thing/product/DOCK-1/events_reply', qos: 0, retain: false })
    expect(event({ tid: 't2', bid, method: 'joystick_invalid_notify', need_reply: 1, data: { reason: 0 } })).toBe(true)
    const count = published.length
    expect(event({ tid: 't3', bid: 'external', method: 'drc_status_notify', need_reply: 1, data: {} })).toBe(false)
    expect(event({ tid: 't4', bid, method: 'drc_status_notify', need_reply: 0, data: {} })).toBe(false)
    expect(event({ tid: 't5', bid, method: 'fly_to_point_progress', need_reply: 1, data: {} })).toBe(false)
    expect(link.handleControlMessage('control', { ...message('events', { tid: 't6', bid, method: 'drc_status_notify', need_reply: 1 }), topic: 'thing/product/DOCK-2/events' })).toBe(false)
    runtime.epoch = 9
    expect(event({ tid: 't7', bid, method: 'drc_status_notify', need_reply: 1, data: {} })).toBe(false)
    expect(published).toHaveLength(count)
  })

  it('keeps the broker password out of states, results, the redacted history record and errors', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { enterAndBeat, states, session, published } = setup()
    await enterAndBeat()
    const stopping = session.stop('主动退出')
    await vi.advanceTimersByTimeAsync(300)
    await stopping
    const record = redactMqttMessageRecord({
      id: '1', direction: 'out', ...published[1], timestamp: 1, size: 1,
    })
    const fresh = setup()
    const failed = await fresh.link.enter(fresh.input({ broker: profile('broker', { caPath: `/missing/${SECRET}` }) }))
    expect(failed).toMatchObject({ ok: false })
    expect(fresh.published).toEqual([])
    const output = JSON.stringify([states, record, failed, log.mock.calls, error.mock.calls])
    expect(published[1].payload).toContain(SECRET)
    expect(output).not.toContain(SECRET)
    log.mockRestore()
    error.mockRestore()
  })

  it('sends drc_mode_enter only after a strictly matched successful flight_authority_grab', async () => {
    const { link, input, grabs, grant, published, transport, runtime } = setup()
    const pending = link.enter(input({ osdFrequency: 5, hsiFrequency: 20 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(published).toHaveLength(1)
    expect(JSON.parse(grabs()[0].payload)).toMatchObject({ method: 'flight_authority_grab', data: {}, timestamp: 1_700_000_000_000 })
    expect(grabs()[0]).toMatchObject({ topic: 'thing/product/DOCK-1/services', qos: 0, retain: false })
    grant({ result: 0 }, { bid: 'other' })
    grant({ result: 0 }, { method: 'drc_mode_enter' })
    grant({ result: 0 }, {}, true)
    runtime.epoch = 5
    grant()
    runtime.epoch = 4
    await vi.advanceTimersByTimeAsync(0)
    expect(transport.whenReady).not.toHaveBeenCalled()
    grant()
    await vi.advanceTimersByTimeAsync(0)
    expect(transport.whenReady).toHaveBeenCalledTimes(1)
    expect(published.some(item => item.payload.includes('drc_mode_enter'))).toBe(false)
    void pending
  })

  it('refuses to grab when the control epoch differs from the confirmed one', async () => {
    const { link, input, published } = setup()
    expect(await link.enter(input({ expectedEpoch: 3 }))).toEqual({ ok: false, error: '控制连接已变化，请重新准备' })
    expect(published).toEqual([])
  })

  it('uses the prepared osd/hsi frequencies in drc_mode_enter', async () => {
    const { enter, enterRequest } = setup()
    expect(await enter({ osdFrequency: 5, hsiFrequency: 20 })).toEqual({ ok: true })
    expect(enterRequest().data).toMatchObject({ osd_frequency: 5, hsi_frequency: 20 })
  })

  it('does not enter or open the dedicated link when the grab is rejected, and never retries', async () => {
    const { link, input, grabs, grant, published, transport, session } = setup()
    const pending = link.enter(input())
    await vi.advanceTimersByTimeAsync(0)
    grant({ result: 514301 })
    expect(await pending).toEqual({ ok: false, error: '设备拒绝飞行控制权请求，未进入 DRC' })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(grabs()).toHaveLength(1)
    expect(published).toHaveLength(1)
    expect(transport.whenReady).not.toHaveBeenCalled()
    expect(session.snapshot().phase).toBe('idle')
  })

  it('gives up after a 10 s grab timeout and ignores a late grab reply', async () => {
    const { link, input, grabs, grant, published, transport } = setup()
    const pending = link.enter(input())
    await vi.advanceTimersByTimeAsync(9_999)
    await vi.advanceTimersByTimeAsync(1)
    expect(await pending).toEqual({ ok: false, error: '获取飞行控制权超时（10 秒），未进入 DRC' })
    grant()
    await vi.advanceTimersByTimeAsync(0)
    expect(grabs()).toHaveLength(1)
    expect(published).toHaveLength(1)
    expect(transport.whenReady).not.toHaveBeenCalled()
  })

  it('does not grab again after a remote-controller takeover in the current session', async () => {
    const { enterAndBeat, session, link, input, grabs, message } = setup()
    await enterAndBeat()
    session.observeEvent('control', 4, message('events', { method: 'joystick_invalid_notify', need_reply: 1, data: { reason: 4 } }))
    expect(session.snapshot().reason).toBe('控制权已被现场遥控器接管')
    expect(await link.enter(input())).toEqual({ ok: false, error: '已有 DRC 会话、正在进入或正在恢复 WebDAV' })
    expect(grabs()).toHaveLength(1)
  })

  const CLOUD = '6a7bfe89-c386-4043-b600-b518e10096cc'
  const ready = (epoch = 4, patch: Partial<AircraftView> = {}): Partial<AircraftView> => {
    const s = <T>(value: T) => ({ value, epoch, at: Date.now() })
    return {
      aircraftSn: 'AIR-1', model: s('0-91-1'), firmware: s('10.01.0001'), modeCode: s(17), capacity: s(80),
      lowThreshold: s(20), seriousThreshold: s(10), controlSource: s(CLOUD), hmsBlocking: s(false), ...patch,
    }
  }

  it('arms a real session only when the gate passes and echoes the denial reason otherwise', async () => {
    const { enterAndBeat, session, setAircraft } = setup()
    await enterAndBeat()
    const id = session.snapshot().sessionId!
    expect(session.armBlocker(id)).toBe('未识别机场下的飞行器')
    setAircraft(ready(4, { modeCode: { value: 3, epoch: 4, at: Date.now() } }))
    expect(session.armBlocker(id)).toContain('手动飞行')
    setAircraft({ modeCode: { value: 17, epoch: 4, at: Date.now() } })
    expect(session.armBlocker(id)).toBeUndefined()
    expect(session.arm(id)).toBe(true)
  })

  it('records the first post-grab cloud control source and stops with a pinned alert when it changes', async () => {
    const { enterAndBeat, session, setAircraft, link } = setup()
    await enterAndBeat()
    const id = session.snapshot().sessionId!
    vi.advanceTimersByTime(1)
    setAircraft(ready())
    link.observeControlSource('control', 'AIR-1', 4)
    expect(session.arm(id)).toBe(true)
    setAircraft({ controlSource: { value: 'A', epoch: 4, at: Date.now() } })
    link.observeControlSource('control', 'AIR-1', 4)
    expect(session.snapshot()).toMatchObject({ phase: 'entered', armed: false, alert: expect.stringContaining('控制源已变化') })
    expect(session.snapshot().alert).toContain('只能确认控制权在某个云端，且抢权后未变化')
    setAircraft({ controlSource: { value: CLOUD, epoch: 4, at: Date.now() } })
    expect(session.armBlocker(id)).toBe('控制源不是云端或已变化')
  })

  it('treats a non-cloud first control source after the grab as a fault', async () => {
    const { enterAndBeat, session, setAircraft, link } = setup()
    await enterAndBeat()
    vi.advanceTimersByTime(1)
    setAircraft(ready(4, { controlSource: { value: 'B', epoch: 4, at: Date.now() } }))
    link.observeControlSource('control', 'AIR-1', 4)
    expect(session.snapshot().alert).toContain('控制源不是云端')
  })

  it('releases isolation only after a fresh drc_state=0 on the current epoch', async () => {
    const { enterAndBeat, session, setAircraft, link, runtime } = setup()
    await enterAndBeat()
    const id = session.snapshot().sessionId!
    expect(link.release(id).ok).toBe(false)
    const stopping = session.stop('主动退出')
    await vi.advanceTimersByTimeAsync(300)
    await stopping
    expect(session.snapshot().phase).toBe('fault')
    const reject = '需等待机场新鲜上报 drc_state=0（未连接）后才能解除隔离'
    expect(link.release(id)).toEqual({ ok: false, error: reject })
    setAircraft({ drcState: { value: 2, epoch: 4, at: Date.now() } })
    expect(link.release(id)).toEqual({ ok: false, error: reject })
    setAircraft({ drcState: { value: 0, epoch: 3, at: Date.now() } })
    expect(link.release(id)).toEqual({ ok: false, error: reject })
    setAircraft({ drcState: { value: 0, epoch: 4, at: Date.now() - 2_001 } })
    expect(link.release(id)).toEqual({ ok: false, error: reject })
    runtime.epoch = 5
    setAircraft({ drcState: { value: 0, epoch: 5, at: Date.now() } })
    expect(link.release(id)).toEqual({ ok: true })
    expect(session.snapshot()).toMatchObject({ phase: 'idle', reason: '机场已上报 DRC 未连接，已解除隔离' })
    expect(link.owns(id)).toBe(false)
  })

  it('claims drc/up telemetry for the dock only while its dedicated link is active', async () => {
    const { enterAndBeat, session, link } = setup()
    expect(link.coversTelemetry('DOCK-1')).toBe(false)
    await enterAndBeat()
    expect(link.coversTelemetry('DOCK-1')).toBe(true)
    expect(link.coversTelemetry('DOCK-2')).toBe(false)
    const stopping = session.stop('主动退出')
    await vi.advanceTimersByTimeAsync(300)
    await stopping
    expect(link.coversTelemetry('DOCK-1')).toBe(false)
  })
})
