import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublishRequest } from '../shared/contracts'
import { StrictServiceCaller } from './services-call'

const setup = (ok = true) => {
  const published: PublishRequest[] = []
  const runtime = { status: 'connected', epoch: 3 }
  const caller = new StrictServiceCaller({
    publish: async request => { published.push(request); return ok ? { ok: true } : { ok: false, error: 'x' } },
    runtime: () => runtime, clock: () => 7,
  })
  const reply = (patch: object = {}, topic = 'thing/product/DOCK-1/services_reply', retain = false) => {
    const sent = JSON.parse(published.at(-1)!.payload)
    return caller.observe('p', { direction: 'in', retain, topic, payload: JSON.stringify({ tid: sent.tid, bid: sent.bid, method: sent.method, data: { result: 0 }, ...patch }) })
  }
  return { caller, published, runtime, reply }
}

describe('strict services caller', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('publishes on services with QoS 0 and resolves only a fully matching reply', async () => {
    const { caller, published, runtime, reply } = setup()
    const pending = caller.call('p', 'DOCK-1', 3, 'fly_to_point', { fly_to_id: 'x' }, 10_000)
    await vi.advanceTimersByTimeAsync(0)
    expect(published[0]).toMatchObject({ topic: 'thing/product/DOCK-1/services', qos: 0, retain: false })
    expect(JSON.parse(published[0].payload)).toMatchObject({ method: 'fly_to_point', timestamp: 7, data: { fly_to_id: 'x' } })
    expect(reply({ bid: 'other' })).toBe(false)
    expect(reply({ method: 'fly_to_point_stop' })).toBe(false)
    expect(reply({}, 'thing/product/DOCK-2/services_reply')).toBe(false)
    expect(reply({}, undefined, true)).toBe(false)
    runtime.epoch = 4
    expect(reply()).toBe(false)
    runtime.epoch = 3
    expect(reply({ data: { result: 314001 } })).toBe(true)
    await expect(pending).resolves.toEqual({ result: 314001 })
    expect(reply()).toBe(false)
  })

  it('times out once, drops late replies and reports unsent publishes', async () => {
    const { caller, reply } = setup()
    const pending = caller.call('p', 'DOCK-1', 3, 'fly_to_point_stop', {}, 10_000)
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(pending).resolves.toEqual({ error: 'timeout' })
    expect(reply()).toBe(false)
    const failed = setup(false)
    await expect(failed.caller.call('p', 'DOCK-1', 3, 'fly_to_point', {}, 10_000)).resolves.toEqual({ error: 'unsent' })
  })
})
