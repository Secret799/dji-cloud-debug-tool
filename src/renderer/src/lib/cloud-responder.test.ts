import { describe, expect, it, vi } from 'vitest'
import type { MqttMessageRecord } from '../../../shared/contracts'
import {
  buildCloudResponderAction,
  createResponderSessionKey,
  parseResponderTemplateDraft,
  registerResponderSession,
  responderSessionsAfterConnectionStatus,
  validateResponderTemplate,
  loadResponderTemplates,
  reportResponderPublish,
} from './cloud-responder'

const incoming = (topic: string, payload: unknown): MqttMessageRecord => ({
  id: 'message-1',
  profileId: 'profile-1',
  direction: 'in',
  topic,
  payload: JSON.stringify(payload),
  qos: 1,
  retain: false,
  timestamp: 1,
  size: 1,
})

describe('cloud responder', () => {
  it('builds a status reply envelope without changing request identity', () => {
    const action = buildCloudResponderAction(incoming('sys/product/DOCK-1/status', {
      tid: 'tid-1', bid: 'bid-1', method: 'update_topo', need_reply: 1, data: {},
    }), { enabled: true, timestamp: 1_000 })

    expect(action).toMatchObject({ kind: 'publish', topic: 'sys/product/DOCK-1/status_reply' })
    expect(JSON.parse((action as { payload: string }).payload)).toEqual({
      tid: 'tid-1', bid: 'bid-1', method: 'update_topo', timestamp: 1_000,
      data: { result: 0 },
    })
  })

  it('uses request templates for requests_reply and keeps SuperDock eligible', () => {
    const action = buildCloudResponderAction(incoming('thing/product/SUPER-1/requests', {
      tid: 'tid-2', bid: 'bid-2', method: 'flight_areas_get', need_reply: 1, data: {},
    }), { enabled: true, provider: 'superdock' })

    expect(action).toMatchObject({
      kind: 'publish',
      topic: 'thing/product/SUPER-1/requests_reply',
    })
    expect(JSON.parse((action as { payload: string }).payload).data).toEqual({ result: 0, output: {} })
  })

  it('only replies to initiated sessions while automatic replies are disabled', () => {
    const sessions = registerResponderSession(new Set(), 'DOCK-1', {
      method: 'ota_create', bid: 'bid-ota',
    })
    const action = buildCloudResponderAction(incoming('thing/product/DOCK-1/events', {
      tid: 'tid-3', bid: 'bid-ota', method: 'ota_progress', need_reply: 1, data: {},
    }), { enabled: false, initiatedSessions: sessions })

    expect(action).toMatchObject({ kind: 'publish', topic: 'thing/product/DOCK-1/events_reply' })
    expect(buildCloudResponderAction(incoming('thing/product/DOCK-1/events', {
      tid: 'tid-4', bid: 'other', method: 'ota_progress', need_reply: 1, data: {},
    }), { enabled: false, initiatedSessions: sessions })).toBeUndefined()
  })

  it('requires need_reply for event replies', () => {
    expect(buildCloudResponderAction(incoming('thing/product/DOCK-1/events', {
      tid: 'tid-5', bid: 'bid-5', method: 'drc_status_notify', need_reply: 0, data: {},
    }), { enabled: true })).toBeUndefined()
  })

  it('never auto-replies to main-handled events, even for known sessions and explicit auto-reply', () => {
    const sessions = registerResponderSession(new Set(), 'DOCK-1', { method: 'drc_mode_enter', bid: 'bid-5' })
    for (const method of ['drc_status_notify', 'joystick_invalid_notify']) {
      const record = incoming('thing/product/DOCK-1/events', {
        tid: 'tid-5', bid: 'bid-5', method, need_reply: 1, data: {},
      })
      expect(buildCloudResponderAction({ ...record, handledByMain: true }, { enabled: true, initiatedSessions: sessions })).toBeUndefined()
      expect(buildCloudResponderAction(record, { enabled: true })?.kind).toBe('publish')
    }
    const untrusted = incoming('thing/product/DOCK-1/events', {
      tid: 'tid-6', method: 'drc_status_notify', need_reply: 1, handledByMain: true,
    })
    expect(buildCloudResponderAction(untrusted, { enabled: true })?.kind).toBe('publish')
  })

  it('supports a session key for a request without a bid', () => {
    expect(createResponderSessionKey('DOCK-1', { method: 'flighttask_prepare', flightId: 'flight-1' }))
      .toBe('DOCK-1:flighttask_prepare:flight-1')
  })

  it('reads flight ids from progress extensions and supplies resource replies', () => {
    const sessions = registerResponderSession(new Set(), 'DOCK-1', {
      method: 'flighttask_prepare', bid: 'bid-1', flightId: 'flight-1',
    })
    const progress = buildCloudResponderAction(incoming('thing/product/DOCK-1/events', {
      tid: 'tid-progress', bid: 'bid-2', method: 'flighttask_progress', need_reply: 1,
      data: { output: { ext: { flight_id: 'flight-1' } } },
    }), { initiatedSessions: sessions })
    expect(buildCloudResponderAction(incoming('thing/product/DOCK-1/events', { method: 'flighttask_ready', tid: 'ready', bid: 'bid-2', need_reply: 1, data: { flight_ids: ['other', 'flight-1'] } }), { initiatedSessions: sessions })?.kind).toBe('publish')
    expect(progress?.kind).toBe('publish')

    const resource = buildCloudResponderAction(incoming('thing/product/DOCK-1/requests', {
      tid: 'tid-resource', method: 'flighttask_resource_get', data: { flight_id: 'flight-1' },
    }), { enabled: true, resourceTemplates: new Map([['profile-1:DOCK-1:flight-1', { url: 'https://oss.example/a.kmz', fingerprint: 'md5' }]]) })
    expect(JSON.parse((resource as { payload: string }).payload).data.output).toEqual({
      file: { url: 'https://oss.example/a.kmz', fingerprint: 'md5' },
    })
  })

  it('keeps initiated sessions across reconnect but clears them on disconnect', () => {
    const sessions = new Map([['profile-1', new Set(['session-1'])]])
    expect(responderSessionsAfterConnectionStatus(sessions, 'profile-1', 'connected').get('profile-1')).toEqual(new Set(['session-1']))
    expect(responderSessionsAfterConnectionStatus(sessions, 'profile-1', 'disconnected').has('profile-1')).toBe(false)
  })

  it('does not answer device requests while automatic replies are disabled', () => {
    const request = incoming('thing/product/DOCK-1/requests', { tid: 't', method: 'storage_config_get', data: {} })
    expect(buildCloudResponderAction(request)).toBeUndefined()
    expect(buildCloudResponderAction(request, { enabled: false })).toBeUndefined()
    expect(buildCloudResponderAction(request, { enabled: true })?.kind).toBe('publish')
  })

  it('answers resource requests for initiated wayline tasks while automatic replies are disabled', () => {
    const resources = new Map([['profile-1:DOCK-1:flight-1', { url: 'https://oss.example/a.kmz', fingerprint: 'md5' }]])
    const known = incoming('thing/product/DOCK-1/requests', { tid: 't1', method: 'flighttask_resource_get', data: { flight_id: 'flight-1' } })
    const unknown = incoming('thing/product/DOCK-1/requests', { tid: 't2', method: 'flighttask_resource_get', data: { flight_id: 'other' } })
    expect(buildCloudResponderAction(known, { resourceTemplates: resources })?.kind).toBe('publish')
    expect(buildCloudResponderAction({ ...known, profileId: 'other' }, { resourceTemplates: resources })).toBeUndefined()
    expect(buildCloudResponderAction(unknown, { resourceTemplates: resources })).toBeUndefined()
  })

  it('uses a configured request template in the reply envelope', () => {
    const action = buildCloudResponderAction(incoming('thing/product/D1/requests', { tid: 't', method: 'config', need_reply: 1, data: {} }), {
      enabled: true,
      templates: { config: { custom: true } },
    })
    expect(JSON.parse((action as { payload: string }).payload).data.output).toEqual({ custom: true })
  })

  it('rejects credential fields in editable templates', () => {
    expect(() => validateResponderTemplate({ nested: [{ client_secret_alias: 'x' }] })).toThrow('凭据')
    expect(() => validateResponderTemplate({ app_key: 'secret' })).toThrow('凭据')
    expect(() => validateResponderTemplate({ nested: { access_key_id: 'secret' } })).toThrow('凭据')
  })

  it('keeps incomplete template drafts invalid without changing a committed value', () => {
    expect(() => parseResponderTemplateDraft('{"output":')).toThrow('模板 JSON 无效')
    expect(parseResponderTemplateDraft('{"output": {"ok": true}}')).toEqual({ output: { ok: true } })
  })
})

it('自动应答发布失败时通知且成功时静默', async () => {
  const notify = vi.fn()
  await reportResponderPublish(async () => ({ ok: true }), notify)
  expect(notify).not.toHaveBeenCalled()
  await reportResponderPublish(async () => ({ ok: false, error: '连接中断' }), notify)
  expect(notify).toHaveBeenCalledWith('云端应答失败：连接中断')
})
it('重读恢复的模板时拒绝嵌套凭据', () => {
  const getItem = vi.fn().mockReturnValueOnce('{"config":{"valid":true}}').mockReturnValueOnce('{"config":{"nested":[{"private-key-id":"x"}]}}')
  vi.stubGlobal('window', { localStorage: { getItem } })
  try {
    expect(loadResponderTemplates().config).toEqual({ valid: true })
    expect(loadResponderTemplates().config).toEqual({})
  } finally { vi.unstubAllGlobals() }
})
