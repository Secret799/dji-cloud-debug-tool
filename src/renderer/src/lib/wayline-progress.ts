import type { MqttMessageRecord } from '../../../shared/contracts'

export type WaylineControlMethod = 'flighttask_execute' | 'flighttask_undo' | 'flighttask_pause' | 'flighttask_recovery'

export interface WaylineProgress {
  flightId?: string
  currentWaypointIndex?: number
  percent?: number
  currentStep?: string
  status?: string
  waylineMissionState?: string
  breakpoint?: unknown
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const optionalText = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined
const optionalInteger = (value: unknown): number | undefined => typeof value === 'number' && Number.isInteger(value) ? value : undefined

const stepLabels: Record<number, string> = {
  0: '初始状态',
  1: '启动前检查，飞行器是否在执行航线中',
  2: '启动前检查，机场是否退出工作模式',
  3: '启动前检查，航线执行中',
  4: '启动前检查，返航中',
  5: '航线执行进入准备状态，开始等待任务下发',
  6: '机场进入工作状态',
  7: '进入开机检查准备工作和开盖准备工作',
  8: '图传远程对频',
  9: '等待飞行系统准备就绪，推送连接建立',
  10: '等待 RTK 源监听有值上报',
  11: '检查 RTK 源是否是机场源，如果不是要重新设置',
  12: '等待飞行控制权通知',
  13: '机场无控制权，抢夺飞行器控制权',
  14: '自定义飞行区一致性检查',
  15: '离线地图一致性检查',
  16: '获取最新 KMZ URL',
  17: '下载 KMZ',
  18: 'KMZ 上传中',
  19: '染色配置',
  20: '飞行器起飞参数设置，备降点设置，起飞高度设置，染色设置',
  21: '飞行器 flyto 起飞参数设置',
  22: '起飞机场检查降落机场准备状态',
  23: 'Home 点设置',
  24: '触发执行航线',
  26: '进入返航的检查准备工作',
  27: '飞行器降落机场',
  28: '降落以后的关盖',
  29: '机场退出工作模式',
  30: '机场异常恢复',
  31: '机场上传飞行系统日志',
  32: '相机录像状态检查',
  33: '获取媒体文件数量',
  34: '机场起飞开盖的异常恢复',
  35: '通知任务结果',
  36: '日志列表拉取 - 飞行器列表',
  37: '日志列表拉取 - 拉取机场列表',
  38: '日志列表拉取 - 上传日志列表结果',
  39: '日志拉取-拉取飞行器日志',
  40: '日志拉取-拉取机场日志',
  41: '日志拉取-压缩飞行器日志',
  42: '日志拉取-压缩机场日志',
  43: '日志拉取-上传飞行器日志',
  44: '日志拉取-上传机场日志',
  45: '日志拉取-通知结果',
  46: '自定义飞行区文件更新准备中',
  47: '自定义飞行区更新中',
  48: '离线地图更新准备中',
  49: '离线地图更新中',
  65533: '结束后等待服务回包',
  65534: '无具体状态',
  65535: 'UNKNOWN',
}

const stateLabels: Record<number, string> = {
  0: '断连',
  1: '不支持该航点',
  2: '航线准备状态,可上传文件,可执行已有文件',
  3: '航线文件上传中',
  4: '触发开始命令，飞行器触发读航线等逻辑，还未开始任务，处于准备状态',
  5: '进入航线,到第一个航点',
  6: '航线执行',
  7: '航线中断，触发条件：1.用户主动暂停 2.飞控异常',
  8: '航线恢复',
  9: '航线停止',
}

const enumLabel = (value: unknown, labels: Record<number, string>): string | undefined =>
  typeof value === 'number' && Number.isInteger(value) ? labels[value] ?? `未核实（${value}）` : undefined

export const gatewayEventPayloads = (records: MqttMessageRecord[], sn: string): unknown[] => records.filter(record =>
  record.direction === 'in' && record.topic === `thing/product/${sn}/events`).reverse().flatMap(record => {
  try { return [JSON.parse(record.payload)] } catch { return [] }
})

export const buildWaylineControlPayload = (method: WaylineControlMethod, flightId: string): Record<string, unknown> => {
  if (method === 'flighttask_pause' || method === 'flighttask_recovery') return {}
  if (!flightId.trim()) throw new Error('请填写 flight_id')
  if (method === 'flighttask_undo') return { flight_ids: [flightId.trim()] }
  return { flight_id: flightId.trim() }
}

export const parseWaylineProgress = (envelope: unknown): WaylineProgress | undefined => {
  if (!isRecord(envelope) || envelope.method !== 'flighttask_progress' || !isRecord(envelope.data)) return undefined
  const output = isRecord(envelope.data.output) ? envelope.data.output : {}
  const progress = isRecord(output.progress) ? output.progress : {}
  const ext = isRecord(output.ext) ? output.ext : {}
  const result = {
    flightId: optionalText(ext.flight_id),
    currentWaypointIndex: optionalInteger(ext.current_waypoint_index),
    percent: optionalInteger(progress.percent),
    currentStep: enumLabel(progress.current_step, stepLabels),
    status: optionalText(output.status),
    waylineMissionState: enumLabel(ext.wayline_mission_state, stateLabels),
    breakpoint: isRecord(ext.break_point) ? ext.break_point : undefined,
  }
  return Object.values(result).some(value => value !== undefined) ? result : undefined
}

export const parseReturnHomeInfo = (envelope: unknown): { homeDockSn?: string } | undefined => {
  if (!isRecord(envelope) || envelope.method !== 'return_home_info' || !isRecord(envelope.data)) return undefined
  const output = isRecord(envelope.data.output) ? envelope.data.output : envelope.data
  const homeDockSn = optionalText(output.home_dock_sn)
  return homeDockSn ? { homeDockSn } : undefined
}

export const parseDeviceExitHomingNotify = (envelope: unknown): { sn?: string; action?: number; reason?: number } | undefined => {
  if (!isRecord(envelope) || envelope.method !== 'device_exit_homing_notify' || !isRecord(envelope.data)) return undefined
  const sn = optionalText(envelope.data.sn)
  const action = optionalInteger(envelope.data.action)
  const raw = envelope.data.reason
  const reason = optionalInteger(typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw)
  return sn || action !== undefined || reason !== undefined ? { sn, action, reason } : undefined
}
