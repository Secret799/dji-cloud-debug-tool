import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionProfile, MqttRuntimeEvent } from '../shared/contracts'
import { MAX_MQTT_PAYLOAD_BYTES } from '../shared/limits'

const mqttMocks = vi.hoisted(() => ({
  connect: vi.fn(),
  readFile: vi.fn(),
}))

vi.mock('mqtt', () => ({
  default: { connect: mqttMocks.connect },
  ReasonCodes: {
    128: 'Unspecified error',
    135: 'Not authorized',
  },
}))

vi.mock('node:fs/promises', () => ({
  readFile: mqttMocks.readFile,
}))

import { MqttConnectionManager } from './mqtt-manager'

class FakeMqttClient extends EventEmitter {
  connected = true
  options = { reconnectPeriod: 3_000 }
  outgoing = {}
  removeOutgoingMessage = vi.fn()
  stream = { destroy: vi.fn() }
  end = vi.fn((_force: boolean, _options: object, callback: (error?: Error) => void) => callback())
  publish = vi.fn()
  subscribe = vi.fn()
  unsubscribe = vi.fn()
  reconnect = vi.fn()
}

const createProfile = (): ConnectionProfile => ({
  id: 'profile-1',
  name: 'Test',
  protocol: 'mqtt',
  host: 'localhost',
  port: 1883,
  path: '/mqtt',
  clientId: 'client-1',
  username: '',
  password: '',
  mqttVersion: '5.0',
  clean: true,
  keepalive: 60,
  connectTimeout: 10,
  reconnectPeriod: 3,
  rejectUnauthorized: true,
  caPath: '',
  certPath: '',
  keyPath: '',
  devices: [],
  subscriptions: [],
  createdAt: 1,
  updatedAt: 1,
})

describe('MqttConnectionManager', () => {
  afterEach(() => vi.useRealTimers())
  beforeEach(() => {
    mqttMocks.connect.mockReset()
    mqttMocks.readFile.mockReset()
    mqttMocks.readFile.mockResolvedValue(Buffer.from('certificate'))
  })

  it('waits for the safety hook before closing or replacing the client', async () => {
    const client = new FakeMqttClient()
    const replacement = new FakeMqttClient()
    mqttMocks.connect.mockReturnValueOnce(client).mockReturnValueOnce(replacement)
    const beforeDisconnect = vi.fn(async (_profileId: string) => {})
    const manager = new MqttConnectionManager(() => undefined, beforeDisconnect)
    await manager.connect(createProfile(), '')
    let flush!: () => void
    beforeDisconnect.mockImplementationOnce(() => new Promise<void>(resolve => { flush = resolve }))
    const reconnecting = manager.connect(createProfile(), '')
    await vi.waitFor(() => expect(flush).toBeDefined())
    expect(beforeDisconnect).toHaveBeenLastCalledWith('profile-1')
    expect(client.end).not.toHaveBeenCalled()
    expect(mqttMocks.connect).toHaveBeenCalledTimes(1)
    flush()
    await reconnecting
    expect(client.end).toHaveBeenCalledOnce()
    expect(mqttMocks.connect).toHaveBeenCalledTimes(2)
  })

  it('serializes concurrent connect calls for the same profile', async () => {
    let releaseRead!: (value: Buffer) => void
    const firstRead = new Promise<Buffer>((resolve) => {
      releaseRead = resolve
    })
    mqttMocks.readFile.mockReturnValueOnce(firstRead)
    mqttMocks.connect.mockImplementation(() => new FakeMqttClient())
    const manager = new MqttConnectionManager(() => undefined)
    const profile = { ...createProfile(), caPath: '/tmp/ca.pem' }

    const first = manager.connect(profile, '')
    await vi.waitFor(() => expect(mqttMocks.readFile).toHaveBeenCalledTimes(1))
    const second = manager.connect(profile, '')
    await Promise.resolve()

    expect(mqttMocks.readFile).toHaveBeenCalledTimes(1)
    expect(mqttMocks.connect).not.toHaveBeenCalled()

    releaseRead(Buffer.from('certificate'))
    await Promise.all([first, second])
    expect(mqttMocks.connect).toHaveBeenCalledTimes(2)
  })

  it('normalizes a pasted broker URL before applying the selected protocol and port', async () => {
    mqttMocks.connect.mockReturnValue(new FakeMqttClient())
    const manager = new MqttConnectionManager(() => undefined)

    await manager.connect({
      ...createProfile(),
      protocol: 'wss',
      host: 'mqtt://broker.example.com:1883/ignored-path',
      port: 8084,
      path: 'mqtt',
    }, '')

    expect(mqttMocks.connect).toHaveBeenCalledWith(
      'wss://broker.example.com:8084/mqtt',
      expect.any(Object),
    )
  })

  it('exposes the latest connection status for a renderer reload', async () => {
    const client = new FakeMqttClient()
    mqttMocks.connect.mockReturnValue(client)
    const manager = new MqttConnectionManager(() => undefined)

    await manager.connect(createProfile(), '')
    expect(manager.getRuntime()).toEqual([
      expect.objectContaining({ profileId: 'profile-1', status: 'connecting' }),
    ])

    client.emit('connect')
    expect(manager.getRuntime()).toEqual([
      expect.objectContaining({ profileId: 'profile-1', status: 'connected' }),
    ])
  })

  it('advances the connection epoch only on successful broker connections and ignores replaced clients', async () => {
    const client = new FakeMqttClient()
    const replacement = new FakeMqttClient()
    mqttMocks.connect.mockReturnValueOnce(client).mockReturnValueOnce(replacement)
    const events: MqttRuntimeEvent[] = []
    const manager = new MqttConnectionManager((event) => events.push(event))
    const profile = createProfile()
    await manager.connect(profile, '')
    expect(manager.getRuntime()[0].epoch).toBe(0)
    client.emit('connect')
    expect(events.at(-1)).toMatchObject({ type: 'status', status: 'connected', epoch: 1 })
    client.emit('offline')
    client.emit('close')
    client.emit('reconnect')
    client.emit('reconnect')
    expect(manager.getRuntime()[0]).toMatchObject({ status: 'reconnecting', epoch: 1 })
    client.emit('connect')
    expect(events.at(-1)).toMatchObject({ status: 'connected', epoch: 2 })

    await manager.connect(profile, '')
    client.emit('connect')
    client.emit('reconnect')
    expect(manager.getRuntime()[0]).toMatchObject({ status: 'connecting', epoch: 2 })
    replacement.emit('connect')
    expect(manager.getRuntime()[0]).toMatchObject({ status: 'connected', epoch: 3 })
  })

  it('drops high-frequency DRC uplink before emitting records and keeps low-frequency replies', async () => {
    const client = new FakeMqttClient()
    mqttMocks.connect.mockReturnValue(client)
    const events: MqttRuntimeEvent[] = []
    const manager = new MqttConnectionManager((event) => events.push(event))
    await manager.connect(createProfile(), '')
    const topic = 'thing/product/DOCK-1/drc/up'
    const receive = (topic: string, payload: string) => client.emit('message', topic, Buffer.from(payload), {
      qos: 0, retain: false, dup: false,
    })
    for (const method of ['osd_info_push', 'hsi_info_push', 'delay_info_push', 'heart_beat', 'drc_drone_state_push']) {
      receive(topic, JSON.stringify({ method }))
    }
    expect(events.filter((event) => event.type === 'message')).toEqual([])

    for (const method of ['drone_emergency_stop', 'drc_emergency_landing', 'drc_force_landing']) {
      receive(topic, JSON.stringify({ method, data: { result: 0 } }))
    }
    receive('thing/product/DOCK-1/events', '{"method":"heart_beat"}')
    receive(topic, 'not JSON')
    expect(events.flatMap((event) => event.type === 'message' ? [event.message.payload] : [])).toEqual([
      '{"method":"drone_emergency_stop","data":{"result":0}}',
      '{"method":"drc_emergency_landing","data":{"result":0}}',
      '{"method":"drc_force_landing","data":{"result":0}}',
      '{"method":"heart_beat"}',
      'not JSON',
    ])
  })

  it('routes only live uplink from configured DJI docks to read-only telemetry', async () => {
    const client = new FakeMqttClient()
    mqttMocks.connect.mockReturnValue(client)
    const sink = vi.fn()
    const events = vi.fn()
    const manager = new MqttConnectionManager(events, undefined, sink)
    const dock = { id: 'dock', name: 'Dock', sn: 'DOCK-1', type: 'dock', dockModel: 'dock2' } as const
    await manager.connect({ ...createProfile(), devices: [dock, { ...dock, sn: 'SUPER', provider: 'superdock' },
      { ...dock, sn: 'DISABLED', enabled: false }] }, '')
    const payload = Buffer.from('{"method":"osd_info_push","data":{"height":1}}')
    const receive = (sn: string, retain = false, data = payload) =>
      client.emit('message', `thing/product/${sn}/drc/up`, data, { qos: 0, retain, dup: false })
    receive(dock.sn)
    client.emit('connect')
    receive(dock.sn, true)
    receive('SUPER')
    receive('DISABLED')
    receive('UNKNOWN')
    receive(dock.sn, false, Buffer.alloc(65_537, 'x'))
    receive(dock.sn)
    client.emit('offline')
    receive(dock.sn)
    expect(sink).toHaveBeenCalledExactlyOnceWith({
      profileId: 'profile-1', gatewaySn: dock.sn, epoch: 1, dockModel: 'dock2',
    }, payload, { method: 'osd_info_push', data: { height: 1 } })
    expect(events.mock.calls.some(([event]) => event.type === 'message')).toBe(false)
    expect(client.subscribe).not.toHaveBeenCalled()
    expect(client.publish).not.toHaveBeenCalled()
  })

  it('returns a failure for MQTT 5 SUBACK and UNSUBACK rejection codes', async () => {
    const client = new FakeMqttClient()
    client.subscribe.mockImplementation((_topic, _options, callback) => {
      callback(null, [{ topic: 'restricted/topic', qos: 128 }], { cmd: 'suback', granted: [135] })
    })
    client.unsubscribe.mockImplementation((_topic, callback) => {
      callback(null, { cmd: 'unsuback', granted: [135] })
    })
    mqttMocks.connect.mockReturnValue(client)
    const events: MqttRuntimeEvent[] = []
    const manager = new MqttConnectionManager((event) => events.push(event))
    await manager.connect(createProfile(), '')

    const subscribe = await manager.subscribe('profile-1', 'restricted/topic', 1)
    const unsubscribe = await manager.unsubscribe('profile-1', 'restricted/topic')

    expect(subscribe).toEqual({ ok: false, error: expect.stringContaining('Not authorized') })
    expect(unsubscribe).toEqual({ ok: false, error: expect.stringContaining('Not authorized') })
    expect(events.filter((event) => event.type === 'subscription')).toEqual([
      expect.objectContaining({ subscribed: false, error: expect.stringContaining('Not authorized') }),
      expect.objectContaining({ subscribed: true, error: expect.stringContaining('Not authorized') }),
    ])
  })

  it('accepts an MQTT 3 UNSUBACK without reason codes', async () => {
    const client = new FakeMqttClient()
    client.unsubscribe.mockImplementation((_topic, callback) => {
      callback(null, { cmd: 'unsuback' })
    })
    mqttMocks.connect.mockReturnValue(client)
    const events: MqttRuntimeEvent[] = []
    const manager = new MqttConnectionManager((event) => events.push(event))
    await manager.connect({ ...createProfile(), mqttVersion: '3.1.1' }, '')

    await expect(manager.unsubscribe('profile-1', 'custom/topic')).resolves.toEqual({ ok: true })
    expect(events).toContainEqual(expect.objectContaining({
      type: 'subscription',
      topic: 'custom/topic',
      subscribed: false,
      error: undefined,
    }))
  })

  it('publishes the original payload but redacts the outbound message record', async () => {
    const client = new FakeMqttClient()
    client.publish.mockImplementation((_topic, _payload, _options, callback) => callback())
    mqttMocks.connect.mockReturnValue(client)
    const events: MqttRuntimeEvent[] = []
    const manager = new MqttConnectionManager((event) => events.push(event))
    await manager.connect(createProfile(), '')
    const payload = JSON.stringify({
      method: 'fileupload_start',
      data: {
        access_key_id: 'wire-access-id',
        access_key_secret: 'wire-access-secret',
        securityToken: 'wire-security-token',
        objectKey: 'logs/device.zip',
      },
    })

    await expect(manager.publish({
      profileId: 'profile-1',
      topic: 'thing/product/DOCK-1/services',
      payload,
      qos: 1,
      retain: false,
    })).resolves.toEqual({ ok: true })

    expect(client.publish).toHaveBeenCalledWith(
      'thing/product/DOCK-1/services',
      payload,
      { qos: 1, retain: false },
      expect.any(Function),
    )
    const event = events.find((candidate) => candidate.type === 'message' && candidate.message.direction === 'out')
    if (!event || event.type !== 'message') throw new Error('Outbound message event was not emitted')
    expect(event.message.payload).not.toContain('wire-access-id')
    expect(event.message.payload).not.toContain('wire-access-secret')
    expect(event.message.payload).not.toContain('wire-security-token')
    expect(JSON.parse(event.message.payload)).toMatchObject({
      data: {
        access_key_id: '[REDACTED]',
        access_key_secret: '[REDACTED]',
        securityToken: '[REDACTED]',
        objectKey: 'logs/device.zip',
      },
    })
  })

  it('fails unacknowledged publications on disconnect and clears retry storage before reconnecting', async () => {
    vi.useFakeTimers()
    const client = new FakeMqttClient()
    let acknowledge!: () => void
    client.publish.mockImplementation((_topic, _payload, _options, callback) => { acknowledge = callback })
    mqttMocks.connect.mockReturnValue(client)
    const events: MqttRuntimeEvent[] = []
    const manager = new MqttConnectionManager((event) => events.push(event))
    await manager.connect(createProfile(), '')
    const publication = manager.publish({ profileId: 'profile-1', topic: 'thing/product/D/services', payload: '{}', qos: 1, retain: false })
    const settled = vi.fn()
    void publication.then(settled)

    client.connected = false
    client.emit('close')
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toHaveBeenCalledWith({ ok: false, error: expect.any(String) })
    expect(client.end).toHaveBeenCalledWith(true, {}, expect.any(Function))
    acknowledge()
    expect(events.filter((event) => event.type === 'message')).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(client.reconnect).toHaveBeenCalledTimes(1)
  })

  it('bounds publication acknowledgement waits even when the broker stays connected', async () => {
    vi.useFakeTimers()
    const client = new FakeMqttClient()
    mqttMocks.connect.mockReturnValue(client)
    const manager = new MqttConnectionManager(() => undefined)
    await manager.connect({ ...createProfile(), reconnectPeriod: 0 }, '')
    const settled = vi.fn()
    void manager.publish({ profileId: 'profile-1', topic: 'test/topic', payload: '{}', qos: 1, retain: false }).then(settled)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(settled).toHaveBeenCalledWith({ ok: false, error: expect.stringContaining('超时') })
    expect(client.end).toHaveBeenCalledWith(true, {}, expect.any(Function))
    expect(client.reconnect).not.toHaveBeenCalled()
  })

  it('cancels a pending automatic restart when the user disconnects', async () => {
    vi.useFakeTimers()
    const client = new FakeMqttClient()
    mqttMocks.connect.mockReturnValue(client)
    const manager = new MqttConnectionManager(() => undefined)
    await manager.connect(createProfile(), '')
    void manager.publish({ profileId: 'profile-1', topic: 'test/topic', payload: '{}', qos: 1, retain: false })
    client.connected = false
    client.emit('close')
    await manager.disconnect('profile-1')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(client.reconnect).not.toHaveBeenCalled()
  })

  it('redacts credentials from inbound payloads and MQTT properties', async () => {
    const client = new FakeMqttClient()
    mqttMocks.connect.mockReturnValue(client)
    const events: MqttRuntimeEvent[] = []
    const manager = new MqttConnectionManager((event) => events.push(event))
    await manager.connect(createProfile(), '')

    client.emit('message', 'thing/product/DOCK-1/events', Buffer.from(JSON.stringify({
      accessKeyId: 'inbound-access-id',
      accessKeySecret: 'inbound-access-secret',
      security_token: 'inbound-security-token',
    })), {
      qos: 0,
      retain: false,
      dup: false,
      properties: { userProperties: { authorization: 'Bearer inbound-property-secret' } },
    })

    const event = events.find((candidate) => candidate.type === 'message' && candidate.message.direction === 'in')
    if (!event || event.type !== 'message') throw new Error('Inbound message event was not emitted')
    const serialized = JSON.stringify(event.message)
    expect(serialized).not.toContain('inbound-access-id')
    expect(serialized).not.toContain('inbound-access-secret')
    expect(serialized).not.toContain('inbound-security-token')
    expect(serialized).not.toContain('inbound-property-secret')
    expect(serialized).toContain('[REDACTED]')
  })

  it('rejects oversized outbound payloads and disconnects on oversized inbound payloads', async () => {
    const client = new FakeMqttClient()
    mqttMocks.connect.mockReturnValue(client)
    const events: MqttRuntimeEvent[] = []
    const manager = new MqttConnectionManager((event) => events.push(event))
    await manager.connect(createProfile(), '')
    const oversized = 'x'.repeat(MAX_MQTT_PAYLOAD_BYTES + 1)

    const publish = await manager.publish({
      profileId: 'profile-1',
      topic: 'test/topic',
      payload: oversized,
      qos: 0,
      retain: false,
    })
    client.emit('message', 'test/topic', Buffer.from(oversized), {
      qos: 0,
      retain: false,
      dup: false,
    })
    await vi.waitFor(() => expect(client.end).toHaveBeenCalled())

    expect(publish).toEqual({ ok: false, error: expect.stringContaining('1 MiB') })
    expect(client.publish).not.toHaveBeenCalled()
    expect(events.some((event) => event.type === 'message')).toBe(false)
    expect(events).toContainEqual(expect.objectContaining({ type: 'status', status: 'error', detail: expect.stringContaining('1 MiB') }))
  })
})
