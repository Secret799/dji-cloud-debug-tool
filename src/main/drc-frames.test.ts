import { describe, expect, it } from 'vitest'
import { decodeDrcReply, DEFAULT_STICK_LIMITS, encodeDrcFrame, stickChannels, stickControlFrame } from './drc-frames'

const decode = (text: string) => JSON.parse(text) as unknown

describe('DRC frame encoding', () => {
  it('matches the official heart_beat example with a top-level seq', () => {
    expect(decode(encodeDrcFrame({ kind: 'heartbeat', seq: 1 }, 1670415891013)))
      .toEqual({ data: { timestamp: 1670415891013 }, method: 'heart_beat', seq: 1 })
  })

  it('encodes a neutral stick_control frame without gimbal control by default', () => {
    expect(decode(encodeDrcFrame({ kind: 'neutral', seq: 3 }, 0)))
      .toEqual({ seq: 3, method: 'stick_control', data: { roll: 1024, pitch: 1024, throttle: 1024, yaw: 1024 } })
    expect(decode(encodeDrcFrame({ kind: 'neutral', seq: 1 }, 0, { emergencyStopSeq: true, gimbalPitch: true })))
      .toEqual({ seq: 1, method: 'stick_control', data: { roll: 1024, pitch: 1024, throttle: 1024, yaw: 1024, gimbal_pitch: 1024 } })
  })

  it('matches the remote-control emergency examples and can omit the unverified stop seq', () => {
    expect(decode(encodeDrcFrame({ kind: 'stop', seq: 1 }, 0))).toEqual({ data: {}, method: 'drone_emergency_stop', seq: 1 })
    expect(decode(encodeDrcFrame({ kind: 'stop', seq: 1 }, 0, { emergencyStopSeq: false, gimbalPitch: false })))
      .toEqual({ data: {}, method: 'drone_emergency_stop' })
    expect(decode(encodeDrcFrame({ kind: 'landing', seq: 1 }, 0))).toEqual({ data: {}, method: 'drc_emergency_landing', seq: 1 })
  })

  it('limits every axis below the official full stick and caps the combined lateral offset', () => {
    expect(stickChannels({ roll: 0, pitch: 0, throttle: 0, yaw: 0 })).toEqual({ roll: 1024, pitch: 1024, throttle: 1024, yaw: 1024 })
    const full = stickChannels({ roll: 0, pitch: 5, throttle: -9, yaw: 1 })!
    expect(full).toEqual({ roll: 1024, pitch: 1024 + DEFAULT_STICK_LIMITS.pitch, throttle: 1024 - DEFAULT_STICK_LIMITS.throttle, yaw: 1024 + DEFAULT_STICK_LIMITS.yaw })
    const diagonal = stickChannels({ roll: 1, pitch: 1, throttle: 0, yaw: 0 })!
    expect(Math.hypot(diagonal.roll - 1024, diagonal.pitch - 1024)).toBeLessThanOrEqual(DEFAULT_STICK_LIMITS.lateral + 1)
    const wide = stickChannels({ roll: -1, pitch: 1, throttle: 1, yaw: -1 }, { roll: 9_999, pitch: 9_999, throttle: 9_999, yaw: 9_999, lateral: 9_999 })!
    expect(Object.values(wide).every(value => value >= 364 && value <= 1684)).toBe(true)
    expect(stickChannels({ roll: Number.NaN, pitch: 0, throttle: 0, yaw: 0 })).toBeUndefined()
    expect(stickChannels({ roll: 0, pitch: 0, throttle: Number.POSITIVE_INFINITY, yaw: 0 })).toBeUndefined()
  })

  it('builds a stick_control frame from limited channels', () => {
    expect(stickControlFrame(9, stickChannels({ roll: 0.5, pitch: 0, throttle: 0, yaw: 0 })!))
      .toEqual({ seq: 9, method: 'stick_control', data: { roll: 1189, pitch: 1024, throttle: 1024, yaw: 1024 } })
  })

  it('decodes heartbeat and emergency replies by their top-level seq only', () => {
    expect(decodeDrcReply({ data: { timestamp: 1 }, method: 'heart_beat', seq: 4 })).toEqual({ kind: 'heartbeat', seq: 4, result: undefined })
    expect(decodeDrcReply({ data: { result: 0 }, method: 'drone_emergency_stop', seq: 2 })).toEqual({ kind: 'stop', seq: 2, result: 0 })
    expect(decodeDrcReply({ data: { result: 0 }, method: 'drone_emergency_stop' })).toEqual({ kind: 'stop', seq: undefined, result: 0 })
    expect(decodeDrcReply({ data: { result: 0, seq: 2 }, method: 'drc_emergency_landing' })?.seq).toBeUndefined()
    expect(decodeDrcReply({ data: { result: 0 }, method: 'drc_force_landing', seq: 2 })).toBeUndefined()
    expect(decodeDrcReply({ method: 'heart_beat', seq: 1 })).toBeUndefined()
    expect(decodeDrcReply(undefined)).toBeUndefined()
  })
})
