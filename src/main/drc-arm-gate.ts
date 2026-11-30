import type { AircraftView, Stamped } from './drc-aircraft-state'

// 官方 M3D/M4D 飞行器属性 mode_code 枚举（M4D 多出 21）。只有 16、17 允许解锁杆量，其余一律禁止。
export const MODE_CODE_LABELS: Readonly<Record<number, string>> = {
  0: '待机', 1: '起飞准备', 2: '起飞准备完毕', 3: '手动飞行', 4: '自动起飞', 5: '航线飞行', 6: '全景拍照', 7: '智能跟随',
  8: 'ADS-B 躲避', 9: '自动返航', 10: '自动降落', 11: '强制降落', 12: '三桨叶降落', 13: '升级中', 14: '未连接', 15: 'APAS',
  16: '虚拟摇杆状态', 17: '指令飞行', 18: '空中 RTK 收敛模式', 19: '机场选址中', 20: 'POI 环绕', 21: '进离场航线飞行过程中',
}
export const ARM_ALLOWED_MODE_CODES: ReadonlySet<number> = new Set([16, 17])
export const OSD_MAX_AGE_MS = 2_000
export const MIN_ARM_BATTERY_PERCENT = 30
export const BATTERY_MARGIN_PERCENT = 10
export const STICK_NOT_SIGNED_OFF = '真机杆量未签核'
// state 字段（控制源、低电阈值、固件）与 hms 事件均为变化推送，不定频：只要求在本次连接（当前 epoch）内收到过。
export const STATE_FIELD_HINT = '需要设备在本次连接内上报过该字段'
export const HMS_NOT_RECEIVED = '本次连接尚未收到 HMS 告警列表'
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i

// DJI_STUDIO_DRC_STICK_SIGNOFF=<机型>:<固件版本>[,<机型>:<固件版本>…]；机型为拓扑的 domain-type-subtype。
export const parseStickSignoff = (raw: string | undefined): ReadonlySet<string> =>
  new Set((raw ?? '').split(',').map(item => item.trim()).filter(item => /^\d+-\d+-\d+:[\w.-]{1,64}$/.test(item)))

// 控制源只能确认「在某个云端，且抢权后未变化」：A/B 为遥控器，云端为自生成的 UUID。
export const isCloudControlSource = (value: string): boolean => value !== 'A' && value !== 'B' && UUID.test(value)

export interface ArmGateInput {
  now: number
  epoch: number
  view: AircraftView
  signoff: ReadonlySet<string>
  controlSourceBaseline?: string
}

const current = <T>(stamp: Stamped<T> | undefined, epoch: number): stamp is Stamped<T> => stamp?.epoch === epoch

// 返回拒绝原因（中文）；全部满足返回 undefined。数据缺失、旧 epoch 或 OSD 超过 2 s 一律拒绝。
export const armGateDenial = ({ now, epoch, view, signoff, controlSourceBaseline }: ArmGateInput): string | undefined => {
  if (!signoff.size) return STICK_NOT_SIGNED_OFF
  if (!view.aircraftSn) return '未识别机场下的飞行器'
  if (view.declaredAircraftSn && view.declaredAircraftSn !== view.aircraftSn) return '档案与拓扑中的飞行器不一致'
  const { modeCode, capacity } = view
  if (!current(modeCode, epoch) || !current(capacity, epoch) || now - Math.min(modeCode.at, capacity.at) > OSD_MAX_AGE_MS) {
    return '飞行器 OSD 缺失或已超过 2 秒未更新'
  }
  if (!ARM_ALLOWED_MODE_CODES.has(modeCode.value)) {
    return `飞行器状态为「${MODE_CODE_LABELS[modeCode.value] ?? `未知 ${modeCode.value}`}」，只允许在虚拟摇杆或指令飞行状态解锁`
  }
  if (capacity.value < 0 || capacity.value > 100) return '飞行器电量数据无效'
  if (!current(view.lowThreshold, epoch) || !current(view.seriousThreshold, epoch)) return `缺少飞行器低电量告警阈值（${STATE_FIELD_HINT}）`
  if (capacity.value <= view.seriousThreshold.value) return '飞行器处于严重低电量'
  const limit = Math.max(MIN_ARM_BATTERY_PERCENT, view.lowThreshold.value + BATTERY_MARGIN_PERCENT)
  if (capacity.value <= limit) return `飞行器电量 ${capacity.value}% 不高于 ${limit}%`
  if (!current(view.hmsBlocking, epoch)) return HMS_NOT_RECEIVED
  if (view.hmsBlocking.value) return '飞行器存在提醒或警告级 HMS'
  if (!controlSourceBaseline) return `抢权后尚未收到云端控制源（${STATE_FIELD_HINT}）`
  if (!current(view.controlSource, epoch) || view.controlSource.value !== controlSourceBaseline) return '控制源已变化'
  if (!current(view.model, epoch) || !current(view.firmware, epoch)) {
    return `${STICK_NOT_SIGNED_OFF}：本次连接尚未收到飞行器拓扑或固件版本（${STATE_FIELD_HINT}）`
  }
  if (!signoff.has(`${view.model.value}:${view.firmware.value}`)) return STICK_NOT_SIGNED_OFF
  return undefined
}
