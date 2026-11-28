import { describe, expect, it } from 'vitest'
import { buildWaylineControlPayload, parseWaylineProgress, parseDeviceExitHomingNotify, gatewayEventPayloads } from './wayline-progress'

describe('wayline progress', () => {
  it('builds control payloads with the same flight id', () => {
    expect(buildWaylineControlPayload('flighttask_pause', '')).toEqual({})
    expect(buildWaylineControlPayload('flighttask_recovery', '')).toEqual({})
    expect(buildWaylineControlPayload('flighttask_undo', 'flight-1')).toEqual({ flight_ids: ['flight-1'] })
    expect(buildWaylineControlPayload('flighttask_execute', 'flight-1')).toEqual({ flight_id: 'flight-1' })
  })

  it('parses progress and keeps return-home dock information', () => {
    expect(parseWaylineProgress({
      method: 'flighttask_progress',
      data: { output: { progress: { current_step: 19, percent: 25 }, ext: { flight_id: 'flight-1', current_waypoint_index: 3, wayline_mission_state: 9, break_point: { index: 2 } }, status: 'in_progress' } },
    })).toEqual({ flightId: 'flight-1', currentWaypointIndex: 3, percent: 25, currentStep: '染色配置', status: 'in_progress', waylineMissionState: '航线停止', breakpoint: { index: 2 } })
  })
})

it('空事件不阻挡上一条有效返航消息', () => {
  expect(parseWaylineProgress({ method: 'flighttask_progress', data: {} })).toBeUndefined()
  expect(parseDeviceExitHomingNotify({ method: 'device_exit_homing_notify', data: {} })).toBeUndefined()
  expect(parseDeviceExitHomingNotify({ method: 'device_exit_homing_notify', data: { sn: 'dock', action: 0, reason: '0' } })).toEqual({ sn: 'dock', action: 0, reason: 0 })
})
it('航线事件限定网关与接收方向', () => {
  const record = { id: '1', profileId: 'p', direction: 'in', topic: 'thing/product/A/events', payload: '{}', qos: 1, retain: false, timestamp: 0, size: 2 } as const
  expect(gatewayEventPayloads([record, { ...record, direction: 'out' }, { ...record, topic: 'thing/product/B/events' }], 'A')).toEqual([{}])
})
