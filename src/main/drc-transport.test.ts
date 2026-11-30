import { EventEmitter } from 'node:events'
import type { IClientOptions, MqttClient } from 'mqtt'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DrcTransport, drcClientOptions, drcTransportUrl } from './drc-transport'

class FakeClient extends EventEmitter {
  connected = false
  stream: { writableNeedDrain: boolean; writableLength: number; destroy: ReturnType<typeof vi.fn> } = { writableNeedDrain: false, writableLength: 0, destroy: vi.fn() }
  queue: unknown[] = []
  publish = vi.fn()
  end = vi.fn(() => { this.connected = false })
  reconnect = vi.fn()
  subscribe = vi.fn()
  online(granted = 0) {
    this.connected = true
    this.subscribe.mockImplementation((topic: string, _options: object, callback: (error: Error | null, grants: object[]) => void) => {
      callback(null, [{ topic, qos: granted }])
    })
    this.emit('connect')
  }
}

const setup = () => {
  const client = new FakeClient()
  const options: IClientOptions[] = []
  const onMessage = vi.fn()
  const onLost = vi.fn()
  const transport = new DrcTransport({
    url: 'mqtts://broker.example:8883',
    clientOptions: { clientId: 'tool-1' },
    gatewaySn: 'DOCK-1',
    onMessage,
    onLost,
    connect: (_url, clientOptions) => { options.push(clientOptions); return client as unknown as MqttClient },
  })
  return { client, options, onMessage, onLost, transport }
}

describe('DRC dedicated transport', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('uses a clean, non-reconnecting client and subscribes only to the dock drc/up topic', async () => {
    const { client, options, transport } = setup()
    expect(options[0]).toMatchObject({ clientId: 'tool-1', clean: true, reconnectPeriod: 0, resubscribe: false, queueQoSZero: false })
    client.online()
    await transport.whenReady()
    expect(client.subscribe).toHaveBeenCalledTimes(1)
    expect(client.subscribe.mock.calls[0].slice(0, 2)).toEqual(['thing/product/DOCK-1/drc/up', { qos: 0 }])
    expect(transport.write('{"method":"heart_beat"}')).toBe(true)
    expect(client.publish).toHaveBeenCalledWith('thing/product/DOCK-1/drc/down', '{"method":"heart_beat"}', { qos: 0, retain: false })
  })

  it('refuses writes before SUBACK and fails closed when the subscription is rejected', async () => {
    const { client, transport } = setup()
    client.connected = true
    client.emit('connect')
    expect(transport.write('{}')).toBe(false)
    const rejected = setup()
    rejected.client.online(0x87)
    await expect(rejected.transport.whenReady()).rejects.toThrow('DRC 专用链路未就绪')
    expect(rejected.transport.write('{}')).toBe(false)
    expect(rejected.client.end).toHaveBeenCalledWith(true)
    expect(client.publish).not.toHaveBeenCalled()
  })

  it('times out without SUBACK and never reports loss for an unestablished link', async () => {
    const { client, onLost, transport } = setup()
    const ready = expect(transport.whenReady()).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(5_000)
    await ready
    expect(client.end).toHaveBeenCalledWith(true)
    expect(onLost).not.toHaveBeenCalled()
  })

  it('returns false under backpressure without queueing or resending later', async () => {
    const { client, transport } = setup()
    client.online()
    await transport.whenReady()
    client.stream.writableNeedDrain = true
    expect(transport.write('a')).toBe(false)
    client.stream.writableNeedDrain = false
    client.stream.writableLength = 12
    expect(transport.write('b')).toBe(false)
    client.stream.writableLength = 0
    client.queue.push({})
    expect(transport.write('c')).toBe(false)
    client.queue.length = 0
    expect(client.publish).not.toHaveBeenCalled()
    expect(transport.write('d')).toBe(true)
    expect(client.publish.mock.calls.map(call => call[1])).toEqual(['d'])
  })

  it.each(['offline', 'close', 'error'] as const)('reports loss once on %s and never reconnects', async (event) => {
    const { client, onLost, transport } = setup()
    client.online()
    await transport.whenReady()
    client.emit(event, new Error('network'))
    client.emit('close')
    expect(onLost).toHaveBeenCalledTimes(1)
    expect(client.end).toHaveBeenCalledWith(true)
    expect(client.reconnect).not.toHaveBeenCalled()
    expect(transport.write('{}')).toBe(false)
  })

  it('does not report loss after a local close', async () => {
    const { client, onLost, transport } = setup()
    client.online()
    await transport.whenReady()
    transport.close()
    client.emit('close')
    expect(onLost).not.toHaveBeenCalled()
  })

  it('forwards only exact, non-retained drc/up messages within the size limit', async () => {
    const { client, onMessage, transport } = setup()
    client.online()
    await transport.whenReady()
    const payload = Buffer.from('{"method":"heart_beat","seq":1,"data":{}}')
    client.emit('message', 'thing/product/DOCK-2/drc/up', payload, { retain: false })
    client.emit('message', 'thing/product/DOCK-1/drc/up', payload, { retain: true })
    client.emit('message', 'thing/product/DOCK-1/drc/up', Buffer.alloc(64 * 1024 + 1), { retain: false })
    client.emit('message', 'thing/product/DOCK-1/drc/up', payload, { retain: false })
    expect(onMessage).toHaveBeenCalledTimes(1)
    expect(onMessage.mock.calls[0][1]).toEqual({ method: 'heart_beat', seq: 1, data: {} })
  })

  it('rejects ws/wss brokers and builds options from the selected profile', async () => {
    expect(() => drcTransportUrl({ protocol: 'ws' }, 'broker.example:8083')).toThrow('只支持 TCP 或 TLS 的 MQTT')
    expect(() => drcTransportUrl({ protocol: 'wss' }, 'broker.example:8084')).toThrow('只支持 TCP 或 TLS 的 MQTT')
    expect(drcTransportUrl({ protocol: 'mqtts' }, 'broker.example:8883')).toBe('mqtts://broker.example:8883')
    const options = await drcClientOptions({
      username: 'u', mqttVersion: '5.0', keepalive: 120, rejectUnauthorized: true, caPath: '', certPath: '', keyPath: '',
    } as Parameters<typeof drcClientOptions>[0], 'secret-value', 'tool-2')
    expect(options).toEqual({ clientId: 'tool-2', username: 'u', password: 'secret-value', protocolVersion: 5, keepalive: 30, connectTimeout: 5_000, rejectUnauthorized: true })
  })
})
