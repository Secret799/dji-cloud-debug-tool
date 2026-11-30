import { isAbsolute } from 'node:path'
import type {
  ConnectionProfile,
  DeviceArchive,
  DeviceArchiveCamera,
  DeviceArchiveVideo,
  DjiDevice,
  DrcLinkRequest,
  DrcPrepareEnterRequest,
  DrcSimulationRequest,
  FlyToPrepareRequest,
  FlyToStopRequest,
  FirmwareUploadRequest,
  MapLayerKind,
  MapTileSource,
  MapTileSourceHeader,
  MapTileSourceKind,
  MqttMessageRecord,
  MqttQos,
  MediaServerProfile,
  ObjectStorageProfile,
  PublishRequest,
  RemoteLogModule,
  RemoteLogUploadRequest,
  RtmpRelayStartRequest,
  SeiMessageDetailRequest,
  SeiParserStartRequest,
  SpeakerAudioRecordingRequest,
  TopicSubscription,
  WebDavConfig,
  WebDavSyncRequest,
  WhepOfferRequest,
} from '../shared/contracts'
import { genericServiceRestriction, mqttJsonMethod } from '../shared/drc-guard'
import { isDrcKeyCode } from '../shared/drc-keys'
import {
  MAX_EXPORT_BYTES,
  MAX_EXPORT_RECORDS,
  MAX_MQTT_PAYLOAD_BYTES,
  MAX_PROFILE_DOCUMENT_BYTES,
} from '../shared/limits'
import { redactMqttMessageRecord } from './mqtt-message-redaction'
import { normalizeRemoteLogObjectKey } from './remote-log-upload-manager'

const MAX_PROFILE_ID_BYTES = 256
const MAX_TOPIC_BYTES = 65_535
const MAX_TEXT_FIELD_BYTES = 4_096
const MAX_CLIENT_ID_BYTES = 65_535
const MAX_DEVICES = 1_000
const MAX_ARCHIVE_CAMERAS = 64
const MAX_ARCHIVE_VIDEOS = 64
const MAX_SUBSCRIPTIONS = 5_000
const MAX_DEVICE_PRODUCT_TYPE = 4_294_967_295
const MAX_WHEP_SDP_BYTES = 256 * 1024
const MAX_WEBDAV_BACKUP_BYTES = 16 * 1024 * 1024
const MAX_REMOTE_LOG_FILES = 1_000
const MAX_REMOTE_LOG_BOOT_INDEX = 4_294_967_295
const MAX_SPEAKER_RECORDING_BYTES = 16 * 1024 * 1024
const ALLOWED_RENDERER_STORAGE_KEYS = new Set([
  'dji-cloud-studio.sidebar-width',
  'dji-cloud-studio.telemetry-cache.v1',
  'dji-cloud-studio.telemetry-layout.v1',
  'dji-cloud-studio.cloud-responder-templates',
])

export class IpcValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IpcValidationError'
  }
}

interface ValidatedExport {
  profileName: string
  content: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

const byteLength = (value: string): number => Buffer.byteLength(value, 'utf8')

const requireRecord = (value: unknown, label: string): Record<string, unknown> => {
  if (!isRecord(value)) throw new IpcValidationError(`${label}格式无效`)
  return value
}

const requireOnlyKeys = (value: Record<string, unknown>, allowed: readonly string[], label: string): void => {
  const allowedKeys = new Set(allowed)
  const unknownKey = Object.keys(value).find((key) => !allowedKeys.has(key))
  if (unknownKey) throw new IpcValidationError(`${label}包含不支持的字段：${unknownKey}`)
}

const requireString = (
  value: unknown,
  label: string,
  options: { allowEmpty?: boolean; allowNullCharacter?: boolean; maxBytes?: number } = {},
): string => {
  if (typeof value !== 'string') throw new IpcValidationError(`${label}必须是字符串`)
  const normalized = value.trim()
  if (!options.allowEmpty && !normalized) throw new IpcValidationError(`${label}不能为空`)
  if (byteLength(value) > (options.maxBytes ?? MAX_TEXT_FIELD_BYTES)) {
    throw new IpcValidationError(`${label}过长`)
  }
  if (!options.allowNullCharacter && value.includes('\0')) throw new IpcValidationError(`${label}不能包含空字符`)
  return value
}

const requireBoolean = (value: unknown, label: string): boolean => {
  if (typeof value !== 'boolean') throw new IpcValidationError(`${label}必须是布尔值`)
  return value
}

const requireOptionalBoolean = (value: unknown, label: string): void => {
  if (value !== undefined && typeof value !== 'boolean') throw new IpcValidationError(`${label}必须是布尔值`)
}

const requireInteger = (value: unknown, label: string, min: number, max: number): number => {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new IpcValidationError(`${label}必须是 ${min} 到 ${max} 之间的整数`)
  }
  return value as number
}

const requireFiniteNumber = (value: unknown, label: string, min = 0): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
    throw new IpcValidationError(`${label}必须是有效数字`)
  }
  return value
}

const requireArray = (value: unknown, label: string, maxLength: number): unknown[] => {
  if (!Array.isArray(value)) throw new IpcValidationError(`${label}必须是数组`)
  if (value.length > maxLength) throw new IpcValidationError(`${label}数量不能超过 ${maxLength}`)
  return value
}

const requireSerializedSize = (value: unknown, label: string, maxBytes: number): void => {
  let serialized: string
  try {
    serialized = JSON.stringify(value)
    if (serialized === undefined) throw new Error('Not serializable')
  } catch {
    throw new IpcValidationError(`${label}必须可以序列化为 JSON`)
  }
  if (byteLength(serialized) > maxBytes) throw new IpcValidationError(`${label}超过大小限制`)
}

export const validateProfileId = (value: unknown): string =>
  requireString(value, 'Profile ID', { maxBytes: MAX_PROFILE_ID_BYTES }).trim()

const UUID_PATTERN = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

const requirePlainRequest = (value: unknown, label: string): Record<string, unknown> => {
  const request = requireRecord(value, label)
  if (Object.getPrototypeOf(request) !== Object.prototype && Object.getPrototypeOf(request) !== null) {
    throw new IpcValidationError(`${label}格式无效`)
  }
  return request
}

const requireGatewaySn = (value: unknown): string => {
  const gatewaySn = requireString(value, '机场 SN', { maxBytes: 128 })
  if (!/^[A-Za-z0-9_-]+$/.test(gatewaySn)) throw new IpcValidationError('机场 SN 格式无效')
  return gatewaySn
}

const requireOpaqueId = (value: unknown, label: string): string => {
  const id = requireString(value, label, { maxBytes: 36 })
  if (!UUID_PATTERN.test(id)) throw new IpcValidationError(`${label}格式无效`)
  return id
}

export const validateDrcSimulation = (value: unknown): DrcSimulationRequest => {
  const request = requirePlainRequest(value, 'DRC 模拟请求')
  const action = request.action
  if (action === 'start') {
    requireOnlyKeys(request, ['action', 'profileId', 'brokerProfileId', 'gatewaySn'], 'DRC 模拟请求')
    const gatewaySn = requireGatewaySn(request.gatewaySn)
    return { action, gatewaySn, profileId: validateProfileId(request.profileId), brokerProfileId: validateProfileId(request.brokerProfileId) }
  }
  requireOnlyKeys(request, action === 'renew' ? ['action', 'sessionId', 'version', 'pressedCodes', 'axes', 'deadman'] : ['action', 'sessionId'], 'DRC 模拟请求')
  const sessionId = requireOpaqueId(request.sessionId, '会话 ID')
  if (action === 'renew') {
    const renew: Extract<DrcSimulationRequest, { action: 'renew' }> = { action, sessionId, version: requireInteger(request.version, '租约版本', 0, Number.MAX_SAFE_INTEGER) }
    if (request.pressedCodes !== undefined) {
      const codes = request.pressedCodes
      if (!Array.isArray(codes) || codes.length > 8 || !codes.every(isDrcKeyCode) || new Set(codes).size !== codes.length) {
        throw new IpcValidationError('按键快照无效')
      }
      renew.pressedCodes = [...codes]
    }
    if (request.axes !== undefined) {
      const axes = requirePlainRequest(request.axes, '杆量')
      requireOnlyKeys(axes, ['roll', 'pitch', 'throttle', 'yaw'], '杆量')
      const axis = (value: unknown) => {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < -1 || value > 1) throw new IpcValidationError('杆量必须是 -1 到 1 之间的数')
        return value
      }
      renew.axes = { roll: axis(axes.roll), pitch: axis(axes.pitch), throttle: axis(axes.throttle), yaw: axis(axes.yaw) }
    }
    if (request.deadman !== undefined) renew.deadman = requireBoolean(request.deadman, '按住状态')
    return renew
  }
  if (action === 'arm' || action === 'exit' || action === 'pause' || action === 'stop' || action === 'landing' || action === 'release') {
    return { action, sessionId }
  }
  throw new IpcValidationError('DRC 模拟动作无效')
}

// 真实链路不接受一步进入：进入只能走 prepare-enter → enter 两步确认。
export const validateDrcLinkAction = (value: unknown): DrcLinkRequest => {
  const request = validateDrcSimulation(value)
  if (request.action === 'start') throw new IpcValidationError('真实 DRC 须先准备进入并确认')
  return request
}

export const validateDrcPrepareEnter = (value: unknown): DrcPrepareEnterRequest => {
  const request = requirePlainRequest(value, 'DRC 进入请求')
  requireOnlyKeys(request, ['profileId', 'gatewaySn', 'brokerProfileId', 'osdFrequency', 'hsiFrequency'], 'DRC 进入请求')
  return {
    profileId: validateProfileId(request.profileId),
    gatewaySn: requireGatewaySn(request.gatewaySn),
    brokerProfileId: validateProfileId(request.brokerProfileId),
    osdFrequency: requireInteger(request.osdFrequency, 'OSD 频率', 1, 30),
    hsiFrequency: requireInteger(request.hsiFrequency, 'HSI 频率', 1, 30),
  }
}

export const validateDrcConfirmId = (value: unknown): string => requireOpaqueId(value, '确认 ID')

export const validateFlyToTaskId = (value: unknown): string => requireOpaqueId(value, '任务 ID')

const requireRange = (value: unknown, label: string, min: number, max: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new IpcValidationError(`${label}必须在 ${min} 到 ${max} 之间`)
  }
  return value
}

// 指点飞行准备：只收固定结构的单点目标（WGS84 椭球高）与整数速度；任务 ID 与 Topic 由主进程生成或解析。
// 一键结束：只收机场与本工具任务 ID，不带任何载荷。
export const validateFlyToStop = (value: unknown): FlyToStopRequest => {
  const request = requirePlainRequest(value, '结束指点飞行请求')
  requireOnlyKeys(request, ['profileId', 'gatewaySn', 'taskId'], '结束指点飞行请求')
  return { profileId: validateProfileId(request.profileId), gatewaySn: requireGatewaySn(request.gatewaySn), taskId: validateFlyToTaskId(request.taskId) }
}

export const validateFlyToPrepare = (value: unknown): FlyToPrepareRequest => {
  const request = requirePlainRequest(value, '指点飞行请求')
  const kind = request.kind
  const base = { profileId: validateProfileId(request.profileId), gatewaySn: requireGatewaySn(request.gatewaySn) }
  if (kind !== 'start' && kind !== 'update') throw new IpcValidationError('指点飞行动作无效')
  requireOnlyKeys(request, kind === 'start' ? ['kind', 'profileId', 'gatewaySn', 'target', 'maxSpeed'] : ['kind', 'profileId', 'gatewaySn', 'taskId', 'target', 'maxSpeed'], '指点飞行请求')
  const raw = requirePlainRequest(request.target, '目标点')
  requireOnlyKeys(raw, ['latitude', 'longitude', 'height'], '目标点')
  const target = {
    latitude: requireRange(raw.latitude, '纬度', -90, 90),
    longitude: requireRange(raw.longitude, '经度', -180, 180),
    height: requireRange(raw.height, '椭球高', 2, 10_000),
  }
  const maxSpeed = requireInteger(request.maxSpeed, '最大速度', 1, 15)
  return kind === 'start' ? { kind, ...base, target, maxSpeed } : { kind, ...base, taskId: validateFlyToTaskId(request.taskId), target, maxSpeed }
}

const validateArchiveVideo = (value: unknown): DeviceArchiveVideo => {
  const video = requireRecord(value, '档案视频源')
  const videoIndex = requireString(video.videoIndex, '视频源下标', { maxBytes: 256 }).trim()
  const videoType = requireString(video.videoType, '镜头类型', { maxBytes: 256 }).trim()
  const switchableVideoTypes = requireArray(video.switchableVideoTypes, '可切换镜头', 32).map((type) =>
    requireString(type, '镜头类型', { maxBytes: 256 }).trim(),
  )
  return { videoIndex, videoType, switchableVideoTypes }
}

const validateArchiveCamera = (value: unknown): DeviceArchiveCamera => {
  const camera = requireRecord(value, '相机档案')
  const availableVideoNumber = camera.availableVideoNumber === undefined
    ? undefined
    : requireFiniteNumber(camera.availableVideoNumber, '可用视频路数')
  const coexistVideoNumberMax = camera.coexistVideoNumberMax === undefined
    ? undefined
    : requireFiniteNumber(camera.coexistVideoNumberMax, '最大并发视频路数')
  return {
    gatewaySn: requireString(camera.gatewaySn, '相机网关 SN').trim(),
    sourceSn: requireString(camera.sourceSn, '相机设备 SN').trim(),
    cameraIndex: requireString(camera.cameraIndex, '相机下标', { maxBytes: 256 }).trim(),
    availableVideoNumber,
    coexistVideoNumberMax,
    videos: requireArray(camera.videos, '相机视频源', MAX_ARCHIVE_VIDEOS).map(validateArchiveVideo),
  }
}

const validateDeviceArchive = (value: unknown, profileId: string): DeviceArchive => {
  const archive = requireRecord(value, '设备档案')
  if (validateProfileId(archive.profileId) !== profileId) throw new IpcValidationError('设备档案不属于当前连接')
  if (archive.type !== 'dock' && archive.type !== 'aircraft' && archive.type !== 'pilot') {
    throw new IpcValidationError('档案设备类型无效')
  }
  let identity: DeviceArchive['identity']
  if (archive.identity !== undefined) {
    const rawIdentity = requireRecord(archive.identity, '设备产品标识')
    identity = {
      domain: requireString(rawIdentity.domain, '产品领域', { maxBytes: 64 }).trim(),
      productType: requireInteger(rawIdentity.productType, '产品类型', 0, MAX_DEVICE_PRODUCT_TYPE),
      productSubType: requireInteger(rawIdentity.productSubType, '产品子类型', 0, 65_535),
      channelIndex: rawIdentity.channelIndex === undefined
        ? undefined
        : requireString(rawIdentity.channelIndex, '产品通道', { maxBytes: 256 }).trim(),
      thingVersion: rawIdentity.thingVersion === undefined
        ? undefined
        : requireString(rawIdentity.thingVersion, '物模型版本', { maxBytes: 256 }).trim(),
    }
  }
  return {
    profileId,
    sn: requireString(archive.sn, '档案设备 SN').trim(),
    gatewaySn: archive.gatewaySn === undefined ? undefined : requireString(archive.gatewaySn, '档案网关 SN').trim(),
    type: archive.type,
    name: requireString(archive.name, '档案设备名称').trim(),
    identity,
    modelKey: archive.modelKey === undefined ? undefined : requireString(archive.modelKey, '设备型号标识', { maxBytes: 256 }).trim(),
    firmwareVersion: archive.firmwareVersion === undefined
      ? undefined
      : requireString(archive.firmwareVersion, '固件版本', { maxBytes: 256 }).trim(),
    cameras: requireArray(archive.cameras, '相机档案', MAX_ARCHIVE_CAMERAS).map(validateArchiveCamera),
    updatedAt: requireFiniteNumber(archive.updatedAt, '档案更新时间'),
    lastReportedAt: archive.lastReportedAt === undefined
      ? undefined
      : requireFiniteNumber(archive.lastReportedAt, '档案最后上报时间'),
  }
}

export const validateDeviceArchives = (rawProfileId: unknown, value: unknown): DeviceArchive[] => {
  requireSerializedSize(value, '设备档案', MAX_PROFILE_DOCUMENT_BYTES)
  const profileId = validateProfileId(rawProfileId)
  const archives = requireArray(value, '设备档案', MAX_DEVICES).map((archive) => validateDeviceArchive(archive, profileId))
  if (new Set(archives.map((archive) => archive.sn)).size !== archives.length) {
    throw new IpcValidationError('设备档案中存在重复 SN')
  }
  return archives
}

export const validateSessionPassword = (value: unknown): string | undefined => {
  if (value === undefined) return undefined
  return requireString(value, '临时密码', {
    allowEmpty: true,
    allowNullCharacter: true,
    maxBytes: MAX_TOPIC_BYTES,
  })
}

const MAX_MAP_MIN_ZOOM = 0
const MAX_MAP_MAX_ZOOM = 22
const MAX_MAP_HEADERS = 16
// 这些请求头由协议层接管，允许用户覆盖会破坏响应语义
const RESERVED_MAP_HEADER_NAMES = new Set([
  'host',
  'connection',
  'content-length',
  'content-encoding',
  'transfer-encoding',
  'upgrade',
])

const requireAbsolutePath = (value: string, label: string): string => {
  if (!isAbsolute(value)) throw new IpcValidationError(`${label}必须是绝对路径`)
  return value
}

export const validateMapTileSourceId = (value: unknown): string => {
  const sourceId = requireString(value, '底图源 ID', { maxBytes: MAX_PROFILE_ID_BYTES }).trim()
  // ID 会作为 map-tile URL 的路径段，必须限制字符集
  if (!/^[A-Za-z0-9_-]+$/.test(sourceId)) throw new IpcValidationError('底图源 ID 无效')
  return sourceId
}

/**
 * 校验 URL 模板类型的底图源：模板必须能解析为 HTTP/HTTPS URL，且包含 {z}、{x}、{y} 三个占位符。
 *
 * @param urlTemplate 已去除首尾空白的 URL 模板
 * @returns 无返回值，校验失败时抛出 IpcValidationError
 */
export const validateMapTileSourceUrlTemplate = (urlTemplate: string): void => {
  let parsedTemplate: URL
  try {
    parsedTemplate = new URL(urlTemplate.replace(/\{[a-z]+\}/gi, '0'))
  } catch {
    throw new IpcValidationError('URL 模板格式无效')
  }
  if (parsedTemplate.protocol !== 'http:' && parsedTemplate.protocol !== 'https:') {
    throw new IpcValidationError('URL 模板仅支持 HTTP 或 HTTPS')
  }
  for (const placeholder of ['{z}', '{x}', '{y}']) {
    if (!urlTemplate.includes(placeholder)) {
      throw new IpcValidationError(`URL 模板必须包含 ${placeholder} 占位符`)
    }
  }
}

/**
 * 校验本地瓦片源的路径：必须是绝对路径，mbtiles 类型还要求以 .mbtiles 结尾。
 *
 * @param kind 底图源类型
 * @param path 已去除首尾空白的本地路径
 * @returns 无返回值，校验失败时抛出 IpcValidationError
 */
export const validateMapTileSourceLocalPath = (kind: MapTileSourceKind, path: string): void => {
  requireAbsolutePath(path, '本地路径')
  if (kind === 'mbtiles' && !path.toLowerCase().endsWith('.mbtiles')) {
    throw new IpcValidationError('MBTiles 路径必须以 .mbtiles 结尾')
  }
}

/**
 * 校验自定义请求头：每项必须是对象，名称只能由 token 字符组成且不能占用协议保留名称，值不能包含换行。
 *
 * @param value 渲染进程传入的原始请求头数组
 * @returns 校验后的请求头数组，名称已去除首尾空白
 */
export const validateMapTileSourceHeaders = (value: unknown): MapTileSourceHeader[] => {
  const rawHeaders = requireArray(value, '自定义请求头', MAX_MAP_HEADERS)
  return rawHeaders.map((entry, index) => {
    const header = requireRecord(entry, `自定义请求头 ${index + 1}`)
    const headerName = requireString(header.name, `自定义请求头 ${index + 1} 名称`, { maxBytes: 256 }).trim()
    if (!/^[A-Za-z0-9-]+$/.test(headerName)) {
      throw new IpcValidationError(`自定义请求头 ${index + 1} 名称无效`)
    }
    if (RESERVED_MAP_HEADER_NAMES.has(headerName.toLowerCase())) {
      throw new IpcValidationError(`自定义请求头 ${index + 1} 使用了保留名称：${headerName}`)
    }
    const headerValue = requireString(header.value, `自定义请求头 ${index + 1} 值`, {
      allowEmpty: true,
      allowNullCharacter: true,
      maxBytes: 4_096,
    })
    if (/[\r\n]/.test(headerValue)) {
      throw new IpcValidationError(`自定义请求头 ${index + 1} 值不能包含换行`)
    }
    return { name: headerName, value: headerValue }
  })
}

/**
 * 校验来源类型与图层的配对关系及各类型的字段要求：
 * - terrain-ion / terrain-arcgis 只能挂在地形层，不要求 urlTemplate 与 path；
 * - terrain-url 只能挂在地形层，且必须提供非空的 HTTP/HTTPS 根地址；
 * - 既有影像三类不能挂到地形层，urlTemplate / path 规则沿用原校验。
 *
 * @param kind 底图源类型
 * @param layer 图层类型
 * @param urlTemplate 已去除首尾空白的 URL 模板
 * @param path 已去除首尾空白的本地路径
 * @returns 无返回值，校验失败时抛出 IpcValidationError
 */
export const validateMapTileSourceKind = (
  kind: MapTileSourceKind,
  layer: MapLayerKind,
  urlTemplate: string,
  path: string,
): void => {
  if (kind === 'url-template') {
    if (layer === 'terrain') throw new IpcValidationError('地形源必须使用 terrain-* 类型')
    validateMapTileSourceUrlTemplate(urlTemplate)
    return
  }
  if (kind === 'directory' || kind === 'mbtiles') {
    if (layer === 'terrain') throw new IpcValidationError('地形源必须使用 terrain-* 类型')
    validateMapTileSourceLocalPath(kind, path)
    return
  }
  // 以下为 terrain-* 三类：必须挂在地形层
  if (layer !== 'terrain') throw new IpcValidationError('底图源图层类型必须为 terrain')
  if (kind !== 'terrain-url') return
  // terrain-url 复用 urlTemplate 字段存放地形服务根地址，必须是完整的 HTTP/HTTPS URL
  if (!urlTemplate) throw new IpcValidationError('地形源必须提供 HTTP 或 HTTPS 根地址')
  let parsedRoot: URL
  try {
    parsedRoot = new URL(urlTemplate)
  } catch {
    throw new IpcValidationError('地形源必须提供 HTTP 或 HTTPS 根地址')
  }
  if (parsedRoot.protocol !== 'http:' && parsedRoot.protocol !== 'https:') {
    throw new IpcValidationError('地形源必须提供 HTTP 或 HTTPS 根地址')
  }
}

export const validateMapTileSource = (value: unknown): MapTileSource => {
  const source = requireRecord(value, '底图源配置')
  // 新建的底图源 id 为空，由 Store 在保存时分配
  const id = source.id === '' ? '' : validateMapTileSourceId(source.id)
  const name = requireString(source.name, '底图源名称', { maxBytes: 256 })

  if (source.layer !== 'imagery' && source.layer !== 'terrain') {
    throw new IpcValidationError('底图源图层类型无效')
  }
  const layer = source.layer

  if (source.kind !== 'url-template' && source.kind !== 'directory' && source.kind !== 'mbtiles'
    && source.kind !== 'terrain-ion' && source.kind !== 'terrain-arcgis' && source.kind !== 'terrain-url') {
    throw new IpcValidationError('底图源类型无效')
  }
  const kind = source.kind

  const urlTemplate = requireString(source.urlTemplate, 'URL 模板', { allowEmpty: true, maxBytes: 4_096 }).trim()
  const path = requireString(source.path, '本地路径', { allowEmpty: true, maxBytes: 4_096 }).trim()

  validateMapTileSourceKind(kind, layer, urlTemplate, path)

  const headers = validateMapTileSourceHeaders(source.headers)

  if (source.coordinateSystem !== 'wgs84' && source.coordinateSystem !== 'gcj02' && source.coordinateSystem !== 'bd09') {
    throw new IpcValidationError('底图坐标系无效')
  }
  const coordinateSystem = source.coordinateSystem

  const minZoom = requireInteger(source.minZoom, '最小缩放级别', MAX_MAP_MIN_ZOOM, MAX_MAP_MAX_ZOOM)
  const maxZoom = requireInteger(source.maxZoom, '最大缩放级别', MAX_MAP_MIN_ZOOM, MAX_MAP_MAX_ZOOM)
  if (maxZoom < minZoom) throw new IpcValidationError('最大缩放级别不能小于最小缩放级别')

  if (source.tileSize !== 256 && source.tileSize !== 512) {
    throw new IpcValidationError('瓦片边长只能是 256 或 512')
  }
  const tileSize = source.tileSize

  const tileExtension = requireString(source.tileExtension, '瓦片扩展名', { allowEmpty: true, maxBytes: 16 }).trim()
  if (tileExtension && !/^[A-Za-z0-9]+$/.test(tileExtension)) {
    throw new IpcValidationError('瓦片扩展名只能包含字母和数字')
  }

  const attribution = requireString(source.attribution, '版权署名', { allowEmpty: true, maxBytes: 512 })
  requireOptionalBoolean(source.isDefault, '默认底图标记')
  const apiKey = requireString(source.apiKey ?? '', 'API Key', {
    allowEmpty: true,
    allowNullCharacter: true,
    maxBytes: 4_096,
  })
  requireOptionalBoolean(source.hasApiKey, '已保存 API Key 标记')
  requireOptionalBoolean(source.clearApiKey, '清除 API Key 标记')
  const createdAt = requireFiniteNumber(source.createdAt, '创建时间')
  const updatedAt = requireFiniteNumber(source.updatedAt, '更新时间')

  return {
    id,
    name,
    layer,
    kind,
    urlTemplate,
    path,
    headers,
    coordinateSystem,
    minZoom,
    maxZoom,
    tileSize,
    tileExtension,
    attribution,
    isDefault: source.isDefault as boolean | undefined,
    apiKey,
    hasApiKey: source.hasApiKey as boolean | undefined,
    clearApiKey: source.clearApiKey as boolean | undefined,
    createdAt,
    updatedAt,
  }
}

export const validateWebDavConfig = (value: unknown): WebDavConfig => {
  const config = requireRecord(value, 'WebDAV 配置')
  const endpoint = requireString(config.endpoint, 'WebDAV 端点地址').trim()
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    throw new IpcValidationError('WebDAV 端点地址无效')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new IpcValidationError('WebDAV 端点仅支持 HTTP 或 HTTPS')
  }
  if (url.username || url.password) throw new IpcValidationError('请勿在 WebDAV 地址中包含用户名或密码')
  if (config.authType !== 'basic' && config.authType !== 'digest' && config.authType !== 'token') {
    throw new IpcValidationError('WebDAV 认证方式无效')
  }
  const username = requireString(config.username, 'WebDAV 用户名', {
    allowEmpty: config.authType === 'token',
    maxBytes: 1_024,
  }).trim()
  const secret = requireString(config.secret, config.authType === 'token' ? 'Token' : '密码', {
    allowEmpty: true,
    allowNullCharacter: true,
    maxBytes: 65_535,
  })
  requireOptionalBoolean(config.hasStoredSecret, '已保存 WebDAV 密钥标记')
  requireOptionalBoolean(config.clearStoredSecret, '清除 WebDAV 密钥标记')
  const rejectUnauthorized = requireBoolean(config.rejectUnauthorized, 'WebDAV 证书校验')
  const autoSync = config.autoSync === undefined
    ? true
    : requireBoolean(config.autoSync, 'WebDAV 自动同步')
  const syncStrategy = config.syncStrategy === undefined ? 'smart-merge' : config.syncStrategy
  if (syncStrategy !== 'smart-merge' && syncStrategy !== 'cloud-first' && syncStrategy !== 'local-first') {
    throw new IpcValidationError('WebDAV 同步策略无效')
  }
  const updatedAt = requireFiniteNumber(config.updatedAt, 'WebDAV 配置更新时间')
  return {
    endpoint: url.toString(),
    authType: config.authType,
    username,
    secret,
    hasStoredSecret: config.hasStoredSecret as boolean | undefined,
    clearStoredSecret: config.clearStoredSecret as boolean | undefined,
    rejectUnauthorized,
    autoSync,
    syncStrategy,
    updatedAt,
  }
}

export const validateWebDavSyncRequest = (value: unknown): WebDavSyncRequest => {
  requireSerializedSize(value, 'WebDAV 备份数据', MAX_WEBDAV_BACKUP_BYTES)
  const request = requireRecord(value, 'WebDAV 同步请求')
  const rawStorage = requireRecord(request.rendererStorage, '渲染进程数据')
  const rendererStorage: Record<string, string> = {}
  for (const [key, rawValue] of Object.entries(rawStorage)) {
    if (!ALLOWED_RENDERER_STORAGE_KEYS.has(key)) throw new IpcValidationError(`不支持备份本地数据项：${key}`)
    rendererStorage[key] = requireString(rawValue, key, {
      allowEmpty: true,
      allowNullCharacter: true,
      maxBytes: MAX_WEBDAV_BACKUP_BYTES,
    })
  }
  return { rendererStorage }
}

export const validateWebDavVersionId = (value: unknown): string => {
  const id = requireString(value, 'WebDAV 版本 ID', { maxBytes: 256 }).trim()
  if (!/^v\d{6}-\d{13}-[a-f0-9-]{36}\.djibak$/i.test(id)) {
    throw new IpcValidationError('WebDAV 版本 ID 无效')
  }
  return id
}

export const validateTopic = (value: unknown, label = 'Topic'): string => {
  const topic = requireString(value, label, { maxBytes: MAX_TOPIC_BYTES }).trim()
  return topic
}

export const validateQos = (value: unknown): MqttQos => {
  if (value !== 0 && value !== 1 && value !== 2) throw new IpcValidationError('QoS 必须是 0、1 或 2')
  return value
}

export const validateWhepOfferRequest = (value: unknown): WhepOfferRequest => {
  const request = requireRecord(value, 'WHEP 请求')
  const rawUrl = requireString(request.url, 'WHEP URL', { maxBytes: 4_096 }).trim()
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new IpcValidationError('WHEP URL 无效')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new IpcValidationError('WHEP URL 仅支持 HTTP 或 HTTPS')
  if (url.username || url.password) throw new IpcValidationError('WHEP URL 不能包含认证信息')
  const sdp = requireString(request.sdp, 'WHEP SDP', { maxBytes: MAX_WHEP_SDP_BYTES })
  if (!sdp.trimStart().startsWith('v=')) throw new IpcValidationError('WHEP SDP 格式无效')
  return { url: url.toString(), sdp }
}

export const validateRtmpRelayStartRequest = (value: unknown): RtmpRelayStartRequest => {
  const request = requireRecord(value, 'RTMP 播放请求')
  const rawUrl = requireString(request.url, 'RTMP URL', { maxBytes: 4_096 }).trim()
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new IpcValidationError('RTMP URL 无效')
  }
  if (url.protocol !== 'rtmp:' && url.protocol !== 'rtmps:') {
    throw new IpcValidationError('RTMP 播放仅支持 RTMP 或 RTMPS URL')
  }
  return { url: url.toString() }
}

export const validateRtmpRelayId = (value: unknown): string => {
  const relayId = requireString(value, 'RTMP relay ID', { maxBytes: 64 }).trim()
  if (!/^[a-f0-9-]+$/.test(relayId)) throw new IpcValidationError('RTMP relay ID 无效')
  return relayId
}

export const validateSeiParserStartRequest = (value: unknown): SeiParserStartRequest => {
  const request = requireRecord(value, 'SEI 解析请求')
  const streamId = requireString(request.streamId, '视频流 ID', { maxBytes: 512 }).trim()
  if (request.source !== 'local-zlm' && request.source !== 'secret-ems') {
    throw new IpcValidationError('SEI 来源无效')
  }
  const rawUrl = requireString(request.url, 'SEI URL', { maxBytes: 4_096 }).trim()
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new IpcValidationError('SEI URL 无效')
  }
  if (url.username || url.password) throw new IpcValidationError('SEI URL 不能包含认证信息')
  if (url.hash) throw new IpcValidationError('SEI URL 不能包含片段')
  if (request.source === 'local-zlm') {
    if (url.protocol !== 'rtsp:') throw new IpcValidationError('本地 SEI 解析仅支持 RTSP URL')
    if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost' && url.hostname !== '[::1]') {
      throw new IpcValidationError('本地 SEI 解析仅支持本地 ZLMediaKit')
    }
  } else {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new IpcValidationError('SecretEMS SEI 仅支持 HTTP 或 HTTPS URL')
    }
    const diagnosticPath = url.pathname === '/easyMedia/api/sei/events'
    const deviceMatch = /^\/easyMedia\/api\/sei\/devices\/([^/]+)\/events$/.exec(url.pathname)
    let devicePath = false
    if (deviceMatch) {
      try {
        devicePath = /^[A-Za-z0-9_.-]{1,128}$/.test(decodeURIComponent(deviceMatch[1]))
      } catch {
        devicePath = false
      }
    }
    if (!diagnosticPath && !devicePath) throw new IpcValidationError('SecretEMS SEI 接口路径无效')
    if (diagnosticPath) {
      const appName = url.searchParams.get('app') ?? ''
      const streamName = url.searchParams.get('stream') ?? ''
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(appName) || !/^[A-Za-z0-9_.-]{1,128}$/.test(streamName)) {
        throw new IpcValidationError('SecretEMS SEI app 或 stream 无效')
      }
    }
  }
  return { streamId, url: url.toString(), source: request.source }
}

export const validateSeiParserId = (value: unknown): string => {
  const sessionId = requireString(value, 'SEI parser ID', { maxBytes: 64 }).trim()
  if (!/^[a-f0-9-]+$/.test(sessionId)) throw new IpcValidationError('SEI parser ID 无效')
  return sessionId
}

export const validateSeiMessageDetailRequest = (value: unknown): SeiMessageDetailRequest => {
  const request = requireRecord(value, 'SEI 消息详情请求')
  const sessionId = validateSeiParserId(request.sessionId)
  const messageId = requireString(request.messageId, 'SEI message ID', { maxBytes: 128 }).trim()
  if (!/^[A-Za-z0-9_.:-]+$/.test(messageId)) throw new IpcValidationError('SEI message ID 无效')
  return { sessionId, messageId }
}

export const validateMediaServerProfile = (value: unknown): MediaServerProfile => {
  const profile = requireRecord(value, '媒体服务配置')
  const id = validateProfileId(profile.id)
  const name = requireString(profile.name, '媒体服务名称', { maxBytes: 256 })
  if (profile.kind !== 'local-zlm' && profile.kind !== 'remote-zlm' && profile.kind !== 'remote-srs' && profile.kind !== 'remote-easymedia') {
    throw new IpcValidationError('媒体服务类型无效')
  }
  const kind = profile.kind
  const host = requireString(profile.host, '媒体服务主机', { maxBytes: 512 })
  if (profile.apiProtocol !== 'http' && profile.apiProtocol !== 'https') throw new IpcValidationError('API 协议无效')
  if (profile.httpProtocol !== 'http' && profile.httpProtocol !== 'https') throw new IpcValidationError('播放协议无效')
  const apiProtocol = profile.apiProtocol
  const httpProtocol = profile.httpProtocol
  const apiPort = requireInteger(profile.apiPort, 'API 端口', 1, 65_535)
  const httpPort = requireInteger(profile.httpPort, 'HTTP 端口', 1, 65_535)
  const rtmpPort = requireInteger(profile.rtmpPort, 'RTMP 端口', 1, 65_535)
  const rtspPort = requireInteger(profile.rtspPort, 'RTSP 端口', 0, 65_535)
  const webrtcPort = requireInteger(profile.webrtcPort, 'WebRTC 端口', kind === 'local-zlm' ? 1 : 0, 65_535)
  if (profile.kind === 'local-zlm' && profile.apiPort !== profile.httpPort) {
    throw new IpcValidationError('本地 ZLMediaKit 的 API 端口必须与 HTTP 端口一致')
  }
  if (profile.kind === 'remote-easymedia') {
    if (profile.rtspPort !== 0) throw new IpcValidationError('SecretEMS 不开放 RTSP 端口')
    if (profile.apiPort !== profile.httpPort || profile.apiProtocol !== profile.httpProtocol) {
      throw new IpcValidationError('SecretEMS 的 WHIP/WHEP 协议和端口必须保持一致')
    }
  }
  const secret = requireString(profile.secret, 'API 密钥', { allowEmpty: true, allowNullCharacter: true, maxBytes: 4_096 })
  requireOptionalBoolean(profile.isDefault, '默认媒体服务标记')
  requireOptionalBoolean(profile.hasStoredSecret, '已保存 API 密钥标记')
  requireOptionalBoolean(profile.clearStoredSecret, '清除 API 密钥标记')
  const createdAt = requireFiniteNumber(profile.createdAt, '创建时间')
  const updatedAt = requireFiniteNumber(profile.updatedAt, '更新时间')
  return {
    id,
    name,
    kind,
    host,
    apiProtocol,
    apiPort,
    httpProtocol,
    httpPort,
    rtmpPort,
    rtspPort,
    // SecretEMS 通过 WHIP/WHEP 直接承载媒体，不使用独立的 WebRTC 媒体端口
    webrtcPort: kind === 'remote-easymedia' ? 0 : webrtcPort,
    secret,
    isDefault: profile.isDefault as boolean | undefined,
    hasStoredSecret: profile.hasStoredSecret as boolean | undefined,
    clearStoredSecret: profile.clearStoredSecret as boolean | undefined,
    createdAt,
    updatedAt,
  }
}

export const validateObjectStorageProfile = (value: unknown): ObjectStorageProfile => {
  const profile = requireRecord(value, '对象存储配置')
  const id = validateProfileId(profile.id)
  const name = requireString(profile.name, '对象存储名称', { maxBytes: 256 })
  if (profile.provider !== 'ali' && profile.provider !== 'aws' && profile.provider !== 'minio') {
    throw new IpcValidationError('对象存储厂商无效')
  }
  const provider = profile.provider
  const bucket = requireString(profile.bucket, 'Bucket', { maxBytes: 1_024 })
  const region = requireString(profile.region, 'Region', { allowEmpty: provider === 'minio', maxBytes: 1_024 })
  const endpoint = requireString(profile.endpoint, 'Endpoint', { maxBytes: 4_096 }).trim()
  let parsedEndpoint: URL
  try {
    parsedEndpoint = new URL(endpoint)
  } catch {
    throw new IpcValidationError('Endpoint URL 无效')
  }
  if (parsedEndpoint.protocol !== 'http:' && parsedEndpoint.protocol !== 'https:') {
    throw new IpcValidationError('Endpoint 仅支持 HTTP 或 HTTPS')
  }
  if (parsedEndpoint.username || parsedEndpoint.password) throw new IpcValidationError('Endpoint 不能包含认证信息')
  const accessKeyId = requireString(profile.accessKeyId, 'Access Key ID', { maxBytes: 4_096 })
  const accessKeySecret = requireString(profile.accessKeySecret, 'Access Key Secret', {
    allowEmpty: true,
    allowNullCharacter: true,
    maxBytes: 65_535,
  })
  const securityToken = requireString(profile.securityToken, 'Security Token', {
    allowEmpty: true,
    allowNullCharacter: true,
    maxBytes: 65_535,
  })
  requireOptionalBoolean(profile.hasStoredAccessKeySecret, '已保存 Access Key Secret 标记')
  requireOptionalBoolean(profile.hasStoredSecurityToken, '已保存 Security Token 标记')
  requireOptionalBoolean(profile.clearStoredAccessKeySecret, '清除 Access Key Secret 标记')
  requireOptionalBoolean(profile.clearStoredSecurityToken, '清除 Security Token 标记')
  const createdAt = requireFiniteNumber(profile.createdAt, '创建时间')
  const updatedAt = requireFiniteNumber(profile.updatedAt, '更新时间')
  return {
    id,
    name,
    provider,
    bucket,
    region,
    endpoint,
    accessKeyId,
    accessKeySecret,
    securityToken,
    hasStoredAccessKeySecret: profile.hasStoredAccessKeySecret as boolean | undefined,
    hasStoredSecurityToken: profile.hasStoredSecurityToken as boolean | undefined,
    clearStoredAccessKeySecret: profile.clearStoredAccessKeySecret as boolean | undefined,
    clearStoredSecurityToken: profile.clearStoredSecurityToken as boolean | undefined,
    createdAt,
    updatedAt,
  }
}

export const validateFirmwareUploadRequest = (value: unknown): FirmwareUploadRequest => {
  const request = requireRecord(value, '固件上传请求')
  const selectionToken = requireString(request.selectionToken, '固件选择令牌', { maxBytes: 256 }).trim()
  const objectStorageProfileId = validateProfileId(request.objectStorageProfileId)
  const objectKey = requireString(request.objectKey, '对象 Key', { maxBytes: 2_048 }).trim()
  return { selectionToken, objectStorageProfileId, objectKey }
}

export const validateSpeakerAudioRecordingRequest = (value: unknown): SpeakerAudioRecordingRequest => {
  const request = requireRecord(value, '语音录音请求')
  requireOnlyKeys(request, ['fileName', 'data'], '语音录音请求')
  const fileName = requireString(request.fileName, '录音文件名', { maxBytes: 128 }).trim()
  if (!/^[A-Za-z0-9._-]+\.wav$/i.test(fileName)) throw new IpcValidationError('录音文件名必须是 WAV 文件')
  if (!(request.data instanceof Uint8Array)) throw new IpcValidationError('录音数据格式无效')
  if (!request.data.byteLength) throw new IpcValidationError('录音数据为空')
  if (request.data.byteLength > MAX_SPEAKER_RECORDING_BYTES) throw new IpcValidationError('录音数据不能超过 16 MiB')
  const header = request.data.subarray(0, 12)
  if (
    header.byteLength < 12
    || Buffer.from(header.subarray(0, 4)).toString('ascii') !== 'RIFF'
    || Buffer.from(header.subarray(8, 12)).toString('ascii') !== 'WAVE'
  ) throw new IpcValidationError('录音数据不是有效的 WAV 文件')
  return { fileName, data: request.data }
}

export const validateRemoteLogUploadRequest = (value: unknown): RemoteLogUploadRequest => {
  const request = requireRecord(value, '远程日志上传请求')
  requireOnlyKeys(
    request,
    ['profileId', 'gatewaySn', 'objectStorageProfileId', 'files', 'objectKeys'],
    '远程日志上传请求',
  )
  const profileId = validateProfileId(request.profileId)
  const gatewaySn = requireString(request.gatewaySn, '机场 SN', { maxBytes: 128 }).trim()
  if (!/^[A-Za-z0-9_-]+$/.test(gatewaySn)) throw new IpcValidationError('机场 SN 格式无效')
  const objectStorageProfileId = validateProfileId(request.objectStorageProfileId)
  const rawFiles = requireArray(request.files, '远程日志文件', MAX_REMOTE_LOG_FILES)
  if (!rawFiles.length) throw new IpcValidationError('请至少选择一个远程日志文件')

  const files = rawFiles.map((value, index) => {
    const file = requireRecord(value, `远程日志文件 ${index + 1}`)
    requireOnlyKeys(file, ['module', 'bootIndex'], `远程日志文件 ${index + 1}`)
    const rawModule = file.module
    if (rawModule !== '0' && rawModule !== '3') {
      throw new IpcValidationError(`远程日志文件 ${index + 1} 的模块无效`)
    }
    const module = rawModule as RemoteLogModule
    return {
      module,
      bootIndex: requireInteger(
        file.bootIndex,
        `远程日志文件 ${index + 1} 的 Boot Index`,
        0,
        MAX_REMOTE_LOG_BOOT_INDEX,
      ),
    }
  })

  const rawObjectKeys = requireRecord(request.objectKeys, '远程日志对象 Key')
  requireOnlyKeys(rawObjectKeys, ['0', '3'], '远程日志对象 Key')
  const objectKeys: Partial<Record<RemoteLogModule, string>> = {}
  for (const module of new Set<RemoteLogModule>(files.map((file) => file.module))) {
    const label = module === '0' ? '飞行器对象 Key' : '机场对象 Key'
    const rawObjectKey = requireString(rawObjectKeys[module], label, { maxBytes: 1_024 })
    try {
      objectKeys[module] = normalizeRemoteLogObjectKey(rawObjectKey)
    } catch (error) {
      throw new IpcValidationError(error instanceof Error ? error.message : String(error))
    }
  }

  return { profileId, gatewaySn, objectStorageProfileId, files, objectKeys }
}

const validateDevice = (value: unknown): DjiDevice => {
  const device = requireRecord(value, '设备')
  const id = requireString(device.id, '设备 ID', { maxBytes: MAX_PROFILE_ID_BYTES })
  const name = requireString(device.name, '设备名称')
  const sn = requireString(device.sn, '设备 SN')
  if (device.type !== 'dock' && device.type !== 'aircraft' && device.type !== 'pilot') {
    throw new IpcValidationError('设备类型无效')
  }
  if (device.provider !== undefined && device.provider !== 'dji' && device.provider !== 'superdock') {
    throw new IpcValidationError('设备厂商无效')
  }
  if (device.type !== 'dock' && device.provider === 'superdock') {
    throw new IpcValidationError('SuperDock 厂商仅适用于机场设备')
  }
  if (
    device.dockModel !== undefined
    && device.dockModel !== 'dock2'
    && device.dockModel !== 'dock3'
    && device.dockModel !== 's22m300'
    && device.dockModel !== 's2201'
    && device.dockModel !== 's2301'
    && device.dockModel !== 's24m350'
    && device.dockModel !== 's24m350s'
    && device.dockModel !== 's24m3'
    && device.dockModel !== 's24m4'
    && device.dockModel !== 's25m4'
    && device.dockModel !== 's25m400'
    && device.dockModel !== 's25m400s'
    && device.dockModel !== 'other'
  ) {
    throw new IpcValidationError('机场型号无效')
  }
  if (device.type !== 'dock' && device.dockModel !== undefined) {
    throw new IpcValidationError('非机场设备不能设置机场型号')
  }
  const superDockModels = new Set([
    's22m300', 's2201', 's2301', 's24m350', 's24m350s',
    's24m3', 's24m4', 's25m4', 's25m400', 's25m400s',
  ])
  if (device.provider === 'superdock' && device.dockModel !== undefined && device.dockModel !== 'other'
    && !superDockModels.has(String(device.dockModel))) {
    throw new IpcValidationError('SuperDock 厂商与机场型号不匹配')
  }
  if (device.provider === 'dji' && superDockModels.has(String(device.dockModel))) {
    throw new IpcValidationError('DJI 厂商与机场型号不匹配')
  }
  requireOptionalBoolean(device.enabled, '设备启用状态')
  const parentSn = device.parentSn === undefined ? undefined : requireString(device.parentSn, '父设备 SN')
  return {
    id,
    name,
    sn,
    type: device.type,
    provider: device.provider as DjiDevice['provider'],
    enabled: device.enabled as boolean | undefined,
    dockModel: device.dockModel as DjiDevice['dockModel'],
    parentSn,
  }
}

const validateSubscription = (value: unknown): TopicSubscription => {
  const subscription = requireRecord(value, '订阅')
  const id = requireString(subscription.id, '订阅 ID', { maxBytes: MAX_PROFILE_ID_BYTES })
  const topic = validateTopic(subscription.topic, '订阅 Topic')
  const qos = validateQos(subscription.qos)
  const enabled = requireBoolean(subscription.enabled, '订阅启用状态')
  if (subscription.source !== 'dji' && subscription.source !== 'superdock' && subscription.source !== 'custom') {
    throw new IpcValidationError('订阅来源无效')
  }
  return { id, topic, qos, enabled, source: subscription.source }
}

export const validateConnectionProfile = (value: unknown): ConnectionProfile => {
  requireSerializedSize(value, '连接配置', MAX_PROFILE_DOCUMENT_BYTES)
  const profile = requireRecord(value, '连接配置')
  const profileId = validateProfileId(profile.id)
  const name = requireString(profile.name, '连接名称')
  if (profile.protocol !== 'mqtt' && profile.protocol !== 'mqtts' && profile.protocol !== 'ws' && profile.protocol !== 'wss') {
    throw new IpcValidationError('MQTT 协议无效')
  }
  const protocol = profile.protocol
  const host = requireString(profile.host, 'Broker 地址')
  const port = requireInteger(profile.port, 'Broker 端口', 1, 65_535)
  const path = requireString(profile.path, 'WebSocket Path', { allowEmpty: true })
  const clientId = requireString(profile.clientId, 'Client ID', { maxBytes: MAX_CLIENT_ID_BYTES })
  const username = requireString(profile.username, '用户名', { allowEmpty: true })
  const password = requireString(profile.password, '密码', {
    allowEmpty: true,
    allowNullCharacter: true,
    maxBytes: MAX_TOPIC_BYTES,
  })
  requireOptionalBoolean(profile.hasStoredPassword, '已保存密码标记')
  requireOptionalBoolean(profile.clearStoredPassword, '清除密码标记')
  if (profile.mqttVersion !== '3.1.1' && profile.mqttVersion !== '5.0') {
    throw new IpcValidationError('MQTT 版本无效')
  }
  const mqttVersion = profile.mqttVersion
  const clean = requireBoolean(profile.clean, 'Clean Session')
  const keepalive = requireInteger(profile.keepalive, 'Keep Alive', 0, 65_535)
  const connectTimeout = requireInteger(profile.connectTimeout, '连接超时', 1, 3_600)
  const reconnectPeriod = requireInteger(profile.reconnectPeriod, '重连间隔', 0, 3_600)
  const rejectUnauthorized = requireBoolean(profile.rejectUnauthorized, '服务器证书校验')
  const caPath = requireString(profile.caPath, 'CA 证书路径', { allowEmpty: true })
  const certPath = requireString(profile.certPath, '客户端证书路径', { allowEmpty: true })
  const keyPath = requireString(profile.keyPath, '客户端私钥路径', { allowEmpty: true })
  const devices = requireArray(profile.devices, '设备', MAX_DEVICES).map(validateDevice)
  const subscriptions = requireArray(profile.subscriptions, '订阅', MAX_SUBSCRIPTIONS).map(validateSubscription)
  const createdAt = requireFiniteNumber(profile.createdAt, '创建时间')
  const updatedAt = requireFiniteNumber(profile.updatedAt, '更新时间')
  return {
    id: profileId,
    name,
    protocol,
    host,
    port,
    path,
    clientId,
    username,
    password,
    hasStoredPassword: profile.hasStoredPassword as boolean | undefined,
    clearStoredPassword: profile.clearStoredPassword as boolean | undefined,
    mqttVersion,
    clean,
    keepalive,
    connectTimeout,
    reconnectPeriod,
    rejectUnauthorized,
    caPath,
    certPath,
    keyPath,
    devices,
    subscriptions,
    createdAt,
    updatedAt,
  }
}

export const validatePublishRequest = (value: unknown): PublishRequest => {
  const request = requireRecord(value, '发布请求')
  const profileId = validateProfileId(request.profileId)
  const topic = validateTopic(request.topic, '发布 Topic')
  if (topic.endsWith('/drc/down')) throw new IpcValidationError('不能通过通用发布发送 DRC 下行报文')
  const payload = requireString(request.payload, '发布 Payload', {
    allowEmpty: true,
    allowNullCharacter: true,
    maxBytes: MAX_MQTT_PAYLOAD_BYTES,
  })
  if (topic.endsWith('/services')) {
    const restriction = genericServiceRestriction(mqttJsonMethod(payload))
    if (restriction) throw new IpcValidationError(restriction)
  }
  const qos = validateQos(request.qos)
  const retain = requireBoolean(request.retain, 'Retain')
  return { profileId, topic, payload, qos, retain }
}

const validateMessageRecord = (value: unknown): MqttMessageRecord => {
  const record = requireRecord(value, '导出消息')
  const id = requireString(record.id, '消息 ID', { maxBytes: MAX_PROFILE_ID_BYTES })
  const profileId = validateProfileId(record.profileId)
  if (record.direction !== 'in' && record.direction !== 'out') throw new IpcValidationError('消息方向无效')
  const direction = record.direction
  const topic = validateTopic(record.topic, '消息 Topic')
  const payload = requireString(record.payload, '消息 Payload', {
    allowEmpty: true,
    allowNullCharacter: true,
    maxBytes: MAX_MQTT_PAYLOAD_BYTES,
  })
  const qos = validateQos(record.qos)
  const retain = requireBoolean(record.retain, '消息 Retain')
  const timestamp = requireFiniteNumber(record.timestamp, '消息时间')
  const size = requireFiniteNumber(record.size, '消息大小')
  requireOptionalBoolean(record.duplicate, '消息 Duplicate')
  if (record.properties !== undefined && !isRecord(record.properties)) {
    throw new IpcValidationError('MQTT Properties 格式无效')
  }
  return redactMqttMessageRecord({
    id,
    profileId,
    direction,
    topic,
    payload,
    qos,
    retain,
    timestamp,
    size,
    duplicate: record.duplicate as boolean | undefined,
    properties: record.properties,
  })
}

export const validateExportMessageOptions = (value: unknown): ValidatedExport => {
  const options = requireRecord(value, '导出选项')
  const profileName = requireString(options.profileName, 'Profile 名称', { maxBytes: 256 })
  const records = requireArray(options.records, '导出消息', MAX_EXPORT_RECORDS).map(validateMessageRecord)
  const lines: string[] = []
  let totalBytes = 0

  for (const record of records) {
    let line: string
    try {
      line = JSON.stringify(record)
    } catch {
      throw new IpcValidationError('导出消息包含无法序列化的字段')
    }
    totalBytes += byteLength(line) + (lines.length ? 1 : 0)
    if (totalBytes > MAX_EXPORT_BYTES) throw new IpcValidationError('导出内容超过 32 MiB 限制')
    lines.push(line)
  }

  return { profileName, content: lines.join('\n') }
}
