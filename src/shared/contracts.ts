export type MqttProtocol = 'mqtt' | 'mqtts' | 'ws' | 'wss'
export type MqttVersion = '3.1.1' | '5.0'
export type MqttQos = 0 | 1 | 2
export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'offline' | 'error'
export type DeviceType = 'dock' | 'aircraft' | 'pilot'
export type DeviceProvider = 'dji' | 'superdock'
export type DockModel =
  | 'dock2'
  | 'dock3'
  | 's22m300'
  | 's2201'
  | 's2301'
  | 's24m350'
  | 's24m350s'
  | 's24m3'
  | 's24m4'
  | 's25m4'
  | 's25m400'
  | 's25m400s'
  | 'other'

export type TelemetryTabKind = 'operation' | 'device' | 'maintenance' | 'other' | 'custom'
export type TelemetrySectionKind =
  | 'system'
  | 'power'
  | 'environment'
  | 'position'
  | 'safety'
  | 'network'
  | 'payload'
  | 'equipment'
  | 'maintenance'
  | 'other'
  | 'custom'

export type TelemetryPropertyValueType =
  | 'bool'
  | 'enum_int'
  | 'int'
  | 'float'
  | 'double'
  | 'text'
  | 'enum_string'
  | 'date'
  | 'struct'
  | 'array'

export type TelemetryValueFormatter =
  | 'datetime'
  | 'date'
  | 'time'
  | 'number'
  | 'fixed_2'
  | 'percent'
  | 'seconds_to_minutes'
  | 'seconds_to_hours'
  | 'seconds_to_duration'
  | 'meters_to_kilometers'
  | 'kilobytes_to_megabytes'
  | 'kilobytes_to_gigabytes'
  | 'json'
  | 'uppercase'
  | 'lowercase'

export interface TelemetryPropertySetting {
  enabled: boolean
  path: string
  type: TelemetryPropertyValueType
  constraint: string
}

export interface TelemetryLayoutField {
  key: string
  label: string
  description: string
  visible: boolean
  formatter?: TelemetryValueFormatter
  propertySetting?: TelemetryPropertySetting
}

export interface TelemetryLayoutSection {
  id: string
  name: string
  kind: TelemetrySectionKind
  fieldKeys: string[]
}

export interface TelemetryLayoutTab {
  id: string
  name: string
  kind: TelemetryTabKind
  sections: TelemetryLayoutSection[]
}

export interface TelemetryDeviceLayout {
  tabs: TelemetryLayoutTab[]
  fields: TelemetryLayoutField[]
}

export interface TelemetryLayoutConfig {
  version: 1
  updatedAt: number
  devices: Record<DeviceType, TelemetryDeviceLayout>
}

export interface TelemetryLayoutImportResult {
  canceled: boolean
  data?: unknown
  error?: string
}

export interface DjiDevice {
  id: string
  name: string
  sn: string
  type: DeviceType
  provider?: DeviceProvider
  enabled?: boolean
  dockModel?: DockModel
  parentSn?: string
}

export interface DjiDeviceIdentity {
  domain: string
  productType: number
  productSubType: number
  channelIndex?: string
  thingVersion?: string
}

export interface DeviceArchiveVideo {
  videoIndex: string
  videoType: string
  switchableVideoTypes: string[]
}

export interface DeviceArchiveCamera {
  gatewaySn: string
  sourceSn: string
  cameraIndex: string
  availableVideoNumber?: number
  coexistVideoNumberMax?: number
  videos: DeviceArchiveVideo[]
}

export interface DeviceArchive {
  profileId: string
  sn: string
  gatewaySn?: string
  type: DeviceType
  name: string
  identity?: DjiDeviceIdentity
  modelKey?: string
  firmwareVersion?: string
  cameras: DeviceArchiveCamera[]
  updatedAt: number
  lastReportedAt?: number
}

export interface TopicSubscription {
  id: string
  topic: string
  qos: MqttQos
  enabled: boolean
  source: DeviceProvider | 'custom'
}

export interface ConnectionProfile {
  id: string
  name: string
  protocol: MqttProtocol
  host: string
  port: number
  path: string
  clientId: string
  username: string
  password: string
  hasStoredPassword?: boolean
  clearStoredPassword?: boolean
  mqttVersion: MqttVersion
  clean: boolean
  keepalive: number
  connectTimeout: number
  reconnectPeriod: number
  rejectUnauthorized: boolean
  caPath: string
  certPath: string
  keyPath: string
  devices: DjiDevice[]
  subscriptions: TopicSubscription[]
  createdAt: number
  updatedAt: number
}

export interface PublishRequest {
  profileId: string
  topic: string
  payload: string
  qos: MqttQos
  retain: boolean
}

export interface MqttMessageRecord {
  id: string
  profileId: string
  direction: 'in' | 'out'
  topic: string
  payload: string
  qos: MqttQos
  retain: boolean
  timestamp: number
  size: number
  duplicate?: boolean
  handledByMain?: boolean
  properties?: Record<string, unknown>
}

export interface MqttConnectionRuntime {
  profileId: string
  status: ConnectionStatus
  at: number
  epoch: number
  detail?: string
}

export interface DrcSnapshot {
  phase: 'idle' | 'entering' | 'entered' | 'exiting' | 'fault'
  armed: boolean
  sessionId?: string
  reason?: string
  // 本会话内持续置顶的提示，例如遥控器接管或控制源变化。
  alert?: string
  profileId?: string
  gatewaySn?: string
}

// 初次载入时拉取：会话快照加真实 DRC 开关状态（开关只由主进程决定，渲染端仅用于显示）。
export interface DrcRuntime extends DrcSnapshot {
  linkEnabled: boolean
}

// 归一化杆量 [-1,1]；主进程再按签核限幅换算为官方通道值。
export interface DrcStickAxes {
  roll: number
  pitch: number
  throttle: number
  yaw: number
}

export type DrcSimulationRequest =
  | { action: 'start'; profileId: string; brokerProfileId: string; gatewaySn: string }
  | { action: 'renew'; sessionId: string; version: number; pressedCodes?: string[]; axes?: DrcStickAxes; deadman?: boolean }
  | { action: 'arm' | 'pause' | 'exit' | 'stop' | 'landing' | 'release'; sessionId: string }

export type DrcLinkRequest = Exclude<DrcSimulationRequest, { action: 'start' }>

export interface DrcPrepareEnterRequest {
  profileId: string
  gatewaySn: string
  brokerProfileId: string
  osdFrequency: number
  hsiFrequency: number
}

// 脱敏摘要：不含密码、用户名或 client_id。
export interface DrcEnterSummary {
  gatewaySn: string
  profileName: string
  brokerName: string
  brokerAddress: string
  enableTls: boolean
  osdFrequency: number
  hsiFrequency: number
  notice: string
}

export type DrcPrepareEnterResult =
  | { ok: true; confirmId: string; expiresInMs: number; summary: DrcEnterSummary }
  | { ok: false; error: string }

// 指点飞行目标：WGS84 经纬度与椭球高（不是海拔或相对起飞点高度）。
export interface FlyToTarget {
  latitude: number
  longitude: number
  height: number
}

export type FlyToPrepareRequest =
  | { kind: 'start'; profileId: string; gatewaySn: string; target: FlyToTarget; maxSpeed: number }
  | { kind: 'update'; profileId: string; gatewaySn: string; taskId: string; target: FlyToTarget; maxSpeed: number }

// 一键结束：不走两步确认，只针对本工具当前任务。
export interface FlyToStopRequest {
  profileId: string
  gatewaySn: string
  taskId: string
}

// 脱敏摘要：只含本次将下发的字段与核对用的设备读数；缺失值写「未知」，不编造默认值。
export interface FlyToSummary {
  kind: FlyToPrepareRequest['kind']
  gatewaySn: string
  profileName: string
  aircraftSn: string
  taskId?: string
  target?: FlyToTarget
  previousTarget?: FlyToTarget
  maxSpeed?: number
  aircraftPosition: string
  distanceFromDock?: string
  commanderFlightHeight: string
  notices: string[]
}

export type FlyToPrepareResult =
  | { ok: true; confirmId: string; expiresInMs: number; summary: FlyToSummary }
  | { ok: false; error: string }

export type FlyToTaskStatus = 'sending' | 'accepted' | 'progress' | 'ok' | 'failed' | 'cancel' | 'rejected' | 'unknown'

export interface FlyToTaskSnapshot {
  id: string
  profileId: string
  gatewaySn: string
  status: FlyToTaskStatus
  target: FlyToTarget
  maxSpeed: number
  result?: number
  remainingDistance?: number
  remainingTime?: number
  reason?: string
  stopRequested?: boolean
  // 结束指令在途（等待 fly_to_point_stop 回执），同一时刻只允许一条。
  stopPending?: boolean
}

export interface FlyToSnapshot {
  task?: FlyToTaskSnapshot
}

// 初次载入拉取：任务快照加开关状态（与真实 DRC 共用 DJI_STUDIO_ENABLE_DRC，仅供显示）。
export interface FlyToRuntime extends FlyToSnapshot {
  enabled: boolean
}

export type DrcTelemetryMethod = 'osd_info_push' | 'hsi_info_push' | 'delay_info_push' | 'drc_drone_state_push'

export interface DrcTelemetryValues {
  [field: string]: number | boolean | { video_id: string; liveview_delay_time: number }[] | undefined
  liveview_delay_list?: { video_id: string; liveview_delay_time: number }[]
}

export interface DrcTelemetryBatch {
  profileId: string
  gatewaySn: string
  epoch: number
  samples: Partial<Record<DrcTelemetryMethod, { values: DrcTelemetryValues; count: number; receivedAt: number }>>
}

export type MqttRuntimeEvent =
  | ({ type: 'status' } & MqttConnectionRuntime)
  | {
      type: 'message'
      profileId: string
      message: MqttMessageRecord
    }
  | {
      type: 'subscription'
      profileId: string
      topic: string
      subscribed: boolean
      qos: MqttQos
      at: number
      error?: string
    }

export interface OperationResult {
  ok: boolean
  error?: string
}

export type AppUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error'
  | 'unsupported'

export interface AppUpdateState {
  status: AppUpdateStatus
  currentVersion: string
  availableVersion?: string
  releaseName?: string
  releaseNotes?: string
  releaseUrl?: string
  progress?: number
  error?: string
}

export type WebDavAuthType = 'basic' | 'digest' | 'token'
export type WebDavSyncStrategy = 'smart-merge' | 'cloud-first' | 'local-first'

export interface WebDavConfig {
  endpoint: string
  authType: WebDavAuthType
  username: string
  secret: string
  hasStoredSecret?: boolean
  clearStoredSecret?: boolean
  rejectUnauthorized: boolean
  autoSync: boolean
  syncStrategy: WebDavSyncStrategy
  updatedAt: number
}

export interface WebDavVersion {
  id: string
  revision: number
  createdAt: number
  size: number
  appVersion?: string
}

export interface WebDavActivity {
  id: string
  type: 'upload' | 'restore' | 'delete'
  revision: number
  at: number
}

export interface WebDavOverview {
  configured: boolean
  connected: boolean
  config?: WebDavConfig
  localVersion?: WebDavVersion
  cloudVersion?: WebDavVersion
  versions: WebDavVersion[]
  activities: WebDavActivity[]
  error?: string
}

export interface WebDavSyncEvent {
  overview: WebDavOverview
  remoteApplied: boolean
}

export interface WebDavSyncRequest {
  rendererStorage: Record<string, string>
}

export interface WebDavRestoreResult extends OperationResult {
  rendererStorage?: Record<string, string>
  overview?: WebDavOverview
}

export interface ExportMessageOptions {
  profileName: string
  records: MqttMessageRecord[]
}

export type MapLayerKind = 'imagery' | 'terrain'
/** terrain-* 三类为地形层专用：terrain-ion / terrain-arcgis 由厂商服务承载，terrain-url 为自定义 quantized-mesh 根地址 */
export type MapTileSourceKind =
  | 'url-template'
  | 'directory'
  | 'mbtiles'
  | 'terrain-ion'
  | 'terrain-arcgis'
  | 'terrain-url'
export type MapCoordinateSystem = 'wgs84' | 'gcj02' | 'bd09'

/**
 * 地形层专用的三类来源类型。
 *
 * 主进程与渲染进程共用这一份清单：渲染进程的 `isTerrainKind` 与主进程的分流判断都据此建立，
 * 新增地形类型时只需改这里，避免两处判断各写各的 Set 而逐渐漂移。
 */
export const TERRAIN_SOURCE_KINDS: readonly MapTileSourceKind[] = ['terrain-ion', 'terrain-arcgis', 'terrain-url']

export interface MapTileSourceHeader {
  /** 请求头名称 */
  name: string
  /** 请求头值，可含 {key} 占位符 */
  value: string
}

export interface MapTileSource {
  /** 唯一标识 */
  id: string
  /** 显示名称 */
  name: string
  /** 影像层或地形层 */
  layer: MapLayerKind
  /** 瓦片来源类型 */
  kind: MapTileSourceKind
  /** url-template：含 {z}/{x}/{y}/{s}/{key} 占位符的模板 */
  urlTemplate: string
  /** directory / mbtiles：本地绝对路径 */
  path: string
  /** 自定义请求头，值支持 {key} 占位符 */
  headers: MapTileSourceHeader[]
  /** 底图坐标系，决定设备点位是否偏移 */
  coordinateSystem: MapCoordinateSystem
  /** 最小缩放级别 */
  minZoom: number
  /** 最大缩放级别 */
  maxZoom: number
  /** 瓦片边长，256 或 512 */
  tileSize: 256 | 512
  /** directory 专用：瓦片扩展名，留空则自动探测 */
  tileExtension: string
  /** 版权署名，显示在地图右下角 */
  attribution: string
  /** 是否为默认底图 */
  isDefault?: boolean
  /** 待保存的 API Key 明文，仅写入方向使用，读取时永远为空 */
  apiKey?: string
  /** 是否已保存 API Key（只读回显） */
  hasApiKey?: boolean
  /** 显式清除已保存的 API Key */
  clearApiKey?: boolean
  /** 创建时间 */
  createdAt: number
  /** 更新时间 */
  updatedAt: number
}

export interface MapTileProbeResult extends OperationResult {
  /** 探测到的瓦片字节数 */
  bytes?: number
}

export type ObjectStorageProvider = 'ali' | 'aws' | 'minio'

export interface ObjectStorageProfile {
  id: string
  name: string
  provider: ObjectStorageProvider
  bucket: string
  region: string
  endpoint: string
  accessKeyId: string
  accessKeySecret: string
  securityToken: string
  hasStoredAccessKeySecret?: boolean
  hasStoredSecurityToken?: boolean
  clearStoredAccessKeySecret?: boolean
  clearStoredSecurityToken?: boolean
  createdAt: number
  updatedAt: number
}

export interface FirmwarePackageSelection {
  token: string
  fileName: string
  fileSize: number
  md5: string
}

export interface FirmwarePackagePickResult {
  canceled: boolean
  package?: FirmwarePackageSelection
  error?: string
}

export interface FirmwareUploadRequest {
  selectionToken: string
  objectStorageProfileId: string
  objectKey: string
}

export type RemoteLogModule = '0' | '3'

export interface RemoteLogUploadFile {
  module: RemoteLogModule
  bootIndex: number
}

export interface RemoteLogUploadRequest {
  profileId: string
  gatewaySn: string
  objectStorageProfileId: string
  files: RemoteLogUploadFile[]
  objectKeys: Partial<Record<RemoteLogModule, string>>
}

export interface FirmwareArtifact {
  selectionToken: string
  objectStorageProfileId: string
  objectStorageProfileName: string
  provider: ObjectStorageProvider
  bucket: string
  objectKey: string
  fileName: string
  fileSize: number
  md5: string
  fileUrl: string
  urlExpiresAt: number
  uploadedAt: number
}

export interface FirmwareUploadResult extends OperationResult {
  artifact?: FirmwareArtifact
}

export type SpeakerAudioSelection = FirmwarePackageSelection
export type SpeakerAudioPickResult = FirmwarePackagePickResult
export interface SpeakerAudioRecordingRequest {
  fileName: string
  data: Uint8Array
}
export type SpeakerAudioRecordingResult = FirmwarePackagePickResult
export type SpeakerAudioUploadRequest = FirmwareUploadRequest
export type SpeakerAudioArtifact = FirmwareArtifact
export type SpeakerAudioUploadResult = FirmwareUploadResult

export interface FirmwareUploadProgress {
  selectionToken: string
  loaded: number
  total: number
  percent: number
  at: number
}

export type MediaServerKind = 'local-zlm' | 'remote-zlm' | 'remote-srs' | 'remote-easymedia'
export type MediaServerRuntimeState = 'stopped' | 'starting' | 'running' | 'unreachable' | 'error'

export interface MediaServerProfile {
  id: string
  name: string
  kind: MediaServerKind
  host: string
  apiProtocol: 'http' | 'https'
  apiPort: number
  httpProtocol: 'http' | 'https'
  httpPort: number
  rtmpPort: number
  rtspPort: number
  webrtcPort: number
  secret: string
  isDefault?: boolean
  hasStoredSecret?: boolean
  clearStoredSecret?: boolean
  createdAt: number
  updatedAt: number
}

export interface MediaServerRuntime {
  profileId: string
  state: MediaServerRuntimeState
  checkedAt: number
  pid?: number
  version?: string
  detail?: string
  binaryAvailable?: boolean
}

export interface MediaServerOperationResult extends OperationResult {
  runtime?: MediaServerRuntime
}

export interface WhepOfferRequest {
  url: string
  sdp: string
}

export interface WhepOfferResult extends OperationResult {
  sdp?: string
}

export interface RtmpRelayStartRequest {
  url: string
}

export interface RtmpRelayStartResult extends OperationResult {
  relayId?: string
  playbackUrl?: string
}

export interface SeiParserStartRequest {
  streamId: string
  url: string
  source: 'local-zlm' | 'secret-ems'
}

export interface SeiParserStartResult extends OperationResult {
  sessionId?: string
}

export interface SeiMessageDetailRequest {
  sessionId: string
  messageId: string
}

export interface SeiMessageDetail {
  id: string
  payloadType: number
  payloadSize: number
  uuid?: string
  text?: string
  hex: string
  base64: string
}

export interface SeiMessageDetailResult extends OperationResult {
  message?: SeiMessageDetail
}

export type SeiParserState = 'waiting' | 'running' | 'error' | 'stopped'

export interface SeiMessagePreview {
  id: string
  at: number
  codec: 'h264' | 'h265'
  payloadType: number
  payloadSize: number
  uuid?: string
  textPreview?: string
  hexPreview: string
}

export interface SeiParserEvent {
  sessionId: string
  streamId: string
  source: 'local-zlm' | 'secret-ems'
  state: SeiParserState
  at: number
  codec?: 'h264' | 'h265'
  videoNalUnits: number
  seiNalUnits: number
  seiMessages: number
  malformedMessages: number
  latestMessages: SeiMessagePreview[]
  detail?: string
}

export interface DjiDesktopApi {
  flyTo: {
    runtime: () => Promise<FlyToRuntime>
    prepare: (request: FlyToPrepareRequest) => Promise<FlyToPrepareResult>
    submit: (confirmId: string) => Promise<OperationResult>
    stop: (request: FlyToStopRequest) => Promise<OperationResult>
    release: (taskId: string) => Promise<OperationResult>
    onProgress: (listener: (snapshot: FlyToSnapshot) => void) => () => void
  }
  drc: {
    runtime: () => Promise<DrcRuntime>
    simulate: (request: DrcSimulationRequest) => Promise<OperationResult>
    prepareEnter: (request: DrcPrepareEnterRequest) => Promise<DrcPrepareEnterResult>
    enter: (confirmId: string) => Promise<OperationResult>
    link: (request: DrcLinkRequest) => Promise<OperationResult>
    onState: (listener: (state: DrcSnapshot) => void) => () => void
    onTelemetry: (listener: (batch: DrcTelemetryBatch[]) => void) => () => void
  }
  profiles: {
    list: () => Promise<ConnectionProfile[]>
    resolve: (profileId: string) => Promise<ConnectionProfile | undefined>
    save: (profile: ConnectionProfile) => Promise<ConnectionProfile>
    remove: (profileId: string) => Promise<OperationResult>
  }
  deviceArchives: {
    list: () => Promise<DeviceArchive[]>
    replaceProfile: (profileId: string, archives: DeviceArchive[]) => Promise<DeviceArchive[]>
  }
  mqtt: {
    getRuntime: () => Promise<MqttConnectionRuntime[]>
    connect: (profileId: string, sessionPassword?: string) => Promise<OperationResult>
    disconnect: (profileId: string) => Promise<OperationResult>
    publish: (request: PublishRequest) => Promise<OperationResult>
    subscribe: (profileId: string, topic: string, qos: MqttQos) => Promise<OperationResult>
    unsubscribe: (profileId: string, topic: string) => Promise<OperationResult>
  }
  dialogs: {
    pickCertificate: () => Promise<string | null>
    exportMessages: (options: ExportMessageOptions) => Promise<OperationResult>
    importTelemetryLayout: () => Promise<TelemetryLayoutImportResult>
    exportTelemetryLayout: (config: TelemetryLayoutConfig) => Promise<OperationResult>
  }
  media: {
    listServers: () => Promise<MediaServerProfile[]>
    resolveServer: (profileId: string) => Promise<MediaServerProfile | undefined>
    saveServer: (profile: MediaServerProfile) => Promise<MediaServerProfile>
    removeServer: (profileId: string) => Promise<OperationResult>
    checkServer: (profileId: string) => Promise<MediaServerOperationResult>
    startLocal: () => Promise<MediaServerOperationResult>
    stopLocal: () => Promise<MediaServerOperationResult>
    getLocalRuntime: () => Promise<MediaServerRuntime>
    negotiateWhep: (request: WhepOfferRequest) => Promise<WhepOfferResult>
    startRtmpRelay: (request: RtmpRelayStartRequest) => Promise<RtmpRelayStartResult>
    stopRtmpRelay: (relayId: string) => Promise<OperationResult>
    startSeiParser: (request: SeiParserStartRequest) => Promise<SeiParserStartResult>
    stopSeiParser: (sessionId: string) => Promise<OperationResult>
    getSeiMessageDetail: (request: SeiMessageDetailRequest) => Promise<SeiMessageDetailResult>
    onSeiParserEvent: (listener: (event: SeiParserEvent) => void) => () => void
    onRuntimeEvent: (listener: (runtime: MediaServerRuntime) => void) => () => void
  }
  map: {
    listSources: () => Promise<MapTileSource[]>
    saveSource: (source: MapTileSource) => Promise<MapTileSource>
    removeSource: (sourceId: string) => Promise<OperationResult>
    probeSource: (source: MapTileSource) => Promise<MapTileProbeResult>
    pickDirectory: () => Promise<string | null>
    pickMbtiles: () => Promise<string | null>
    getTerrainToken: (sourceId: string) => Promise<string>
  }
  objectStorage: {
    list: () => Promise<ObjectStorageProfile[]>
    save: (profile: ObjectStorageProfile) => Promise<ObjectStorageProfile>
    remove: (profileId: string) => Promise<OperationResult>
    resolve: (profileId: string) => Promise<ObjectStorageProfile | undefined>
  }
  remoteLogs: {
    startUpload: (request: RemoteLogUploadRequest) => Promise<OperationResult>
  }
  firmware: {
    pickPackage: () => Promise<FirmwarePackagePickResult>
    uploadPackage: (request: FirmwareUploadRequest) => Promise<FirmwareUploadResult>
    onUploadProgress: (listener: (progress: FirmwareUploadProgress) => void) => () => void
  }
  speakerAudio: {
    pick: () => Promise<SpeakerAudioPickResult>
    registerRecording: (request: SpeakerAudioRecordingRequest) => Promise<SpeakerAudioRecordingResult>
    upload: (request: SpeakerAudioUploadRequest) => Promise<SpeakerAudioUploadResult>
    onUploadProgress: (listener: (progress: FirmwareUploadProgress) => void) => () => void
  }
  updates: {
    getState: () => Promise<AppUpdateState>
    check: () => Promise<AppUpdateState>
    download: () => Promise<OperationResult>
    openInstaller: () => Promise<OperationResult>
    onStateChange: (listener: (state: AppUpdateState) => void) => () => void
  }
  webdav: {
    getOverview: () => Promise<WebDavOverview>
    resolveConfig: () => Promise<WebDavConfig | undefined>
    saveConfig: (config: WebDavConfig) => Promise<WebDavOverview>
    removeConfig: () => Promise<OperationResult>
    test: (config?: WebDavConfig) => Promise<OperationResult>
    sync: (request: WebDavSyncRequest) => Promise<WebDavOverview>
    changed: (request: WebDavSyncRequest) => Promise<void>
    restore: (versionId: string) => Promise<WebDavRestoreResult>
    removeVersion: (versionId: string) => Promise<WebDavOverview>
    onSyncCompleted: (listener: (event: WebDavSyncEvent) => void) => () => void
  }
  events: {
    onRuntimeEvent: (listener: (event: MqttRuntimeEvent) => void) => () => void
  }
}
