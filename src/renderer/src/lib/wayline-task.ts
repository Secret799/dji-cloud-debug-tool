export interface WaylineTaskDraft {
  flightId: string
  executeTime: number
  taskType: number
  fileUrl: string
  fingerprint: string
  waylinePrecisionType: number
  rthAltitude: number
  rthMode: number
  outOfControlAction: number
  exitWaylineWhenRcLost: 0 | 1
  readyConditions: Record<string, unknown>
  executableConditions: Record<string, unknown>
  simulateMission: { isEnable: boolean; latitude?: number; longitude?: number; altitude?: number }
  flightSafetyAdvanceCheck: 0 | 1
}

export const createWaylineTaskDraft = (): WaylineTaskDraft => ({
  flightId: '', executeTime: 0, taskType: 0, fileUrl: '', fingerprint: '',
  waylinePrecisionType: 1, rthAltitude: 80, rthMode: 1, outOfControlAction: 0,
  exitWaylineWhenRcLost: 1, readyConditions: {}, executableConditions: {},
  simulateMission: { isEnable: false }, flightSafetyAdvanceCheck: 1,
})

export const waylineOptions = {
  taskType: ['立即任务', '定时任务', '条件任务'],
  waylinePrecisionType: ['GPS 任务', '高精度 RTK 任务'],
  rthMode: ['智能高度', '设定高度'],
  outOfControlAction: ['返航', '悬停', '降落'],
  exitWaylineWhenRcLost: ['继续执行航线任务', '退出航线任务，执行遥控器失控动作'],
} as const

const inRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
const timestamp = (value: unknown): value is number => Number.isInteger(value) && inRange(value, 1e12, 1e13 - 1)

export const waylineTaskIssues = (draft: WaylineTaskDraft, now = Date.now()): string[] => {
  const sim = draft.simulateMission
  const ready = draft.readyConditions
  const executable = draft.executableConditions
  return [
    !draft.flightId.trim() && '请填写 flight_id',
    !draft.fileUrl.trim() && '请填写 KMZ URL',
    !draft.fingerprint.trim() && '请填写 KMZ 指纹',
    (!Number.isInteger(draft.rthAltitude) || !inRange(draft.rthAltitude, 20, 1500)) && '返航高度须为 20 至 1500 米的整数',
    (draft.rthMode !== 1 || draft.outOfControlAction !== 0) && '机场仅支持设定高度返航',
    draft.taskType === 1 && (!timestamp(draft.executeTime) || draft.executeTime <= now) && '定时任务须选择未来时间',
    draft.taskType === 2 && (!Number.isInteger(ready.battery_capacity) || !inRange(ready.battery_capacity, 0, 100)
      || !timestamp(ready.begin_time) || !timestamp(ready.end_time) || ready.end_time <= ready.begin_time) && '请填写有效的电量与起止时间',
    Object.keys(executable).length > 0 && (!Number.isInteger(executable.storage_capacity) || Number(executable.storage_capacity) < 0) && '请填写非负整数 storage_capacity',
    sim.isEnable && (!inRange(sim.latitude, -90, 90) || !inRange(sim.longitude, -180, 180)) && '仿真须填写有效的纬度和经度',
    sim.isEnable && sim.altitude !== undefined && !inRange(sim.altitude, -9999.9, 9999.9) && '仿真高度超出范围',
  ].filter((issue): issue is string => typeof issue === 'string')
}

export const buildFlightTaskPreparePayload = (draft: WaylineTaskDraft, now = Date.now(), dock3 = false): Record<string, unknown> => {
  const [issue] = waylineTaskIssues(draft, now)
  if (issue) throw new Error(issue)
  const { battery_capacity, begin_time, end_time } = draft.readyConditions
  const { latitude, longitude, altitude, isEnable } = draft.simulateMission
  return {
    flight_id: draft.flightId.trim(), task_type: draft.taskType,
    ...(draft.taskType === 2 ? { ready_conditions: { battery_capacity, begin_time, end_time } } : { execute_time: draft.taskType === 0 ? now : draft.executeTime }),
    ...(Object.keys(draft.executableConditions).length ? { executable_conditions: { storage_capacity: draft.executableConditions.storage_capacity } } : {}),
    file: { url: draft.fileUrl.trim(), fingerprint: draft.fingerprint.trim() },
    wayline_precision_type: draft.waylinePrecisionType, rth_altitude: draft.rthAltitude,
    rth_mode: draft.rthMode, out_of_control_action: draft.outOfControlAction,
    exit_wayline_when_rc_lost: draft.exitWaylineWhenRcLost,
    ...(isEnable ? { simulate_mission: { is_enable: 1, latitude, longitude, ...(dock3 && altitude !== undefined ? { altitude } : {}) } } : {}),
    flight_safety_advance_check: draft.flightSafetyAdvanceCheck,
  }
}
