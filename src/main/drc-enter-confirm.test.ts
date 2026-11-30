import { describe, expect, it } from 'vitest'
import type { ConnectionProfile, DrcPrepareEnterRequest } from '../shared/contracts'
import { AUTHORITY_NOTICE, DrcEnterConfirmations, resolveDrcEnter } from './drc-enter-confirm'

const SECRET = 'prepare-secret-fixture'
const profile = (id: string, patch: Partial<ConnectionProfile> = {}): ConnectionProfile => ({
  id, name: `${id}-name`, protocol: 'mqtts', host: 'broker.example', port: 8883, path: '', clientId: `${id}-client`, username: 'dock-user',
  password: SECRET, mqttVersion: '3.1.1', clean: true, keepalive: 60, connectTimeout: 10, reconnectPeriod: 3, rejectUnauthorized: true,
  caPath: '', certPath: '', keyPath: '', devices: [], subscriptions: [], createdAt: 1, updatedAt: 1, ...patch,
})
const dock = { id: 'd1', sn: 'DOCK-1', name: 'Dock', type: 'dock' as const, enabled: true, dockModel: 'dock2' as const }
const profiles = [profile('control', { devices: [dock] }), profile('broker')]
const request: DrcPrepareEnterRequest = { profileId: 'control', gatewaySn: 'DOCK-1', brokerProfileId: 'broker', osdFrequency: 10, hsiFrequency: 2 }

const setup = () => {
  let now = 0
  const confirmations = new DrcEnterConfirmations(() => now)
  const resolved = resolveDrcEnter(profiles, request)
  if (typeof resolved === 'string') throw new Error(resolved)
  const issued = confirmations.issue(resolved, 7, 3)
  const check = { profiles, epoch: 7, senderId: 3, foreground: true }
  return { confirmations, issued, check, advance: (ms: number) => { now += ms } }
}

describe('DRC enter confirmation', () => {
  it('summarises the target without password, username or client ids', () => {
    const resolved = resolveDrcEnter(profiles, request)
    if (typeof resolved === 'string') throw new Error(resolved)
    expect(resolved.summary).toEqual({
      gatewaySn: 'DOCK-1', profileName: 'control-name', brokerName: 'broker-name', brokerAddress: 'broker.example:8883',
      enableTls: true, osdFrequency: 10, hsiFrequency: 2, notice: AUTHORITY_NOTICE,
    })
    expect(AUTHORITY_NOTICE).toContain('将先获取飞行控制权')
    const text = JSON.stringify(resolved.summary)
    for (const hidden of [SECRET, 'dock-user', 'broker-client', 'control-client']) expect(text).not.toContain(hidden)
  })

  it('rejects ws/wss brokers, unknown targets and non-Dock 2/3 docks', () => {
    expect(resolveDrcEnter([profiles[0], profile('broker', { protocol: 'wss' })], request)).toBe('只支持 TCP 或 TLS 的 MQTT')
    expect(resolveDrcEnter(profiles, { ...request, gatewaySn: 'DOCK-9' })).toBe('未找到保存的机场或 Broker')
    expect(resolveDrcEnter([profile('control', { devices: [{ ...dock, dockModel: 's24m4' }] }), profiles[1]], request))
      .toBe('真实 DRC 仅支持已保存的 DJI Dock 2 / Dock 3')
    expect(resolveDrcEnter([profile('control', { devices: [{ ...dock, enabled: false }] }), profiles[1]], request))
      .toBe('未找到保存的机场或 Broker')
  })

  it('accepts a confirm ID exactly once', () => {
    const { confirmations, issued, check } = setup()
    expect(issued.expiresInMs).toBe(30_000)
    expect(confirmations.take(issued.confirmId, check)).toMatchObject({ request, dockModel: 'dock2' })
    expect(confirmations.take(issued.confirmId, check)).toBe('进入确认已失效，请重新准备')
  })

  it('expires at 30 s and invalidates on any wrong ID', () => {
    const early = setup()
    early.advance(29_999)
    expect(typeof early.confirmations.take(early.issued.confirmId, early.check)).toBe('object')
    const late = setup()
    late.advance(30_000)
    expect(late.confirmations.take(late.issued.confirmId, late.check)).toBe('进入确认已过期，请重新准备')
    const guessed = setup()
    expect(guessed.confirmations.take(crypto.randomUUID(), guessed.check)).toBe('进入确认已失效，请重新准备')
    expect(guessed.confirmations.take(guessed.issued.confirmId, guessed.check)).toBe('进入确认已失效，请重新准备')
  })

  it.each([
    ['epoch changed', { epoch: 8 }, '控制连接已变化，请重新准备'],
    ['control disconnected', { epoch: undefined }, '控制连接已变化，请重新准备'],
    ['window lost focus', { foreground: false }, '窗口不在前台'],
    ['another sender', { senderId: 4 }, '窗口不在前台'],
    ['dock removed', { profiles: [profile('control'), profiles[1]] }, '未找到保存的机场或 Broker'],
    ['dock model changed', { profiles: [profile('control', { devices: [{ ...dock, dockModel: 'dock3' }] }), profiles[1]] }, '机场或连接配置已变化，请重新准备'],
    ['broker edited', { profiles: [profiles[0], profile('broker', { updatedAt: 2 })] }, '机场或连接配置已变化，请重新准备'],
  ] as const)('rejects the confirmation when the %s', (_name, patch, error) => {
    const { confirmations, issued, check } = setup()
    expect(confirmations.take(issued.confirmId, { ...check, ...patch })).toBe(error)
    expect(confirmations.take(issued.confirmId, check)).toBe('进入确认已失效，请重新准备')
  })
})
