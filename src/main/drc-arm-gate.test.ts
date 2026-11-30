import { describe, expect, it } from 'vitest'
import type { AircraftView } from './drc-aircraft-state'
import { ARM_ALLOWED_MODE_CODES, armGateDenial, HMS_NOT_RECEIVED, isCloudControlSource, MODE_CODE_LABELS, parseStickSignoff, STATE_FIELD_HINT, STICK_NOT_SIGNED_OFF } from './drc-arm-gate'

const NOW = 10_000
const EPOCH = 3
const CLOUD = '6a7bfe89-c386-4043-b600-b518e10096cc'
const s = <T>(value: T, at = NOW, epoch = EPOCH) => ({ value, at, epoch })
const view = (patch: Partial<AircraftView> = {}): AircraftView => ({
  aircraftSn: 'AIR-1', model: s('0-91-1'), firmware: s('10.01.0001'), modeCode: s(17), capacity: s(80),
  lowThreshold: s(20), seriousThreshold: s(10), controlSource: s(CLOUD), hmsBlocking: s(false), ...patch,
})
const signoff = parseStickSignoff('0-91-1:10.01.0001')
const deny = (patch: Partial<AircraftView> = {}, extra: Partial<Parameters<typeof armGateDenial>[0]> = {}) =>
  armGateDenial({ now: NOW, epoch: EPOCH, view: view(patch), signoff, controlSourceBaseline: CLOUD, ...extra })

describe('DRC arm gate', () => {
  it('allows only virtual stick (16) and command flight (17)', () => {
    expect([...ARM_ALLOWED_MODE_CODES].sort((a, b) => a - b)).toEqual([16, 17])
    expect(deny({ modeCode: s(16) })).toBeUndefined()
    expect(deny({ modeCode: s(17) })).toBeUndefined()
  })

  it.each(Object.keys(MODE_CODE_LABELS).map(Number).filter(code => code !== 16 && code !== 17))('rejects mode_code %i', (code) => {
    expect(deny({ modeCode: s(code) })).toContain(MODE_CODE_LABELS[code])
  })

  it('rejects manual flight (3) and unknown mode codes', () => {
    expect(deny({ modeCode: s(3) })).toContain('手动飞行')
    expect(deny({ modeCode: s(99) })).toContain('未知 99')
  })

  it('rejects battery at or below max(30%, low threshold + 10%) and serious low battery', () => {
    expect(deny({ capacity: s(30) })).toBe('飞行器电量 30% 不高于 30%')
    expect(deny({ capacity: s(31) })).toBeUndefined()
    expect(deny({ capacity: s(35), lowThreshold: s(25) })).toBe('飞行器电量 35% 不高于 35%')
    expect(deny({ capacity: s(36), lowThreshold: s(25) })).toBeUndefined()
    expect(deny({ capacity: s(40), seriousThreshold: s(45) })).toBe('飞行器处于严重低电量')
    expect(deny({ capacity: s(32767) })).toBe('飞行器电量数据无效')
    expect(deny({ lowThreshold: undefined })).toBe(`缺少飞行器低电量告警阈值（${STATE_FIELD_HINT}）`)
    expect(deny({ seriousThreshold: s(10, NOW, 2) })).toBe(`缺少飞行器低电量告警阈值（${STATE_FIELD_HINT}）`)
    expect(STATE_FIELD_HINT).toBe('需要设备在本次连接内上报过该字段')
  })

  it('rejects OSD older than 2 s, from an old epoch or missing', () => {
    expect(deny({ modeCode: s(17, NOW - 2_000) })).toBeUndefined()
    expect(deny({ modeCode: s(17, NOW - 2_001) })).toBe('飞行器 OSD 缺失或已超过 2 秒未更新')
    expect(deny({ capacity: s(80, NOW - 2_001) })).toBe('飞行器 OSD 缺失或已超过 2 秒未更新')
    expect(deny({ modeCode: s(17, NOW, 2) })).toBe('飞行器 OSD 缺失或已超过 2 秒未更新')
    expect(deny({ capacity: undefined })).toBe('飞行器 OSD 缺失或已超过 2 秒未更新')
  })

  it('requires an HMS list received in this connection and rejects caution or warning HMS', () => {
    expect(HMS_NOT_RECEIVED).toBe('本次连接尚未收到 HMS 告警列表')
    expect(deny({ hmsBlocking: undefined })).toBe(HMS_NOT_RECEIVED)
    expect(deny({ hmsBlocking: s(false) })).toBeUndefined()
    expect(deny({ hmsBlocking: s(true) })).toBe('飞行器存在提醒或警告级 HMS')
    expect(deny({ hmsBlocking: s(false, NOW, 2) })).toBe(HMS_NOT_RECEIVED)
    expect(deny({ hmsBlocking: s(true, NOW, 2) })).toBe(HMS_NOT_RECEIVED)
  })

  it('requires the post-grab cloud control source to stay unchanged', () => {
    expect(deny({}, { controlSourceBaseline: undefined })).toBe(`抢权后尚未收到云端控制源（${STATE_FIELD_HINT}）`)
    expect(deny({ controlSource: s('A') })).toBe('控制源已变化')
    expect(deny({ controlSource: s('7a7bfe89-c386-4043-b600-b518e10096cc') })).toBe('控制源已变化')
    expect(deny({ controlSource: s(CLOUD, NOW, 2) })).toBe('控制源已变化')
    expect(isCloudControlSource(CLOUD)).toBe(true)
    for (const value of ['A', 'B', 'cloud', '6a7bfe89c3864043b600b518e10096cc']) expect(isCloudControlSource(value)).toBe(false)
  })

  it('refuses real stick control unless the aircraft model and firmware are signed off', () => {
    expect(deny({}, { signoff: new Set() })).toBe(STICK_NOT_SIGNED_OFF)
    expect(STICK_NOT_SIGNED_OFF).toBe('真机杆量未签核')
    expect(deny({ firmware: s('10.01.0002') })).toBe(STICK_NOT_SIGNED_OFF)
    expect(deny({ model: s('0-100-1') })).toBe(STICK_NOT_SIGNED_OFF)
    const missing = `${STICK_NOT_SIGNED_OFF}：本次连接尚未收到飞行器拓扑或固件版本（${STATE_FIELD_HINT}）`
    expect(deny({ firmware: undefined })).toBe(missing)
    expect(deny({ model: s('0-91-1', NOW, 2) })).toBe(missing)
    const list = parseStickSignoff(' 0-91-1:10.01.0001 , 0-100-1:11.00.0005,bad, 0-91-1 ')
    expect([...list]).toEqual(['0-91-1:10.01.0001', '0-100-1:11.00.0005'])
    expect(parseStickSignoff(undefined).size).toBe(0)
  })

  it('rejects an unidentified aircraft or one that contradicts the trusted profile', () => {
    expect(deny({ aircraftSn: undefined })).toBe('未识别机场下的飞行器')
    expect(deny({ declaredAircraftSn: 'AIR-2' })).toBe('档案与拓扑中的飞行器不一致')
    expect(deny({ declaredAircraftSn: 'AIR-1' })).toBeUndefined()
  })
})
