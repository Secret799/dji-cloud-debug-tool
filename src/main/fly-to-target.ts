import type { FlyToTarget } from '../shared/contracts'
import type { AircraftView, Stamped } from './drc-aircraft-state'
import { MODE_CODE_LABELS, OSD_MAX_AGE_MS } from './drc-arm-gate'

// 指点飞行（FlyTo）纯判定。官方字段：points 仅 1 个点，纬度 [-90,90]、经度 [-180,180]、6 位小数；
// height 为 WGS84 椭球高 [2,10000]、步长 0.1 m；fly_to_point 的 max_speed 0–15、update 为 1–15，本工具要求为正。
export const FLYTO_NOT_SIGNED_OFF = '指点飞行未签核'
export const FLYTO_COMMANDER_HEIGHT_MISSING = '需要设备在本次连接内上报 commander_flight_height'
export const FLYTO_START_MODE_UNVERIFIED = '未核实，需台架确认一键起飞后的飞行模式'
export const FLYTO_LIMITS_MISSING = '指点飞行场地限值未配置（DJI_STUDIO_FLYTO_LIMITS=<最大速度>:<距机场半径>:<最低椭球高>:<最高椭球高>）'
// 未核实，需台架复核：只在「手动飞行」(3) 发起，避免覆盖正在进行的一键起飞或他方指点飞行（17）。
export const FLYTO_START_MODE_CODES: ReadonlySet<number> = new Set([3])
// 更新与结束只在「指令飞行」(17) 进行，且只针对本工具的任务。
export const FLYTO_ACTIVE_MODE_CODE = 17

export interface FlyToLimits { maxSpeed: number; radius: number; minHeight: number; maxHeight: number }

// 例：5:300:40:150 → 最大 5 m/s、距机场 300 m 内、椭球高 40–150 m。任一项缺失或越出官方范围即视为未配置。
export const parseFlyToLimits = (raw: string | undefined): FlyToLimits | undefined => {
  const parts = (raw ?? '').split(':').map(part => Number(part.trim()))
  if (parts.length !== 4 || !parts.every(Number.isFinite)) return undefined
  const [maxSpeed, radius, minHeight, maxHeight] = parts
  if (!Number.isInteger(maxSpeed) || maxSpeed < 1 || maxSpeed > 15 || radius <= 0 || radius > 100_000
    || minHeight < 2 || maxHeight > 10_000 || minHeight >= maxHeight) return undefined
  return { maxSpeed, radius, minHeight, maxHeight }
}

// 下发值与确认框回显值一致：经纬度保留 6 位小数，高度保留 0.1 m。
export const normalizeTarget = (target: FlyToTarget): FlyToTarget => ({
  latitude: Number(target.latitude.toFixed(6)),
  longitude: Number(target.longitude.toFixed(6)),
  height: Number(target.height.toFixed(1)),
})

export const distanceMeters = (a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number => {
  const rad = Math.PI / 180
  const dLat = (b.latitude - a.latitude) * rad
  const dLon = (b.longitude - a.longitude) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2
  return 2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(h)))
}

export interface FlyToContext {
  now: number
  epoch: number
  view: AircraftView
  limits?: FlyToLimits
  signoff: ReadonlySet<string>
  drcActive: boolean
  externalTask?: string
}

const current = <T>(stamp: Stamped<T> | undefined, epoch: number): stamp is Stamped<T> => stamp?.epoch === epoch
const fresh = <T>(stamp: Stamped<T> | undefined, epoch: number, now: number): stamp is Stamped<T> =>
  current(stamp, epoch) && now - stamp.at <= OSD_MAX_AGE_MS
const modeLabel = (code: number) => MODE_CODE_LABELS[code] ?? `未知 ${code}`

// 设备、签核与互斥条件；mode 为允许的 mode_code 集合。
const commonDenial = (ctx: FlyToContext, modes: ReadonlySet<number>, action: string): string | undefined => {
  const { view, epoch, now } = ctx
  if (!ctx.signoff.size) return FLYTO_NOT_SIGNED_OFF
  if (!ctx.limits) return FLYTO_LIMITS_MISSING
  if (ctx.drcActive) return '同机场存在 DRC 会话，退出并确认后才能指点飞行'
  if (ctx.externalTask) return ctx.externalTask
  if (!view.aircraftSn) return '未识别机场下的飞行器'
  if (view.declaredAircraftSn && view.declaredAircraftSn !== view.aircraftSn) return '档案与拓扑中的飞行器不一致'
  if (!fresh(view.modeCode, epoch, now) || !fresh(view.position, epoch, now)) return '飞行器 OSD（状态或位置）缺失或已超过 2 秒未更新'
  if (!modes.has(view.modeCode.value)) return `飞行器状态为「${modeLabel(view.modeCode.value)}」，不能${action}`
  if (!current(view.model, epoch) || !current(view.firmware, epoch)) {
    return `${FLYTO_NOT_SIGNED_OFF}：本次连接尚未收到飞行器拓扑或固件版本（需要设备在本次连接内上报过该字段）`
  }
  if (!ctx.signoff.has(`${view.model.value}:${view.firmware.value}`)) return FLYTO_NOT_SIGNED_OFF
  return undefined
}

// 目标点：椭球高窗口、速度上限与距机场半径（区域边界），全部取场地限值。
// 飞行器会先爬升到全局生效的 commander_flight_height；本次连接内未上报时爬升高度不可预知，拒绝发起与更新。
const targetDenial = (ctx: FlyToContext, target: FlyToTarget, maxSpeed: number): string | undefined => {
  const limits = ctx.limits!
  if (!current(ctx.view.commanderHeight, ctx.epoch)) return FLYTO_COMMANDER_HEIGHT_MISSING
  if (!Number.isInteger(maxSpeed) || maxSpeed < 1 || maxSpeed > limits.maxSpeed) return `速度须为 1 到 ${limits.maxSpeed} m/s 的整数`
  if (target.height < limits.minHeight || target.height > limits.maxHeight) {
    return `目标椭球高须在 ${limits.minHeight}–${limits.maxHeight} m（WGS84 椭球高，不是海拔或相对高度）`
  }
  if (!current(ctx.view.dockPosition, ctx.epoch)) return '本次连接尚未收到机场位置，无法核对区域边界'
  const radius = distanceMeters(ctx.view.dockPosition.value, target)
  if (radius > limits.radius) return `目标距机场 ${radius.toFixed(0)} m，超出 ${limits.radius} m 区域边界`
  return undefined
}

export const flyToStartDenial = (ctx: FlyToContext, target: FlyToTarget, maxSpeed: number): string | undefined =>
  commonDenial(ctx, FLYTO_START_MODE_CODES, `发起指点飞行，只允许在空中「手动飞行」状态发起（${FLYTO_START_MODE_UNVERIFIED}）`)
    ?? targetDenial(ctx, target, maxSpeed)

export const flyToUpdateDenial = (ctx: FlyToContext, target: FlyToTarget, maxSpeed: number): string | undefined =>
  commonDenial(ctx, new Set([FLYTO_ACTIVE_MODE_CODE]), '更新目标点，只允许在「指令飞行」状态更新') ?? targetDenial(ctx, target, maxSpeed)

// 一键结束只复查飞行器身份与指令飞行状态：签核、场地限值与外部任务互斥都不应阻止结束本工具自己的任务。
export const flyToStopDenial = (ctx: Pick<FlyToContext, 'now' | 'epoch' | 'view'>): string | undefined => {
  const { view, epoch, now } = ctx
  if (!view.aircraftSn) return '未识别机场下的飞行器'
  if (view.declaredAircraftSn && view.declaredAircraftSn !== view.aircraftSn) return '档案与拓扑中的飞行器不一致'
  if (!fresh(view.modeCode, epoch, now)) return '飞行器 OSD 缺失或已超过 2 秒未更新，不能确认可结束'
  if (view.modeCode.value !== FLYTO_ACTIVE_MODE_CODE) return `飞行器状态为「${modeLabel(view.modeCode.value)}」，不在「指令飞行」状态，不能结束`
  return undefined
}
