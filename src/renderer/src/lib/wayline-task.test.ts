import { describe, expect, it } from 'vitest'
import { buildFlightTaskPreparePayload as build, createWaylineTaskDraft, waylineOptions } from './wayline-task'

const base = { ...createWaylineTaskDraft(), flightId: 'flight', fileUrl: 'https://example.org/a.kmz', fingerprint: 'md5' }
const now = 1700000000000
const readyConditions = { begin_time: now, end_time: now + 60000, battery_capacity: 90 }

describe('航线协议', () => {
  it('逐项核对下拉枚举值与中文含义', () => {
    expect(waylineOptions).toEqual({ taskType: ['立即任务', '定时任务', '条件任务'], waylinePrecisionType: ['GPS 任务', '高精度 RTK 任务'], rthMode: ['智能高度', '设定高度'], outOfControlAction: ['返航', '悬停', '降落'], exitWaylineWhenRcLost: ['继续执行航线任务', '退出航线任务，执行遥控器失控动作'] })
    expect(base).toMatchObject({ waylinePrecisionType: 1, outOfControlAction: 0, rthMode: 1 })
  })
  it('确认时生成立即任务时间并拒绝过期定时任务', () => {
    expect(build(base, now).execute_time).toBe(now)
    expect(() => build({ ...base, taskType: 1, executeTime: now }, now)).toThrow('未来')
    expect(build({ ...base, taskType: 1, executeTime: now + 60000 }, now).execute_time).toBe(now + 60000)
    expect(build({ ...base, taskType: 2, readyConditions }, now)).not.toHaveProperty('execute_time')
  })
  it('仿真仅在启用时携带有效经纬度及机型支持的高度', () => {
    expect(build(base)).not.toHaveProperty('simulate_mission')
    const sim = { isEnable: true, latitude: 30, longitude: 110, altitude: 80 }
    expect(build({ ...base, simulateMission: sim }, now, true).simulate_mission).toEqual({ is_enable: 1, latitude: 30, longitude: 110, altitude: 80 })
    expect(build({ ...base, simulateMission: sim }).simulate_mission).not.toHaveProperty('altitude')
    for (const invalid of [{ isEnable: true }, { ...sim, latitude: 91 }, { ...sim, longitude: -181 }]) expect(() => build({ ...base, simulateMission: invalid })).toThrow('经度')
  })
  it('就绪条件仅条件任务必填而执行条件对所有任务可选', () => {
    for (const taskType of [0, 1, 2]) {
      const draft = { ...base, taskType, executeTime: now + 1, readyConditions }
      expect(build(draft, now)).not.toHaveProperty('executable_conditions')
      expect(build({ ...draft, executableConditions: { storage_capacity: 100 } }, now).executable_conditions).toEqual({ storage_capacity: 100 })
      expect('ready_conditions' in build(draft, now)).toBe(taskType === 2)
    }
    expect(() => build({ ...base, taskType: 2 })).toThrow('电量')
  })
})
