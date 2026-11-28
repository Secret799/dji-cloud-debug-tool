import { afterEach, describe, expect, it, vi } from 'vitest'
import { DrcTelemetryBatcher, projectDrcTelemetry } from './drc-telemetry'

const envelope = (method: string, data: unknown): Buffer => Buffer.from(JSON.stringify({ method, data }))
const source = { profileId: 'profile-1', gatewaySn: 'DOCK-1', epoch: 1, dockModel: 'dock2' } as const

describe('DRC read-only telemetry', () => {
  afterEach(() => vi.useRealTimers())

  it('projects only verified fields and never forwards arbitrary payload or credentials', () => {
    expect(projectDrcTelemetry(envelope('osd_info_push', {
      latitude: 23, speed_x: 0, speed_z: '1', password: 'never-forward', unexpected: { pitch: 0 },
    }), 'dock2')).toEqual({ method: 'osd_info_push', values: { latitude: 23, speed_x: 0 } })
    expect(projectDrcTelemetry(envelope('hsi_info_push', {
      up_distance: 0, down_distance: 200, around_distance: [0, 0, 0, 0, 0],
    }), 'dock2')).toEqual({ method: 'hsi_info_push', values: { up_distance: 0, down_distance: 200 } })
    expect(projectDrcTelemetry(envelope('delay_info_push', {
      sdr_cmd_delay: 10, liveview_delay_list: [{ video_id: 'camera-0', liveview_delay_time: 20, token: 'never-forward' }],
    }), 'dock2')).toEqual({ method: 'delay_info_push', values: {
      sdr_cmd_delay: 10, liveview_delay_list: [{ video_id: 'camera-0', liveview_delay_time: 20 }],
    } })
    const aircraft = envelope('drc_drone_state_push', { mode_code: 3, night_lights_state: 1, landing_type: 1 })
    expect(projectDrcTelemetry(aircraft, 'dock2')?.values).toEqual({ mode_code: 3, night_lights_state: true, landing_type: 1 })
    expect(projectDrcTelemetry(aircraft, 'dock3')?.values).toEqual({ mode_code: 3, night_lights_state: true })
  })

  it('rejects oversized, over-nested or overlong inputs and never guesses missing methods', () => {
    expect(projectDrcTelemetry(envelope('osd_info_push', { height: 1, padding: 'x'.repeat(65_536) }), 'dock2')).toBeUndefined()
    const deep = Array.from({ length: 10 }).reduce<unknown>(value => [value], 0)
    expect(projectDrcTelemetry(envelope('osd_info_push', { height: 1, unknown: deep }), 'dock2')).toBeUndefined()
    expect(projectDrcTelemetry(envelope('delay_info_push', { sdr_cmd_delay: 1, liveview_delay_list: Array(33).fill({}) }), 'dock2')).toBeUndefined()
    expect(projectDrcTelemetry(Buffer.from('{"timestamp":1,"data":{"height":1}}'), 'dock2')).toBeUndefined()
    expect(projectDrcTelemetry(Buffer.from('{"method":"osd_info_push","data":{"height":1e309}}'), 'dock2')).toBeUndefined()
    expect(projectDrcTelemetry(envelope('drc_camera_osd_info_push', { height: 1 }), 'dock2')).toBeUndefined()
  })

  it('publishes at most five batches per second with only the latest values and counts', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const sink = vi.fn()
    const batcher = new DrcTelemetryBatcher(sink)
    for (let sample = 0; sample < 100; sample++) {
      batcher.offer(source, envelope('osd_info_push', { height: sample }))
      batcher.offer(source, envelope('hsi_info_push', { down_distance: sample }))
      vi.advanceTimersByTime(10)
    }
    expect(sink).toHaveBeenCalledTimes(5)
    expect(sink.mock.lastCall?.[0]).toEqual([{ profileId: 'profile-1', gatewaySn: 'DOCK-1', epoch: 1, samples: {
      osd_info_push: { values: { height: 99 }, count: 20, receivedAt: 990 },
      hsi_info_push: { values: { down_distance: 99 }, count: 20, receivedAt: 990 },
    } }])
    vi.advanceTimersByTime(1000)
    expect(sink).toHaveBeenCalledTimes(5)
  })

  it('discards pending values on connection changes and keeps other profiles isolated', () => {
    vi.useFakeTimers()
    const sink = vi.fn()
    const batcher = new DrcTelemetryBatcher(sink)
    batcher.offer(source, envelope('osd_info_push', { height: 1 }))
    batcher.offer({ ...source, profileId: 'profile-2' }, envelope('osd_info_push', { height: 2 }))
    batcher.clearProfile(source.profileId)
    batcher.offer({ ...source, epoch: 2 }, envelope('osd_info_push', { height: 3 }))
    batcher.offer(source, envelope('osd_info_push', { height: 4 }))
    vi.advanceTimersByTime(200)
    expect(sink.mock.lastCall?.[0]).toMatchObject([
      { profileId: 'profile-2', epoch: 1, samples: { osd_info_push: { count: 1, values: { height: 2 } } } },
      { profileId: source.profileId, epoch: 2, samples: { osd_info_push: { count: 1, values: { height: 3 } } } },
    ])
  })

  it('caps the number of sources in a batch and clears the timer when the window closes', () => {
    vi.useFakeTimers()
    const sink = vi.fn()
    const batcher = new DrcTelemetryBatcher(sink)
    for (let index = 0; index < 20; index++) {
      batcher.offer({ ...source, gatewaySn: `DOCK-${index}` }, envelope('osd_info_push', { height: index }))
    }
    expect(vi.getTimerCount()).toBe(1)
    vi.advanceTimersByTime(200)
    expect(sink.mock.lastCall?.[0]).toHaveLength(8)
    batcher.offer(source, envelope('osd_info_push', { height: 1 }))
    batcher.clear()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(200)
    expect(sink).toHaveBeenCalledTimes(1)
  })
})
