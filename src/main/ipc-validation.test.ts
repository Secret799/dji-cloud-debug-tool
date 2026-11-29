import { describe, expect, it } from 'vitest'
import type { ConnectionProfile, MqttMessageRecord } from '../shared/contracts'
import { MAX_EXPORT_RECORDS, MAX_MQTT_PAYLOAD_BYTES } from '../shared/limits'
import {
  validateConnectionProfile,
  validateDeviceArchives,
  validateDrcConfirmId,
  validateDrcLinkAction,
  validateDrcPrepareEnter,
  validateDrcSimulation,
  validateFlyToPrepare,
  validateFlyToStop,
  validateFlyToTaskId,
  validateExportMessageOptions,
  validateFirmwareUploadRequest,
  validateMapTileSource,
  validateMapTileSourceId,
  validateMediaServerProfile,
  validateObjectStorageProfile,
  validatePublishRequest,
  validateRemoteLogUploadRequest,
  validateRtmpRelayId,
  validateRtmpRelayStartRequest,
  validateSeiMessageDetailRequest,
  validateSeiParserId,
  validateSeiParserStartRequest,
  validateSpeakerAudioRecordingRequest,
  validateSessionPassword,
  validateWhepOfferRequest,
} from './ipc-validation'

const createProfile = (): ConnectionProfile => ({
  id: 'profile-1',
  name: 'Test',
  protocol: 'mqtt',
  host: 'localhost',
  port: 1883,
  path: '/mqtt',
  clientId: 'client-1',
  username: '',
  password: '',
  clearStoredPassword: true,
  mqttVersion: '3.1.1',
  clean: true,
  keepalive: 60,
  connectTimeout: 10,
  reconnectPeriod: 3,
  rejectUnauthorized: true,
  caPath: '',
  certPath: '',
  keyPath: '',
  devices: [],
  subscriptions: [],
  createdAt: 1,
  updatedAt: 1,
})

const createRecord = (id: string): MqttMessageRecord => ({
  id,
  profileId: 'profile-1',
  direction: 'in',
  topic: 'test/topic',
  payload: '{}',
  qos: 0,
  retain: false,
  timestamp: 1,
  size: 2,
})

describe('IPC validation', () => {
  it('validates DRC simulation requests without accepting broker URLs, credentials or raw frames', () => {
    const start = { action: 'start', profileId: 'main', brokerProfileId: 'broker', gatewaySn: 'DOCK-1' }
    const renew = { action: 'renew', sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', version: 1 }
    expect(validateDrcSimulation(start)).toEqual(start)
    expect(validateDrcSimulation(renew)).toEqual(renew)
    for (const invalid of [{ ...start, url: 'example.invalid' }, { ...start, credential: 'fixture' },
      { ...start, gatewaySn: 'DOCK/#' }, { ...renew, version: Infinity }, { ...renew, version: 1.5 },
      { ...renew, sessionId: 'other' }, { ...renew, payload: {} }, [], Object.create(start)]) {
      expect(() => validateDrcSimulation(invalid)).toThrow()
    }
  })
  it('validates renew key snapshots and axes against the whitelist and [-1, 1]', () => {
    const renew = { action: 'renew', sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', version: 2 }
    const full = { ...renew, pressedCodes: ['KeyW', 'ArrowUp'], axes: { roll: -1, pitch: 1, throttle: 0.5, yaw: 0 }, deadman: true }
    expect(validateDrcSimulation(full)).toEqual(full)
    for (const invalid of [
      { ...full, pressedCodes: ['KeyQ'] }, { ...full, pressedCodes: ['KeyW', 'KeyW'] }, { ...full, pressedCodes: 'KeyW' },
      { ...full, pressedCodes: Array(9).fill('KeyW') }, { ...full, axes: { ...full.axes, roll: 1.01 } },
      { ...full, axes: { ...full.axes, yaw: Number.NaN } }, { ...full, axes: { roll: 0, pitch: 0, throttle: 0 } },
      { ...full, axes: { ...full.axes, gimbal: 0 } }, { ...full, deadman: 1 },
    ]) expect(() => validateDrcSimulation(invalid)).toThrow()
  })
  it('keeps the one-step real DRC start unreachable from the link channel', () => {
    const start = { action: 'start', profileId: 'main', brokerProfileId: 'broker', gatewaySn: 'DOCK-1' }
    expect(() => validateDrcLinkAction(start)).toThrow('真实 DRC 须先准备进入并确认')
    const stop = { action: 'stop', sessionId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' }
    expect(validateDrcLinkAction(stop)).toEqual(stop)
    expect(validateDrcLinkAction({ ...stop, action: 'release' })).toEqual({ ...stop, action: 'release' })
  })
  it('accepts only integer osd/hsi frequencies within 1..30 for prepare-enter', () => {
    const prepare = { profileId: 'main', gatewaySn: 'DOCK-1', brokerProfileId: 'broker', osdFrequency: 1, hsiFrequency: 30 }
    expect(validateDrcPrepareEnter(prepare)).toEqual(prepare)
    for (const value of [0, 31, 1.5, '10', Number.NaN, Infinity, -1]) {
      expect(() => validateDrcPrepareEnter({ ...prepare, osdFrequency: value })).toThrow('OSD 频率必须是 1 到 30 之间的整数')
      expect(() => validateDrcPrepareEnter({ ...prepare, hsiFrequency: value })).toThrow('HSI 频率必须是 1 到 30 之间的整数')
    }
    for (const invalid of [{ ...prepare, password: 'fixture' }, { ...prepare, gatewaySn: 'DOCK/+' }, Object.create(prepare), []]) {
      expect(() => validateDrcPrepareEnter(invalid)).toThrow()
    }
  })
  it('validates FlyTo prepare requests: one WGS84 point, ellipsoid height 2–10000 m, integer speed 1–15', () => {
    const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const start = { kind: 'start', profileId: 'p', gatewaySn: 'DOCK-1', target: { latitude: -90, longitude: 180, height: 2 }, maxSpeed: 1 }
    expect(validateFlyToPrepare(start)).toEqual(start)
    expect(validateFlyToPrepare({ ...start, target: { latitude: 90, longitude: -180, height: 10_000 }, maxSpeed: 15 })).toMatchObject({ maxSpeed: 15 })
    const update = { ...start, kind: 'update', taskId: id }
    expect(validateFlyToPrepare(update)).toEqual(update)
    expect(() => validateFlyToPrepare({ kind: 'stop', profileId: 'p', gatewaySn: 'DOCK-1', taskId: id })).toThrow('指点飞行动作无效')
    for (const invalid of [
      { ...start, target: { ...start.target, latitude: 90.000001 } }, { ...start, target: { ...start.target, longitude: -180.1 } },
      { ...start, target: { ...start.target, height: 1.9 } }, { ...start, target: { ...start.target, height: 10_000.1 } },
      { ...start, target: { ...start.target, height: Number.NaN } }, { ...start, maxSpeed: 0 }, { ...start, maxSpeed: 16 }, { ...start, maxSpeed: 2.5 },
      { ...start, flyToId: id }, { ...start, topic: 'x' }, { ...start, target: [start.target] }, { ...start, target: { ...start.target, alt: 1 } },
      { ...start, kind: 'takeoff' }, { ...update, taskId: 'other' }, { ...start, gatewaySn: 'DOCK/+' },
    ]) expect(() => validateFlyToPrepare(invalid)).toThrow()
    expect(validateFlyToTaskId(id)).toBe(id)
    const stop = { profileId: 'p', gatewaySn: 'DOCK-1', taskId: id }
    expect(validateFlyToStop(stop)).toEqual(stop)
    for (const invalid of [{ ...stop, data: {} }, { ...stop, kind: 'stop' }, { ...stop, taskId: 'fly-1' }, { ...stop, gatewaySn: 'DOCK/#' }, [], Object.create(stop)]) {
      expect(() => validateFlyToStop(invalid)).toThrow()
    }
    expect(() => validateFlyToTaskId('fly-1')).toThrow()
  })
  it('accepts only an opaque UUID as the DRC confirm ID', () => {
    const id = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    expect(validateDrcConfirmId(id)).toBe(id)
    for (const invalid of ['', 'other', { id }, 1, `${id}x`]) expect(() => validateDrcConfirmId(invalid)).toThrow()
  })
  it.each(['thing/product/DOCK-1/drc/down', 'custom/drc/down', '  thing/product/DOCK-1/drc/down  '])(
    'rejects generic MQTT publication to %s', (topic) => {
      expect(() => validatePublishRequest({ profileId: 'profile-1', topic, payload: '{}', qos: 0, retain: false }))
        .toThrow('不能通过通用发布发送 DRC 下行报文')
    },
  )

  it('rejects emergency stop and DRC entry on generic services but permits exit', () => {
    const request = { profileId: 'profile-1', topic: 'thing/product/DOCK-1/services', qos: 1, retain: false }
    expect(() => validatePublishRequest({ ...request, payload: '{"method":"drone_emergency_stop"}' }))
      .toThrow('急停将在实时飞控面板提供')
    expect(() => validatePublishRequest({ ...request, payload: '{"method":"drc_mode_enter"}' }))
      .toThrow('不能通过通用发布进入 DRC')
    expect(validatePublishRequest({ ...request, payload: '{"method":"drc_mode_exit"}' })).toMatchObject(request)
  })

  it('accepts the transient clear-password field and an explicit empty session password', () => {
    expect(validateConnectionProfile(createProfile()).clearStoredPassword).toBe(true)
    expect(validateSessionPassword('')).toBe('')
  })

  it('strips credential-store implementation fields from validated profiles', () => {
    const mqtt = validateConnectionProfile({
      ...createProfile(),
      storedPassword: 'plaintext',
      encryptedPassword: 'ciphertext',
    })
    expect(mqtt).not.toHaveProperty('storedPassword')
    expect(mqtt).not.toHaveProperty('encryptedPassword')

    const media = validateMediaServerProfile({
      id: 'srs-1', name: 'SRS', kind: 'remote-srs', host: 'media.example.com',
      apiProtocol: 'https', apiPort: 1985, httpProtocol: 'https', httpPort: 443,
      rtmpPort: 1935, rtspPort: 0, webrtcPort: 8000, secret: '', createdAt: 1, updatedAt: 1,
      storedSecret: 'plaintext', encryptedSecret: 'ciphertext',
    })
    expect(media).not.toHaveProperty('storedSecret')
    expect(media).not.toHaveProperty('encryptedSecret')

    const objectStorage = validateObjectStorageProfile({
      id: 'storage-1', name: 'Primary OSS', provider: 'ali', bucket: 'bucket', region: 'cn-hangzhou',
      endpoint: 'https://oss-cn-hangzhou.aliyuncs.com', accessKeyId: 'key', accessKeySecret: 'secret',
      securityToken: '', expire: 1_900_000_000_000, createdAt: 1, updatedAt: 1,
      storedAccessKeySecret: 'plaintext', encryptedAccessKeySecret: 'ciphertext',
    })
    expect(objectStorage).not.toHaveProperty('storedAccessKeySecret')
    expect(objectStorage).not.toHaveProperty('encryptedAccessKeySecret')
    expect(objectStorage).not.toHaveProperty('expire')
  })

  it('accepts a valid WHEP offer and rejects unsafe URLs or invalid SDP', () => {
    const request = { url: 'https://media.example.com/whep?app=live&stream=main', sdp: 'v=0\r\no=- 1 1 IN IP4 0.0.0.0' }
    expect(validateWhepOfferRequest(request)).toEqual(request)
    expect(() => validateWhepOfferRequest({ ...request, url: 'file:///tmp/answer.sdp' })).toThrow('HTTP 或 HTTPS')
    expect(() => validateWhepOfferRequest({ ...request, url: 'https://user:pass@media.example.com/whep' })).toThrow('认证信息')
    expect(() => validateWhepOfferRequest({ ...request, sdp: 'not sdp' })).toThrow('SDP 格式')
  })

  it('accepts RTMP relay URLs and rejects other protocols or invalid relay IDs', () => {
    expect(validateRtmpRelayStartRequest({ url: 'rtmp://media.example.com/live/main' })).toEqual({
      url: 'rtmp://media.example.com/live/main',
    })
    expect(() => validateRtmpRelayStartRequest({ url: 'https://media.example.com/live/main' })).toThrow('RTMP 或 RTMPS')
    expect(validateRtmpRelayId('01234567-89ab-cdef-0123-456789abcdef')).toBe('01234567-89ab-cdef-0123-456789abcdef')
    expect(() => validateRtmpRelayId('../relay')).toThrow('无效')
  })

  it('validates local ZLM and SecretEMS SEI sources', () => {
    expect(validateSeiParserStartRequest({ source: 'local-zlm', streamId: 'dock-1', url: 'rtsp://127.0.0.1:8554/live/dock-1' })).toEqual({
      source: 'local-zlm',
      streamId: 'dock-1',
      url: 'rtsp://127.0.0.1:8554/live/dock-1',
    })
    expect(validateSeiParserStartRequest({
      source: 'secret-ems',
      streamId: 'dock-1',
      url: 'https://webrtc.example.com/easyMedia/api/sei/events?app=live&stream=dock-1',
    })).toEqual({
      source: 'secret-ems',
      streamId: 'dock-1',
      url: 'https://webrtc.example.com/easyMedia/api/sei/events?app=live&stream=dock-1',
    })
    expect(() => validateSeiParserStartRequest({ source: 'local-zlm', streamId: 'dock-1', url: 'rtsp://media.example.com/live/dock-1' }))
      .toThrow('本地 ZLMediaKit')
    expect(() => validateSeiParserStartRequest({ source: 'local-zlm', streamId: 'dock-1', url: 'http://127.0.0.1/live/dock-1' }))
      .toThrow('RTSP URL')
    expect(() => validateSeiParserStartRequest({ source: 'secret-ems', streamId: 'dock-1', url: 'https://media.example.com/other/events' }))
      .toThrow('接口路径')
    expect(() => validateSeiParserStartRequest({ source: 'secret-ems', streamId: 'dock-1', url: 'https://user:pass@media.example.com/easyMedia/api/sei/events?app=live&stream=dock-1' }))
      .toThrow('认证信息')
    expect(validateSeiParserId('01234567-89ab-cdef-0123-456789abcdef')).toBe('01234567-89ab-cdef-0123-456789abcdef')
    expect(validateSeiMessageDetailRequest({
      sessionId: '01234567-89ab-cdef-0123-456789abcdef',
      messageId: 'secret-ems:42',
    })).toEqual({
      sessionId: '01234567-89ab-cdef-0123-456789abcdef',
      messageId: 'secret-ems:42',
    })
    expect(() => validateSeiMessageDetailRequest({
      sessionId: '01234567-89ab-cdef-0123-456789abcdef',
      messageId: '../42',
    })).toThrow('message ID 无效')
  })

  it('rejects invalid QoS and payloads larger than 1 MiB', () => {
    expect(() => validatePublishRequest({
      profileId: 'profile-1',
      topic: 'test/topic',
      payload: 'x',
      qos: 3,
      retain: false,
    })).toThrow('QoS')
    expect(() => validatePublishRequest({
      profileId: 'profile-1',
      topic: 'test/topic',
      payload: 'x'.repeat(MAX_MQTT_PAYLOAD_BYTES + 1),
      qos: 0,
      retain: false,
    })).toThrow('过长')
  })

  it('limits exported record count', () => {
    const records = Array.from({ length: MAX_EXPORT_RECORDS + 1 }, (_, index) => createRecord(String(index)))
    expect(() => validateExportMessageOptions({ profileName: 'Test', records })).toThrow('数量不能超过')
  })

  it('redacts credentials from NDJSON exports as defense in depth', () => {
    const result = validateExportMessageOptions({
      profileName: 'Test',
      records: [
        {
          ...createRecord('structured'),
          payload: JSON.stringify({
            access_key_id: 'export-access-id',
            accessKeySecret: 'export-camel-secret',
            security_token: 'export-snake-token',
            sts_token: 'export-sts-token',
            nested: {
              device_secret: 'export-device-secret',
              wrapper: 'access_key_secret=export-wrapped-secret',
              values: ['sts_token=export-wrapped-token', 'password reset documentation'],
            },
          }),
          properties: {
            userProperties: {
              authorization: 'Bearer export-auth-secret',
              note: 'security_token=export-property-wrapped-token',
              safeNote: 'security token rotation documentation',
            },
          },
          securityToken: 'unknown-top-level-token',
        },
        {
          ...createRecord('malformed'),
          payload: 'access_key_secret=export-plain-secret&broken={',
        },
      ],
    })

    expect(result.content).not.toContain('export-access-id')
    expect(result.content).not.toContain('export-camel-secret')
    expect(result.content).not.toContain('export-snake-token')
    expect(result.content).not.toContain('export-sts-token')
    expect(result.content).not.toContain('export-device-secret')
    expect(result.content).not.toContain('export-wrapped-secret')
    expect(result.content).not.toContain('export-wrapped-token')
    expect(result.content).not.toContain('export-auth-secret')
    expect(result.content).not.toContain('export-property-wrapped-token')
    expect(result.content).not.toContain('unknown-top-level-token')
    expect(result.content).not.toContain('export-plain-secret')

    const [structured, malformed] = result.content.split('\n').map((line) => JSON.parse(line) as MqttMessageRecord)
    expect(JSON.parse(structured.payload)).toMatchObject({
      access_key_id: '[REDACTED]',
      accessKeySecret: '[REDACTED]',
      security_token: '[REDACTED]',
      sts_token: '[REDACTED]',
      nested: {
        device_secret: '[REDACTED]',
        wrapper: '[REDACTED]',
        values: ['[REDACTED]', 'password reset documentation'],
      },
    })
    expect(structured.properties).toEqual({
      userProperties: {
        authorization: '[REDACTED]',
        note: '[REDACTED]',
        safeNote: 'security token rotation documentation',
      },
    })
    expect(structured).not.toHaveProperty('securityToken')
    expect(malformed.payload).toBe('[REDACTED: sensitive MQTT payload omitted]')
  })

  it('validates that dock model metadata is only configured for dock devices', () => {
    const valid = createProfile()
    valid.devices = [{ id: 'dock', name: 'Dock 3', sn: 'DOCK-1', type: 'dock', dockModel: 'dock3' }]
    expect(validateConnectionProfile(valid).devices[0].dockModel).toBe('dock3')

    const invalid = createProfile()
    invalid.devices = [{
      id: 'aircraft',
      name: 'Aircraft',
      sn: 'AIR-1',
      type: 'aircraft',
      dockModel: 'dock2',
    }]
    expect(() => validateConnectionProfile(invalid)).toThrow('非机场设备')
  })

  it('accepts SuperDock devices and rejects inconsistent provider metadata', () => {
    const valid = createProfile()
    valid.devices = [{
      id: 'superdock',
      name: 'SuperDock S24M4',
      sn: 'SB-001',
      type: 'dock',
      provider: 'superdock',
      dockModel: 's24m4',
    }]
    valid.subscriptions = [{
      id: 'superdock-osd',
      topic: 'thing/product/SB-001/osd',
      qos: 0,
      enabled: true,
      source: 'superdock',
    }]
    expect(validateConnectionProfile(valid).devices[0]).toMatchObject({
      provider: 'superdock',
      dockModel: 's24m4',
    })

    const aircraft = createProfile()
    aircraft.devices = [{
      id: 'aircraft', name: 'Aircraft', sn: 'AIR-1', type: 'aircraft', provider: 'superdock',
    }]
    expect(() => validateConnectionProfile(aircraft)).toThrow('SuperDock 厂商仅适用于机场')

    const mismatched = createProfile()
    mismatched.devices = [{
      id: 'dock', name: 'Dock 2', sn: 'DOCK-1', type: 'dock', provider: 'superdock', dockModel: 'dock2',
    }]
    expect(() => validateConnectionProfile(mismatched)).toThrow('厂商与机场型号不匹配')
  })

  it('accepts a disabled device and rejects non-boolean device state', () => {
    const valid = createProfile()
    valid.devices = [{ id: 'dock', name: 'Dock', sn: 'DOCK-1', type: 'dock', enabled: false }]
    expect(validateConnectionProfile(valid).devices[0].enabled).toBe(false)

    const invalid = createProfile() as unknown as { devices: Record<string, unknown>[] }
    invalid.devices = [{ id: 'dock', name: 'Dock', sn: 'DOCK-1', type: 'dock', enabled: 'no' }]
    expect(() => validateConnectionProfile(invalid)).toThrow('设备启用状态')
  })

  it('validates device archive ownership and strips unknown runtime fields', () => {
    const archive = {
      profileId: 'profile-1', sn: 'AIR-1', gatewaySn: 'DOCK-1', type: 'aircraft', name: 'Aircraft',
      cameras: [{
        gatewaySn: 'DOCK-1', sourceSn: 'AIR-1', cameraIndex: '81-0-0',
        videos: [{ videoIndex: 'wide-0', videoType: 'wide', switchableVideoTypes: ['wide', 'zoom'], status: 1 }],
      }],
      updatedAt: 100,
      online: true,
    }
    const validated = validateDeviceArchives('profile-1', [archive])

    expect(validated[0]).not.toHaveProperty('online')
    expect(validated[0].cameras[0].videos[0]).not.toHaveProperty('status')
    expect(() => validateDeviceArchives('other-profile', [archive])).toThrow('不属于当前连接')
  })

  it('accepts SuperDock product types in persisted device archives', () => {
    const [archive] = validateDeviceArchives('profile-1', [{
      profileId: 'profile-1',
      sn: 'SUPERDOCK-1',
      type: 'dock',
      name: 'SuperDock S24M4',
      identity: { domain: '3', productType: 88103, productSubType: 0 },
      cameras: [],
      updatedAt: 100,
    }])

    expect(archive.identity).toEqual({ domain: '3', productType: 88103, productSubType: 0 })
  })

  it('accepts remote SRS ports and rejects unknown media server kinds', () => {
    const profile = {
      id: 'srs-1', name: 'SRS', kind: 'remote-srs', host: 'media.example.com',
      apiProtocol: 'https', apiPort: 1985, httpProtocol: 'https', httpPort: 443,
      rtmpPort: 1935, rtspPort: 0, webrtcPort: 8000, secret: '', createdAt: 1, updatedAt: 1,
    }
    expect(validateMediaServerProfile(profile).kind).toBe('remote-srs')
    expect(() => validateMediaServerProfile({ ...profile, kind: 'unknown' })).toThrow('类型无效')
    expect(() => validateMediaServerProfile({ ...profile, webrtcPort: 65_536 })).toThrow('WebRTC 端口')
  })

  it('accepts the SecretEMS WHIP/WHEP shape and rejects legacy listener ports', () => {
    const profile = {
      id: 'easymedia-1', name: 'SecretEMS', kind: 'remote-easymedia', host: 'webrtc.example.com',
      apiProtocol: 'https', apiPort: 443, httpProtocol: 'https', httpPort: 443,
      rtmpPort: 1935, rtspPort: 0, webrtcPort: 0, secret: '', createdAt: 1, updatedAt: 1,
    }
    expect(validateMediaServerProfile(profile)).toMatchObject({ kind: 'remote-easymedia', webrtcPort: 0 })
    expect(validateMediaServerProfile({ ...profile, webrtcPort: 8000 }).webrtcPort).toBe(0)
    expect(() => validateMediaServerProfile({ ...profile, rtmpPort: 0 })).toThrow('RTMP 端口')
    expect(() => validateMediaServerProfile({ ...profile, rtspPort: 554 })).toThrow('SecretEMS 不开放')
    expect(() => validateMediaServerProfile({ ...profile, httpPort: 8443 })).toThrow('WHIP/WHEP')
  })

  it('validates object storage providers and endpoint URLs', () => {
    const profile = {
      id: 'storage-1', name: 'Primary OSS', provider: 'ali', bucket: 'bucket', region: 'cn-hangzhou',
      endpoint: 'https://oss-cn-hangzhou.aliyuncs.com', accessKeyId: 'key', accessKeySecret: 'secret',
      securityToken: '', createdAt: 1, updatedAt: 1,
    }
    expect(validateObjectStorageProfile(profile).provider).toBe('ali')
    expect(() => validateObjectStorageProfile({ ...profile, provider: 'unknown' })).toThrow('厂商无效')
    expect(() => validateObjectStorageProfile({ ...profile, endpoint: 'file:///tmp/storage' })).toThrow('HTTP 或 HTTPS')
    expect(() => validateObjectStorageProfile({ ...profile, endpoint: 'https://user:pass@example.com' })).toThrow('认证信息')
  })

  it('validates firmware upload tokens, storage profiles, and object keys', () => {
    const request = {
      selectionToken: 'selection-token',
      objectStorageProfileId: 'storage-1',
      objectKey: 'firmware/DOCK-1/package.zip',
    }
    expect(validateFirmwareUploadRequest(request)).toEqual(request)
    expect(() => validateFirmwareUploadRequest({ ...request, selectionToken: '' })).toThrow('不能为空')
    expect(() => validateFirmwareUploadRequest({ ...request, selectionToken: 'x'.repeat(257) })).toThrow('过长')
    expect(() => validateFirmwareUploadRequest({ ...request, objectKey: '' })).toThrow('不能为空')
    expect(() => validateFirmwareUploadRequest({ ...request, objectKey: { path: 'firmware.zip' } })).toThrow('字符串')
  })

  it('validates recorded speaker WAV data', () => {
    const data = new Uint8Array(44)
    data.set(new TextEncoder().encode('RIFF'), 0)
    data.set(new TextEncoder().encode('WAVE'), 8)
    expect(validateSpeakerAudioRecordingRequest({ fileName: 'voice-1.wav', data })).toEqual({ fileName: 'voice-1.wav', data })
    expect(() => validateSpeakerAudioRecordingRequest({ fileName: '../voice.wav', data })).toThrow('WAV')
    expect(() => validateSpeakerAudioRecordingRequest({ fileName: 'voice.wav', data: new Uint8Array() })).toThrow('为空')
    expect(() => validateSpeakerAudioRecordingRequest({ fileName: 'voice.wav', data: new Uint8Array(44) })).toThrow('有效的 WAV')
  })

  it('validates remote log uploads and strips unselected object keys', () => {
    const request = {
      profileId: 'profile-1',
      gatewaySn: 'DOCK-1',
      objectStorageProfileId: 'storage-1',
      files: [{ module: '3', bootIndex: 7 }],
      objectKeys: { '0': 'logs/unused.log', '3': ' logs/dock.log ' },
    }

    expect(validateRemoteLogUploadRequest(request)).toEqual({
      profileId: 'profile-1',
      gatewaySn: 'DOCK-1',
      objectStorageProfileId: 'storage-1',
      files: [{ module: '3', bootIndex: 7 }],
      objectKeys: { '3': 'logs/dock.log' },
    })
  })

  it.each([
    ['empty files', { files: [] }, '至少选择'],
    ['invalid module', { files: [{ module: '2', bootIndex: 1 }] }, '模块无效'],
    ['negative boot index', { files: [{ module: '3', bootIndex: -1 }] }, 'Boot Index'],
    ['topic injection', { gatewaySn: 'DOCK-1/services/#' }, 'SN 格式'],
    ['missing object key', { objectKeys: {} }, '对象 Key'],
    ['parent segment', { objectKeys: { '3': 'logs/../secret.log' } }, '.. 路径段'],
    ['backslash', { objectKeys: { '3': 'logs\\dock.log' } }, '无效字符'],
    ['oversized object key', { objectKeys: { '3': 'x'.repeat(1_025) } }, '过长'],
    ['oversized gateway SN', { gatewaySn: 'D'.repeat(129) }, '过长'],
    ['unknown request field', { accessKeySecret: 'must-not-cross-ipc' }, '不支持的字段'],
    ['unknown object key field', { objectKeys: { '3': 'logs/dock.log', security_token: 'nope' } }, '不支持的字段'],
    ['unknown file field', { files: [{ module: '3', bootIndex: 1, token: 'nope' }] }, '不支持的字段'],
  ])('rejects remote log uploads with %s', (_label, overrides, error) => {
    const request = {
      profileId: 'profile-1',
      gatewaySn: 'DOCK-1',
      objectStorageProfileId: 'storage-1',
      files: [{ module: '3', bootIndex: 7 }],
      objectKeys: { '3': 'logs/dock.log' },
      ...overrides,
    }
    expect(() => validateRemoteLogUploadRequest(request)).toThrow(error)
  })

  it('limits remote log upload file count', () => {
    expect(() => validateRemoteLogUploadRequest({
      profileId: 'profile-1',
      gatewaySn: 'DOCK-1',
      objectStorageProfileId: 'storage-1',
      files: Array.from({ length: 1_001 }, () => ({ module: '3', bootIndex: 1 })),
      objectKeys: { '3': 'logs/dock.log' },
    })).toThrow('数量不能超过')
  })
})

describe('map tile source validation', () => {
  const base = {
    id: 'source-1',
    name: '自建瓦片',
    layer: 'imagery',
    kind: 'url-template',
    urlTemplate: 'https://tiles.example.com/{z}/{x}/{y}.png',
    path: '',
    headers: [],
    coordinateSystem: 'wgs84',
    minZoom: 0,
    maxZoom: 19,
    tileSize: 256,
    tileExtension: '',
    attribution: '',
    createdAt: 1,
    updatedAt: 1,
  }

  it('accepts a well-formed url template source', () => {
    expect(validateMapTileSource(base)).toMatchObject({ id: 'source-1', kind: 'url-template' })
  })

  it('requires the z, x and y placeholders in a url template', () => {
    expect(() => validateMapTileSource({ ...base, urlTemplate: 'https://tiles.example.com/{x}/{y}.png' })).toThrow('{z}')
    expect(() => validateMapTileSource({ ...base, urlTemplate: 'https://tiles.example.com/{z}/{y}.png' })).toThrow('{x}')
    expect(() => validateMapTileSource({ ...base, urlTemplate: 'https://tiles.example.com/{z}/{x}.png' })).toThrow('{y}')
  })

  it('rejects non-http url templates', () => {
    expect(() => validateMapTileSource({ ...base, urlTemplate: 'file:///etc/{z}/{x}/{y}.png' })).toThrow('URL 模板')
    expect(() => validateMapTileSource({ ...base, urlTemplate: 'map-tile://tiles/a/{z}/{x}/{y}' })).toThrow('URL 模板')
  })

  it('requires an absolute path for local sources', () => {
    expect(() => validateMapTileSource({ ...base, kind: 'directory', path: 'tiles' })).toThrow('绝对路径')
    expect(() => validateMapTileSource({ ...base, kind: 'mbtiles', path: './tiles.mbtiles' })).toThrow('绝对路径')
  })

  it('requires a path to end with .mbtiles for the mbtiles kind', () => {
    expect(() => validateMapTileSource({ ...base, kind: 'mbtiles', path: '/data/tiles.db' })).toThrow('.mbtiles')
    expect(validateMapTileSource({ ...base, kind: 'mbtiles', path: '/data/tiles.mbtiles' }).kind).toBe('mbtiles')
  })

  it('validates the zoom range', () => {
    expect(() => validateMapTileSource({ ...base, minZoom: -1 })).toThrow('最小缩放')
    expect(() => validateMapTileSource({ ...base, maxZoom: 23 })).toThrow('最大缩放')
    expect(() => validateMapTileSource({ ...base, minZoom: 10, maxZoom: 5 })).toThrow('最大缩放')
  })

  it('only accepts the 256 and 512 tile sizes', () => {
    expect(validateMapTileSource({ ...base, tileSize: 512 }).tileSize).toBe(512)
    expect(() => validateMapTileSource({ ...base, tileSize: 128 })).toThrow('瓦片边长')
  })

  it('validates the coordinate system and layer', () => {
    expect(() => validateMapTileSource({ ...base, coordinateSystem: 'cgcs2000' })).toThrow('坐标系')
    expect(() => validateMapTileSource({ ...base, layer: 'vector' })).toThrow('图层类型')
  })

  it('rejects header names that are not valid tokens', () => {
    expect(() => validateMapTileSource({ ...base, headers: [{ name: 'X Key', value: 'a' }] })).toThrow('请求头')
    expect(validateMapTileSource({ ...base, headers: [{ name: 'X-Key', value: 'a' }] }).headers).toEqual([{ name: 'X-Key', value: 'a' }])
  })

  it('rejects headers that would override the response encoding', () => {
    expect(() => validateMapTileSource({ ...base, headers: [{ name: 'Host', value: 'evil' }] })).toThrow('保留')
    expect(() => validateMapTileSource({ ...base, headers: [{ name: 'Content-Length', value: '1' }] })).toThrow('保留')
  })

  it('rejects header values containing a newline', () => {
    expect(() => validateMapTileSource({ ...base, headers: [{ name: 'X-Key', value: 'a\nb' }] })).toThrow('换行')
  })

  it('validates the source id', () => {
    expect(validateMapTileSourceId('source-1')).toBe('source-1')
    expect(() => validateMapTileSourceId('../etc')).toThrow()
    expect(() => validateMapTileSourceId('')).toThrow()
  })

  it('accepts an empty id so a new source can be saved without one', () => {
    expect(validateMapTileSource({ ...base, id: '' }).id).toBe('')
  })

  it('passes the api key through for the write direction', () => {
    expect(validateMapTileSource({ ...base, apiKey: 'token' }).apiKey).toBe('token')
    expect(validateMapTileSource(base).apiKey).toBe('')
  })

  describe('terrain source kinds', () => {
    const terrainBase = {
      ...base,
      layer: 'terrain',
      kind: 'terrain-ion',
      urlTemplate: '',
      path: '',
    }

    it('accepts the three terrain kinds', () => {
      expect(validateMapTileSource(terrainBase).kind).toBe('terrain-ion')
      expect(validateMapTileSource({ ...terrainBase, kind: 'terrain-arcgis' }).kind).toBe('terrain-arcgis')
      expect(validateMapTileSource({
        ...terrainBase,
        kind: 'terrain-url',
        urlTemplate: 'https://terrain.example.com/myterrain/',
      }).kind).toBe('terrain-url')
    })

    it('requires terrain kinds to pair with the terrain layer', () => {
      expect(() => validateMapTileSource({ ...terrainBase, layer: 'imagery' })).toThrow('图层')
      expect(() => validateMapTileSource({ ...base, kind: 'directory', path: '/data/tiles', layer: 'terrain' })).toThrow('地形')
    })

    it('requires terrain-url to carry an http(s) root url', () => {
      expect(() => validateMapTileSource({ ...terrainBase, kind: 'terrain-url', urlTemplate: '' })).toThrow('地形')
      expect(() => validateMapTileSource({ ...terrainBase, kind: 'terrain-url', urlTemplate: 'ftp://x/' })).toThrow('HTTP')
    })

    it('ignores imagery-only rules for terrain kinds', () => {
      // minZoom=0 maxZoom=19 的默认值直接可用；tileSize 等字段不因 terrain 强制
      expect(validateMapTileSource(terrainBase).layer).toBe('terrain')
    })
  })
})
