import { describe, expect, it } from 'vitest'
import type { FlyToTaskSnapshot } from '../../../shared/contracts'
import { EMPTY_FLYTO_FORM, flyToStatusView, flyToStopBlocker, formWithDraft, MAP_PICK_NOT_WGS84, mapPickDraft, parseFlyToForm } from './fly-to'

const task = (patch: Partial<FlyToTaskSnapshot> = {}): FlyToTaskSnapshot => ({
  id: 't', profileId: 'p', gatewaySn: 'DOCK-1', status: 'progress', target: { latitude: 1, longitude: 2, height: 100 }, maxSpeed: 5, ...patch,
})

describe('FlyTo map draft', () => {
  it('accepts only WGS84 basemap picks and never converts GCJ/BD coordinates back', () => {
    expect(mapPickDraft({ latitude: 22.12345678, longitude: 113.98765432 }, 'wgs84')).toEqual({ draft: { latitude: 22.123457, longitude: 113.987654 } })
    expect(mapPickDraft({ latitude: 22.1, longitude: 113.9 }, 'gcj02')).toEqual({ error: MAP_PICK_NOT_WGS84 })
    expect(mapPickDraft({ latitude: 22.1, longitude: 113.9 }, 'bd09')).toEqual({ error: MAP_PICK_NOT_WGS84 })
    expect(mapPickDraft(undefined, 'wgs84')).toEqual({ error: '未点中地球表面' })
  })

  it('fills only latitude and longitude from a draft, keeping the ellipsoid height for the operator to enter', () => {
    const form = formWithDraft({ ...EMPTY_FLYTO_FORM, maxSpeed: '3' }, { latitude: 22.5, longitude: 113.9 })
    expect(form).toEqual({ latitude: '22.500000', longitude: '113.900000', height: '', maxSpeed: '3' })
    expect(parseFlyToForm(form)).toEqual({ error: '请填写目标 WGS84 椭球高' })
  })
})

describe('FlyTo form parsing', () => {
  it('parses plain decimals and integer speed, rejecting empty, exponent or fractional speed input', () => {
    expect(parseFlyToForm({ latitude: '22.5', longitude: '-113.9', height: '100.5', maxSpeed: '5' }))
      .toEqual({ target: { latitude: 22.5, longitude: -113.9, height: 100.5 }, maxSpeed: 5 })
    expect(parseFlyToForm({ latitude: '', longitude: '1', height: '1', maxSpeed: '1' })).toEqual({ error: '请填写纬度与经度（WGS84）' })
    expect(parseFlyToForm({ latitude: '1e2', longitude: '1', height: '1', maxSpeed: '1' })).toEqual({ error: '请填写纬度与经度（WGS84）' })
    expect(parseFlyToForm({ latitude: '1', longitude: '1', height: '1', maxSpeed: '2.5' })).toEqual({ error: '最大速度须为整数 m/s' })
  })
})

describe('FlyTo task status view', () => {
  it('offers update only while in progress, stop until terminal, and release for terminal or unknown tasks', () => {
    expect(flyToStatusView(task())).toMatchObject({ label: '执行中', canAmend: true, canRelease: false })
    expect(flyToStatusView(task({ status: 'accepted' }))).toMatchObject({ canAmend: false, canRelease: false })
    expect(flyToStatusView(task({ status: 'sending' }))).toMatchObject({ canAmend: false })
    expect(flyToStatusView(task({ status: 'unknown' }))).toMatchObject({
      label: '状态未知', canAmend: false, canRelease: true, notes: ['不会自动结束；飞行器离开指令飞行状态后可解除跟踪'],
    })
    for (const status of ['ok', 'failed', 'cancel', 'rejected'] as const) {
      expect(flyToStatusView(task({ status }))).toMatchObject({ terminal: true, canAmend: false, canRelease: true })
    }
    expect(flyToStatusView(task({ stopRequested: true })).notes).toEqual(['已请求结束，等待进度确认'])
    expect(flyToStatusView(task({ stopPending: true })).notes).toEqual(['结束指令已下发，等待回执'])
  })

  it('explains why the one-click stop is unavailable instead of hiding it', () => {
    expect(flyToStopBlocker(task())).toBeUndefined()
    expect(flyToStopBlocker(task({ status: 'unknown' }))).toBeUndefined()
    expect(flyToStopBlocker(task({ status: 'sending' }))).toBe('等待 fly_to_point 回执后才能结束')
    expect(flyToStopBlocker(task({ stopPending: true }))).toBe('结束指令正在等待回执，不会重复下发')
    for (const status of ['ok', 'failed', 'cancel', 'rejected'] as const) expect(flyToStopBlocker(task({ status }))).toBe('该指点飞行任务已结束')
  })
})
