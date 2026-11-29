import { describe, expect, it } from 'vitest'
import type { AircraftView } from './drc-aircraft-state'
import { parseStickSignoff } from './drc-arm-gate'
import {
  distanceMeters, FLYTO_COMMANDER_HEIGHT_MISSING, FLYTO_LIMITS_MISSING, FLYTO_NOT_SIGNED_OFF, flyToStartDenial, flyToStopDenial, flyToUpdateDenial, normalizeTarget, parseFlyToLimits,
} from './fly-to-target'

const NOW = 50_000
const s = <T>(value: T, at = NOW, epoch = 2) => ({ value, at, epoch })
const DOCK = { latitude: 22.5, longitude: 113.9 }
const view = (patch: Partial<AircraftView> = {}): AircraftView => ({
  aircraftSn: 'AIR-1', model: s('0-91-1'), firmware: s('10.01.0001'), modeCode: s(3),
  position: s({ ...DOCK, height: 80 }), dockPosition: s(DOCK), commanderHeight: s(80), ...patch,
})
const limits = parseFlyToLimits('5:300:40:150')
const ctx = (patch: Partial<AircraftView> = {}, extra = {}) => ({
  now: NOW, epoch: 2, view: view(patch), limits, signoff: parseStickSignoff('0-91-1:10.01.0001'), drcActive: false, ...extra,
})
const target = { latitude: 22.501, longitude: 113.9, height: 100 }

describe('FlyTo limits and target normalisation', () => {
  it('requires all four site limits within the official ranges', () => {
    expect(limits).toEqual({ maxSpeed: 5, radius: 300, minHeight: 40, maxHeight: 150 })
    for (const raw of [undefined, '', '5:300:40', '0:300:40:150', '16:300:40:150', '5.5:300:40:150', '5:0:40:150',
      '5:300:1:150', '5:300:40:10001', '5:300:150:40', 'a:b:c:d']) expect(parseFlyToLimits(raw)).toBeUndefined()
  })

  it('rounds latitude/longitude to 6 decimals and height to 0.1 m, matching what the confirmation shows', () => {
    expect(normalizeTarget({ latitude: 22.12345678, longitude: -113.9876543, height: 100.04 }))
      .toEqual({ latitude: 22.123457, longitude: -113.987654, height: 100 })
    expect(distanceMeters(DOCK, { latitude: 22.501, longitude: 113.9 })).toBeCloseTo(111.2, 0)
  })
})

describe('FlyTo start preconditions', () => {
  it('allows a start only from airborne manual flight with fresh OSD', () => {
    expect(flyToStartDenial(ctx(), target, 5)).toBeUndefined()
    expect(flyToStartDenial(ctx({ modeCode: s(0) }), target, 5)).toContain('「待机」')
    for (const code of [4, 5, 9, 10, 16, 17]) expect(flyToStartDenial(ctx({ modeCode: s(code) }), target, 5)).toContain('只允许在空中「手动飞行」状态发起')
    expect(flyToStartDenial(ctx({ position: s({ ...DOCK, height: 80 }, NOW - 2_001) }), target, 5)).toContain('超过 2 秒')
    expect(flyToStartDenial(ctx({ modeCode: s(3, NOW, 1) }), target, 5)).toContain('超过 2 秒')
  })

  it('is mutually exclusive with DRC sessions and other tasks', () => {
    expect(flyToStartDenial(ctx({}, { drcActive: true }), target, 5)).toBe('同机场存在 DRC 会话，退出并确认后才能指点飞行')
    expect(flyToStartDenial(ctx({}, { externalTask: '一键起飞进行中' }), target, 5)).toBe('一键起飞进行中')
  })

  it('enforces height, speed and dock radius boundaries', () => {
    expect(flyToStartDenial(ctx(), { ...target, height: 40 }, 5)).toBeUndefined()
    expect(flyToStartDenial(ctx(), { ...target, height: 150 }, 5)).toBeUndefined()
    expect(flyToStartDenial(ctx(), { ...target, height: 39.9 }, 5)).toContain('40–150 m')
    expect(flyToStartDenial(ctx(), { ...target, height: 150.1 }, 5)).toContain('WGS84 椭球高')
    expect(flyToStartDenial(ctx(), target, 1)).toBeUndefined()
    for (const speed of [0, 6, 2.5, -1]) expect(flyToStartDenial(ctx(), target, speed)).toBe('速度须为 1 到 5 m/s 的整数')
    expect(flyToStartDenial(ctx(), { ...target, latitude: 22.503 }, 5)).toContain('超出 300 m 区域边界')
    expect(flyToStartDenial(ctx({ dockPosition: s(DOCK, NOW, 1) }), target, 5)).toBe('本次连接尚未收到机场位置，无法核对区域边界')
  })

  it('is unreachable without the FlyTo sign-off or the site limits', () => {
    expect(flyToStartDenial(ctx({}, { signoff: new Set() }), target, 5)).toBe(FLYTO_NOT_SIGNED_OFF)
    expect(flyToStartDenial(ctx({}, { signoff: parseStickSignoff('0-91-1:10.01.0002') }), target, 5)).toBe(FLYTO_NOT_SIGNED_OFF)
    expect(flyToStartDenial(ctx({ firmware: undefined }), target, 5)).toContain('需要设备在本次连接内上报过该字段')
    expect(flyToStartDenial(ctx({}, { limits: undefined }), target, 5)).toBe(FLYTO_LIMITS_MISSING)
  })

  it('rejects an unidentified aircraft or one that contradicts the trusted profile', () => {
    expect(flyToStartDenial(ctx({ aircraftSn: undefined }), target, 5)).toBe('未识别机场下的飞行器')
    expect(flyToStartDenial(ctx({ declaredAircraftSn: 'AIR-2' }), target, 5)).toBe('档案与拓扑中的飞行器不一致')
  })
})

describe('FlyTo commander_flight_height requirement', () => {
  it('rejects start and update until commander_flight_height is reported in this connection', () => {
    expect(FLYTO_COMMANDER_HEIGHT_MISSING).toBe('需要设备在本次连接内上报 commander_flight_height')
    expect(flyToStartDenial(ctx({ commanderHeight: undefined }), target, 5)).toBe(FLYTO_COMMANDER_HEIGHT_MISSING)
    expect(flyToStartDenial(ctx({ commanderHeight: s(80, NOW, 1) }), target, 5)).toBe(FLYTO_COMMANDER_HEIGHT_MISSING)
    expect(flyToStartDenial(ctx({ commanderHeight: s(80) }), target, 5)).toBeUndefined()
    expect(flyToUpdateDenial(ctx({ modeCode: s(17), commanderHeight: undefined }), target, 5)).toBe(FLYTO_COMMANDER_HEIGHT_MISSING)
    expect(flyToUpdateDenial(ctx({ modeCode: s(17) }), target, 5)).toBeUndefined()
  })

  it('marks the manual-flight start rule as unverified', () => {
    expect(flyToStartDenial(ctx({ modeCode: s(17) }), target, 5)).toContain('未核实，需台架确认一键起飞后的飞行模式')
  })
})

describe('FlyTo update and stop preconditions', () => {
  it('only updates or stops while the aircraft is in command flight', () => {
    expect(flyToUpdateDenial(ctx({ modeCode: s(17) }), target, 5)).toBeUndefined()
    expect(flyToUpdateDenial(ctx(), target, 5)).toContain('只允许在「指令飞行」状态更新')
    expect(flyToUpdateDenial(ctx({ modeCode: s(17) }), { ...target, height: 10 }, 5)).toContain('40–150 m')
    expect(flyToStopDenial(ctx({ modeCode: s(17) }))).toBeUndefined()
    expect(flyToStopDenial(ctx())).toContain('不在「指令飞行」状态，不能结束')
    expect(flyToStopDenial(ctx({ modeCode: s(17, NOW - 2_001) }))).toContain('超过 2 秒')
    // 结束本工具任务不受签核、场地限值与外部任务互斥阻挡。
    expect(flyToStopDenial(ctx({ modeCode: s(17), commanderHeight: undefined }, { signoff: new Set(), limits: undefined, externalTask: '一键起飞进行中' }))).toBeUndefined()
  })
})
