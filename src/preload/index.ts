import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS } from '../shared/channels'
import type {
  AppUpdateState,
  ConnectionProfile,
  DeviceArchive,
  DjiDesktopApi,
  DrcSnapshot,
  FlyToSnapshot,
  DrcTelemetryBatch,
  ExportMessageOptions,
  FirmwareUploadProgress,
  FirmwareUploadRequest,
  MapTileSource,
  MediaServerProfile,
  MediaServerRuntime,
  MqttQos,
  MqttRuntimeEvent,
  ObjectStorageProfile,
  PublishRequest,
  RemoteLogUploadRequest,
  RtmpRelayStartRequest,
  SeiMessageDetailRequest,
  SeiParserEvent,
  SeiParserStartRequest,
  SpeakerAudioRecordingRequest,
  SpeakerAudioUploadRequest,
  TelemetryLayoutConfig,
  WebDavConfig,
  WebDavSyncEvent,
  WebDavSyncRequest,
  WhepOfferRequest,
} from '../shared/contracts'

const api: DjiDesktopApi = {
  flyTo: {
    runtime: () => ipcRenderer.invoke(IPC_CHANNELS.flyToRuntime),
    prepare: (request) => ipcRenderer.invoke(IPC_CHANNELS.flyToPrepare, request),
    submit: (confirmId) => ipcRenderer.invoke(IPC_CHANNELS.flyToSubmit, confirmId),
    stop: (request) => ipcRenderer.invoke(IPC_CHANNELS.flyToStop, request),
    release: (taskId) => ipcRenderer.invoke(IPC_CHANNELS.flyToRelease, taskId),
    onProgress: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: FlyToSnapshot) => listener(snapshot)
      ipcRenderer.on(IPC_CHANNELS.flyToProgress, handler)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.flyToProgress, handler)
    },
  },
  drc: {
    runtime: () => ipcRenderer.invoke(IPC_CHANNELS.drcRuntime),
    simulate: (request) => ipcRenderer.invoke(IPC_CHANNELS.drcSimulate, request),
    prepareEnter: (request) => ipcRenderer.invoke(IPC_CHANNELS.drcPrepareEnter, request),
    enter: (confirmId) => ipcRenderer.invoke(IPC_CHANNELS.drcEnter, confirmId),
    link: (request) => ipcRenderer.invoke(IPC_CHANNELS.drcLink, request),
    onState: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, state: DrcSnapshot) => listener(state)
      ipcRenderer.on(IPC_CHANNELS.drcState, handler)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.drcState, handler)
    },
    onTelemetry: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, batch: DrcTelemetryBatch[]) => listener(batch)
      ipcRenderer.on(IPC_CHANNELS.drcTelemetry, handler)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.drcTelemetry, handler)
    },
  },
  profiles: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.profilesList),
    resolve: (profileId: string) => ipcRenderer.invoke(IPC_CHANNELS.profilesResolve, profileId),
    save: (profile: ConnectionProfile) => ipcRenderer.invoke(IPC_CHANNELS.profilesSave, profile),
    remove: (profileId: string) => ipcRenderer.invoke(IPC_CHANNELS.profilesRemove, profileId),
  },
  deviceArchives: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.deviceArchivesList),
    replaceProfile: (profileId: string, archives: DeviceArchive[]) =>
      ipcRenderer.invoke(IPC_CHANNELS.deviceArchivesReplaceProfile, profileId, archives),
  },
  mqtt: {
    getRuntime: () => ipcRenderer.invoke(IPC_CHANNELS.mqttRuntime),
    connect: (profileId: string, sessionPassword?: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.mqttConnect, profileId, sessionPassword),
    disconnect: (profileId: string) => ipcRenderer.invoke(IPC_CHANNELS.mqttDisconnect, profileId),
    publish: (request: PublishRequest) => ipcRenderer.invoke(IPC_CHANNELS.mqttPublish, request),
    subscribe: (profileId: string, topic: string, qos: MqttQos) =>
      ipcRenderer.invoke(IPC_CHANNELS.mqttSubscribe, profileId, topic, qos),
    unsubscribe: (profileId: string, topic: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.mqttUnsubscribe, profileId, topic),
  },
  dialogs: {
    pickCertificate: () => ipcRenderer.invoke(IPC_CHANNELS.dialogPickCertificate),
    exportMessages: (options: ExportMessageOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.dialogExportMessages, options),
    importTelemetryLayout: () => ipcRenderer.invoke(IPC_CHANNELS.dialogImportTelemetryLayout),
    exportTelemetryLayout: (config: TelemetryLayoutConfig) =>
      ipcRenderer.invoke(IPC_CHANNELS.dialogExportTelemetryLayout, config),
  },
  media: {
    listServers: () => ipcRenderer.invoke(IPC_CHANNELS.mediaServersList),
    resolveServer: (profileId: string) => ipcRenderer.invoke(IPC_CHANNELS.mediaServersResolve, profileId),
    saveServer: (profile: MediaServerProfile) => ipcRenderer.invoke(IPC_CHANNELS.mediaServersSave, profile),
    removeServer: (profileId: string) => ipcRenderer.invoke(IPC_CHANNELS.mediaServersRemove, profileId),
    checkServer: (profileId: string) => ipcRenderer.invoke(IPC_CHANNELS.mediaServersCheck, profileId),
    startLocal: () => ipcRenderer.invoke(IPC_CHANNELS.mediaLocalStart),
    stopLocal: () => ipcRenderer.invoke(IPC_CHANNELS.mediaLocalStop),
    getLocalRuntime: () => ipcRenderer.invoke(IPC_CHANNELS.mediaLocalRuntime),
    negotiateWhep: (request: WhepOfferRequest) => ipcRenderer.invoke(IPC_CHANNELS.mediaWhepOffer, request),
    startRtmpRelay: (request: RtmpRelayStartRequest) => ipcRenderer.invoke(IPC_CHANNELS.mediaRtmpRelayStart, request),
    stopRtmpRelay: (relayId: string) => ipcRenderer.invoke(IPC_CHANNELS.mediaRtmpRelayStop, relayId),
    startSeiParser: (request: SeiParserStartRequest) => ipcRenderer.invoke(IPC_CHANNELS.mediaSeiParserStart, request),
    stopSeiParser: (sessionId: string) => ipcRenderer.invoke(IPC_CHANNELS.mediaSeiParserStop, sessionId),
    getSeiMessageDetail: (request: SeiMessageDetailRequest) => ipcRenderer.invoke(IPC_CHANNELS.mediaSeiMessageDetail, request),
    onSeiParserEvent: (listener: (event: SeiParserEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, parserEvent: SeiParserEvent): void => listener(parserEvent)
      ipcRenderer.on(IPC_CHANNELS.mediaSeiParserEvent, handler)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.mediaSeiParserEvent, handler)
    },
    onRuntimeEvent: (listener: (runtime: MediaServerRuntime) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, runtime: MediaServerRuntime): void => listener(runtime)
      ipcRenderer.on(IPC_CHANNELS.mediaRuntimeEvent, handler)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.mediaRuntimeEvent, handler)
    },
  },
  map: {
    listSources: () => ipcRenderer.invoke(IPC_CHANNELS.mapSourcesList),
    saveSource: (source: MapTileSource) => ipcRenderer.invoke(IPC_CHANNELS.mapSourcesSave, source),
    removeSource: (sourceId: string) => ipcRenderer.invoke(IPC_CHANNELS.mapSourcesRemove, sourceId),
    probeSource: (source: MapTileSource) => ipcRenderer.invoke(IPC_CHANNELS.mapSourcesProbe, source),
    pickDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.mapPickDirectory),
    pickMbtiles: () => ipcRenderer.invoke(IPC_CHANNELS.mapPickMbtiles),
    getTerrainToken: (sourceId: string) => ipcRenderer.invoke(IPC_CHANNELS.mapGetTerrainToken, sourceId),
  },
  objectStorage: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.objectStorageList),
    save: (profile: ObjectStorageProfile) => ipcRenderer.invoke(IPC_CHANNELS.objectStorageSave, profile),
    remove: (profileId: string) => ipcRenderer.invoke(IPC_CHANNELS.objectStorageRemove, profileId),
    resolve: (profileId: string) => ipcRenderer.invoke(IPC_CHANNELS.objectStorageResolve, profileId),
  },
  remoteLogs: {
    startUpload: (request: RemoteLogUploadRequest) => ipcRenderer.invoke(IPC_CHANNELS.remoteLogStartUpload, request),
  },
  firmware: {
    pickPackage: () => ipcRenderer.invoke(IPC_CHANNELS.firmwarePickPackage),
    uploadPackage: (request: FirmwareUploadRequest) => ipcRenderer.invoke(IPC_CHANNELS.firmwareUploadPackage, request),
    onUploadProgress: (listener: (progress: FirmwareUploadProgress) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: FirmwareUploadProgress): void => listener(progress)
      ipcRenderer.on(IPC_CHANNELS.firmwareUploadProgress, handler)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.firmwareUploadProgress, handler)
    },
  },
  speakerAudio: {
    pick: () => ipcRenderer.invoke(IPC_CHANNELS.speakerAudioPick),
    registerRecording: (request: SpeakerAudioRecordingRequest) =>
      ipcRenderer.invoke(IPC_CHANNELS.speakerAudioRegisterRecording, request),
    upload: (request: SpeakerAudioUploadRequest) => ipcRenderer.invoke(IPC_CHANNELS.speakerAudioUpload, request),
    onUploadProgress: (listener: (progress: FirmwareUploadProgress) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: FirmwareUploadProgress): void => listener(progress)
      ipcRenderer.on(IPC_CHANNELS.speakerAudioUploadProgress, handler)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.speakerAudioUploadProgress, handler)
    },
  },
  updates: {
    getState: () => ipcRenderer.invoke(IPC_CHANNELS.appUpdateState),
    check: () => ipcRenderer.invoke(IPC_CHANNELS.appUpdateCheck),
    download: () => ipcRenderer.invoke(IPC_CHANNELS.appUpdateDownload),
    openInstaller: () => ipcRenderer.invoke(IPC_CHANNELS.appUpdateOpenInstaller),
    onStateChange: (listener: (state: AppUpdateState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: AppUpdateState): void => listener(state)
      ipcRenderer.on(IPC_CHANNELS.appUpdateEvent, handler)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.appUpdateEvent, handler)
    },
  },
  webdav: {
    getOverview: () => ipcRenderer.invoke(IPC_CHANNELS.webdavOverview),
    resolveConfig: () => ipcRenderer.invoke(IPC_CHANNELS.webdavResolveConfig),
    saveConfig: (config: WebDavConfig) => ipcRenderer.invoke(IPC_CHANNELS.webdavSaveConfig, config),
    removeConfig: () => ipcRenderer.invoke(IPC_CHANNELS.webdavRemoveConfig),
    test: (config?: WebDavConfig) => ipcRenderer.invoke(IPC_CHANNELS.webdavTest, config),
    sync: (request: WebDavSyncRequest) => ipcRenderer.invoke(IPC_CHANNELS.webdavSync, request),
    changed: (request: WebDavSyncRequest) => ipcRenderer.invoke(IPC_CHANNELS.webdavChanged, request),
    restore: (versionId: string) => ipcRenderer.invoke(IPC_CHANNELS.webdavRestore, versionId),
    removeVersion: (versionId: string) => ipcRenderer.invoke(IPC_CHANNELS.webdavRemoveVersion, versionId),
    onSyncCompleted: (listener: (event: WebDavSyncEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, syncEvent: WebDavSyncEvent): void => listener(syncEvent)
      ipcRenderer.on(IPC_CHANNELS.webdavSyncEvent, handler)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.webdavSyncEvent, handler)
    },
  },
  events: {
    onRuntimeEvent: (listener: (event: MqttRuntimeEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, runtimeEvent: MqttRuntimeEvent): void => listener(runtimeEvent)
      ipcRenderer.on(IPC_CHANNELS.runtimeEvent, handler)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.runtimeEvent, handler)
    },
  },
}

contextBridge.exposeInMainWorld('djiApi', api)
