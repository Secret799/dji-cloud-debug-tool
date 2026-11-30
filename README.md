# 航坞联调台 HangarLab Studio

航坞联调台（HangarLab Studio）是一款面向 macOS 和 Windows 的机场上云 API、MQTT、设备控制与媒体流调试工具，支持大疆（DJI）机场与草莓创新 SuperDock。

> 本项目不是 DJI 或草莓创新的官方产品。飞行、机场、负载和固件升级指令会直接发送到配置的 Broker。连接真实设备前，请先在隔离环境验证 Topic、Payload、设备 SN 和账号权限。

## 功能清单

- 一级导航收拢为设备、媒体、地图、错误码、设置与关于；连接信息可在顶栏切换已保存的连接配置。

### MQTT 连接与消息

- 保存多个连接配置，支持 `mqtt`、`mqtts`、`ws` 和 `wss`。
- 支持 MQTT 3.1.1 / 5.0、QoS 0/1/2、Clean Session、Keep Alive 和自动重连。
- 支持用户名密码、CA 证书、客户端证书和私钥。
- 连接密码使用应用内固定密钥和 AES-256-GCM 加密后保存；新保存的凭据不依赖系统密码软件。
- 支持按设备管理订阅、自定义 Topic、消息发布、Retain 与 NDJSON 导出。
- 单实例运行。DRC 会话默认关闭：开发版可启用内存模拟，或在显式开关下启用真实 DRC 链路（见「发送设备控制指令」第 9 步）；安装包内均不可达。真实链路的界面入口在「设备 › 指令 › 实时飞控」子页签（仅 DJI Dock 2/3），开关关闭时子页签灰显并写原因。
- 设备工作台的报文页可按范围、Topic 类别、失败状态和关键字筛选报文，并检查 JSON Payload。

### DJI / SuperDock 设备与遥测

- 管理机场、飞行器和 Pilot 设备，添加设备时按 DJI 或 SuperDock 厂商自动生成常用 Topic。
- 处理 `update_topo` 网关拓扑和 `sub_device` 子设备发现。
- 根据 `domain/type/sub_type` 识别 Dock 1/2/3、SuperDock S22/S23/S24/S25 系列、飞行器和遥控器型号。
- 合并 OSD 和 state 增量上报，保留设备最新遥测快照。
- 展示 DJI Dock 2/3 与 SuperDock 官方字段名称、枚举、单位、约束、读写权限和上报模式。
- 可在遥测页通过 `property/set` 修改可写属性，并关联 `property/set_reply` 结果。
- 遥测项管理支持调整设备页签、字段顺序、字段说明和自定义属性设置规则；字段编辑器显示物模型上报来源，并为内置格式化函数提供示例预览。
- 设备工作台一级页签按设备能力显示遥测、事件、指令、负载、报文与航线；其中「实时飞控」「指点飞行」「远程日志」「固件升级」统一收拢在「指令」页签下作为二级子页签（与「远程调试」「飞行控制」「相机与云台」并列）。远程日志和固件升级只在 DJI 机场上报相应能力时出现，实时飞控与指点飞行仅 DJI Dock 2/3 出现；切换一级或二级页签后指令回执、远程日志上传与固件升级进度继续保留，实时飞控与指点飞行切走即卸载（实时飞控卸载即停止杆量）。
- 事件详情支持就地查看 HMS 错误码，并可跳转到错误码页或报文页定位当前事件；地图设备点可点击回到对应设备的遥测页。

### 设备控制与回执

- 内置机场、飞行、负载、PSDK 喊话器和直播控制模板。
- 发送前可编辑 JSON Payload，危险指令需要二次确认。
- `services` 与 `services_reply` 按 `tid` 自动关联，展示成功、失败和超时状态。
- 设备断开时自动禁用发布和控制操作。

### SuperDock 兼容范围

- 支持 `88097` 至 `88106` 的 S22/S23/S24/S25 系列型号，并复用其兼容的 DJI Cloud API Topic 与消息封装。
- 支持 Topic、拓扑、OSD/state 遥测、属性设置、兼容的远程调试命令，以及 SuperDock 的推杆控制、无参数 RTK 标定和两步 4G 在线认证。
- 直播推流按官方兼容矩阵限制为 RTMP 或 WHIP；SuperDock 机场相机直播中不发送清晰度切换指令。
- SuperDock 官方明确不支持远程日志、固件升级、强制关舱、补光灯、声光报警、电池保养/模式、空调、eSIM/SIM 切换与格式化，因此界面会隐藏或阻止这些入口。
- 命令页与兼容矩阵冲突时以[兼容矩阵](https://docs.sb.im/api-integration/developers/compatibility-comparison)为准；仍可在原始 MQTT 控制台手动验证自定义 Payload。

参考文档：[Topic 定义](https://docs.sb.im/api-integration/api-reference/topic-definition)、[设备型号](https://docs.sb.im/api-integration/cloud-api/device-types)、[机场属性](https://docs.sb.im/api-integration/api-reference/superdock-hangar/properties)、[远程调试](https://docs.sb.im/api-integration/api-reference/superdock-hangar/cmd)、[4G 在线认证](https://docs.sb.im/api-integration/api-reference/superdock-hangar/lte_auth)。

### 固件、日志与对象存储

- 管理阿里云 OSS、Amazon S3 和 MinIO 配置。
- 对象存储配置统一从「设置 › 对象存储」进入，远程日志与固件升级共用已保存配置。
- Access Key、Secret Key 和 Session Token 由主进程使用应用内固定密钥和 AES-256-GCM 加密保存。
- 固件升级工作台可选择本地固件包，上传到指定对象存储，并自动计算 MD5 和文件大小。
- 核对目标设备、版本、下载 URL 和文件信息后发送 `ota_create`。
- 处理 `ota_progress` 升级进度，并通过云端应答器按 `need_reply` 发送 `events_reply`；默认关闭自动应答，仅本工具发起的会话保留必要回执。
- 报文页支持按 `requests`、`status`、`drc` 分类查看事务，并可在 Inspector 原样发布手动应答；设置页模板在保存后用于 `requests_reply`，编辑中的 JSON 不会被即时回滚。
- DJI 机场航线页支持立即、定时和条件任务。上传 KMZ 并填写任务 ID 后核对返航参数再下发；定时任务选择未来时间，条件任务填写就绪电量与起止时间，所有类型均可选填存储容量条件。支持执行、暂停、恢复、取消任务。模拟飞行前务必取下桨叶；SuperDock 不提供此页。
- DRC 防护：不再默认订阅 `drc/up`；即使通过存量或手动订阅收到高频遥测及心跳，也不写入历史。低频回执在已订阅时仍可查看。急停与紧急降落在「指令 › 实时飞控」子页签的独立应急区。
- 配置为 DJI Dock 2/3 的启用设备可通过已有订阅提供只读 DRC 遥测。主进程按字段白名单投影，每 200 ms 最多推送一批最新值和样本计数；不会新增 MQTT 订阅或发出控制指令。
- 真实 DRC 链路（开发版且 `DJI_STUDIO_ENABLE_DRC=1` 才可达）：须先准备并在 30 秒内确认（单次确认 ID），主进程先抢飞行控制权，成功后才组装 `drc_mode_enter`，经常规连接的 `services` 下发；osd/hsi 频率取自准备参数，Broker 取自用户选择的已保存配置（`host:port`，只支持 TCP/TLS）；另建一个专用 MQTT 客户端，只订阅该机场的 `drc/up`，QoS 0、不重连、积压时不排队。进入/退出回执须 `tid`、`bid`、`method` 与连接 epoch 全部匹配；本会话 `need_reply=1` 的 `drc_status_notify`、`joystick_invalid_notify` 由主进程回复并标记，渲染端应答器跳过。解锁杆量须通过主进程机况门禁（飞行器 `mode_code` 仅 16 虚拟摇杆 / 17 指令飞行，电量高于 max(30%, 低电量阈值 + 10%) 且非严重低电，本次连接内已收到 HMS 告警列表且无提醒或警告级条目，OSD 不超过 2 秒，抢权后控制源为云端 UUID 且未变化）并命中签核清单 `DJI_STUDIO_DRC_STICK_SIGNOFF=<机型>:<固件>`，否则返回中文原因或「真机杆量未签核」；故障隔离可在机场新鲜上报 `drc_state=0` 后手动解除；专用链路活跃时，同一机场经常规链路收到的 DRC 遥测不再重复投影；密码只进入下发报文，历史记录中脱敏。
- 指点飞行（FlyTo，开发版且 `DJI_STUDIO_ENABLE_DRC=1` 才可达，仅 DJI Dock 2/3）：设备工作台「指令 › 指点飞行」子页签填写单个 WGS84 目标点与椭球高，主进程两步确认后先抢飞行控制权，再以主进程生成的 `fly_to_id` 下发 `fly_to_point`；另需签核清单 `DJI_STUDIO_DRC_FLYTO_SIGNOFF=<机型>:<固件>`（与杆量签核分开）和场地限值 `DJI_STUDIO_FLYTO_LIMITS=<最大速度>:<距机场半径>:<最低椭球高>:<最高椭球高>`，缺一即拒绝；区域边界首发只做以机场为圆心的半径，不支持多边形。设备须在本次连接内上报过 `commander_flight_height`，否则拒绝发起与更新。只在飞行器空中「手动飞行」状态发起（未核实，需台架确认一键起飞后的飞行模式），与同机场 DRC 会话、一键起飞和航线任务互斥；进度按 `fly_to_id` 关联并由主进程回复 `events_reply`，10 秒无进度标「状态未知」且不自动结束、不允许第二个任务。地图页「指点选点」只写草稿，非 WGS84 底图拒绝选点。「结束指点飞行」为一键结束，不弹确认。关闭桌面端不会结束正在执行的指点飞行。
- 远程日志中心可查询机场/飞行器日志、选择文件、上传到 OSS/S3/MinIO、查看进度或取消任务。
- OSS 配置详情展示远程日志与固件升级的常用对象 Key 示例，方便新增配置时核对命名。

### 三维地图与设备定位

- 内置 Cesium 三维地球，实时展示机场与飞行器的位置，离线设备保留最后已知位置并置灰。
- 首次启动即预置一个零 Key 的 OpenStreetMap 影像源并设为默认，打开地图就能看到带 © OpenStreetMap contributors 署名的底图，无需先配置；OSM 公共瓦片只适合低流量与开发验证场景，访问量较大或网络不佳时可换成高德、天地图等来源并自行申请免费 Key。影像请求统一带可识别的应用 User-Agent，避免被 OSM 判为不合规请求而返回占位瓦片。
- 底图源支持在线地址模板、本地瓦片目录与本地 MBTiles 文件三种来源，在线与完全离线场景均可用。
- 底图源可配置坐标系（WGS-84 / GCJ-02 / BD-09）、缩放范围、瓦片边长与版权署名；署名固定显示在画布下方的署名条，不会被左下角的设备面板遮挡。
- 多底图源时可在列表里点星标「设为默认」切换地图使用的底图，默认标记与生效的底图源实时同步。
- 高德、天地图、OpenStreetMap 提供一键预设。
- 除影像底图外可单独配置地形层：在「底图源配置」里把「图层」切到「地形」，可选 Cesium World Terrain、ArcGIS WorldElevation3D 两个预设，或填自建 quantized-mesh 服务根地址（即提供 `layer.json` 的地址），完全离线场景同样可用。
- 两个地形预设都需要自行免费注册并申请开发者凭据：Cesium ion 在 cesium.com/ion 领取 Access Token，ArcGIS 在 developers.arcgis.com 创建 API Key，分别填入弹窗的「Cesium ion Access Token」/「ArcGIS API Key」字段即可；免费额度与服务条款以厂商说明为准，本工具不承诺无限量或商用授权；自建服务不需要令牌时留空。
- 地形不影响影像底图，也不阻塞地图：令牌或地址为空、超过 3 秒未返回、上游不可用时自动回退椭球地形，并在顶部以琥珀色提示条说明「地形加载失败：…，已回退椭球」，右侧「检查地形配置」可直接回到配置弹窗。
- 影像瓦片请求全部由主进程经 `map-tile://` 特权协议代发，渲染进程不会直接请求上游影像瓦片域名；影像 API Key 保存在主进程、不回传渲染进程，只回传「是否已保存」的布尔值。地形是唯一例外：Cesium 在渲染进程内构造地形 provider 时必须拿到明文令牌，因此地形瓦片由渲染进程直连上游，令牌经 `map:get-terrain-token` 这一条专用通道按需取回，且只对地形源开放。
- 工具栏固定为「配置底图源」「定位设备」与「全屏」，右侧摘要显示当前地形与影像来源；地形回退椭球时会标注「已回退椭球」，影像署名固定显示在画布下方的署名条。
- 地图左下角的「已定位设备」面板标注「原始 WGS-84 可见」，同时列出原始上报的 WGS-84 读数与转换后的底图坐标，便于核对上报值。

### 媒体服务

- macOS `arm64/x64` 和 Windows `arm64/x64` 安装包均内置对应平台与架构的 ZLMediaKit。
- 安装包内置对应平台与架构的 FFmpeg，RTMP 预览无需用户另行安装或配置 `FFMPEG_PATH`。
- 本地服务提供 RTMP、RTSP、HLS、HTTP API 和 RTP Proxy/GB28181 能力。
- 可保存多个远程 ZLMediaKit、SRS 或 SecretEMS 服务。
- 根据应用名和流 ID 生成 RTMP、RTSP、HLS、WHIP 和 WHEP 地址。
- 本地 ZLMediaKit 和 SecretEMS 支持 DJI 推流的实时 SEI 诊断。
- 支持使用 HLS.js 直接预览 HLS 流。
- 媒体中心右侧提供当前服务的码流预览：ZLM 可选 HLS / WebRTC，SRS 使用 HLS，SecretEMS 使用 HTTP-TS；本地 ZLMediaKit 与 SecretEMS 在预览时同步启动 SEI 诊断，展示编码、视频 NAL、SEI 消息数、解析异常和最近消息，点击消息可查看 payloadType、长度、UUID、文本与 HEX。
- 设备 › 指令 › 相机与云台为每路视频保留预览框，开始直播后在卡片内自动播放。相机列表按网关上报的 `live_status` 显示推流状态，“停止推流”可停止该相机上报为正在推送的视频。推流中点击“在媒体页预览”可跳转到媒体中心自动播放，并查看 SEI 诊断。

### 错误码与诊断

- 错误码从「错误码」一级页面进入，可在大疆与草莓数据源之间切换。
- 内置 551 条上云错误码、92 条机场 HMS 告警和 26 条常见问题。
- 可按错误码、现象、原因、处理措施和物料搜索。
- `services_reply` 返回非零 `result` 时，自动关联错误说明、可能原因和处理建议。
- HMS 支持十六进制与十进制错误码查询。

### 数据版本与 WebDAV

- WebDAV 配置与历史版本统一从「设置 › 云同步」进入。
- 支持 Basic、Digest 和 Bearer Token 认证，可按需忽略自签名证书错误。
- 将连接配置、设备档案、对象存储、媒体服务、遥测数据和界面设置聚合为可移植版本。
- 数据使用 WebDAV 密码或 Token 派生的独立密钥进行 AES-256-GCM 加密后上传；端点凭据则使用应用内固定密钥加密保存。
- 本地数据变更后会防抖自动同步，并每 30 秒检查其他客户端上传的更新。
- 多客户端通过 WebDAV 条件锁串行提交，再按记录执行三方合并，避免整库相互覆盖。
- 可查看本地与云端最新版本、同步活动和云端历史，并恢复或删除指定版本。
- WebDAV 密码或 Token 变更后无法解密用旧密钥创建的历史版本；轮换凭据前请保留旧密钥或先恢复所需版本。

> 应用内固定密钥可避免凭据以明文出现在 JSON 中，但密钥会随应用发布包分发，不能防御同时获得应用包和用户数据的本机攻击者。
> 从旧版本升级时，应用会尝试读取原有 `safeStorage` 密文并立即迁移；迁移完成后的日常读写不再使用系统密码软件。
> 底图源配置不参与云同步：本地瓦片源保存的是绝对路径，跨机器同步后会失效；URL 模板含 API Key，同步出去会造成泄露。

### 应用更新

- 启动后静默检查 GitHub Releases，也可在“关于”窗口手动检查。
- 优先读取发布的签名更新清单 `latest.json`（Ed25519 签名、免 GitHub API 限流）：先验清单签名，再按清单中的 SHA-256 校验安装包；清单缺失的旧版本自动回退到 GitHub API + `SHA256SUMS.txt`。
- GitHub API 返回 403/429 时，自动改用公开 Release 地址和 `SHA256SUMS.txt` 检查版本，无需配置 Token；两条路径都失败时可通过发布页面手动下载。
- 自动选择当前系统与架构对应的 DMG 或 Windows 安装包并显示下载进度。
- 下载完成前校验安装包完整性；校验通过后可自动安装并重启应用。
- 设置页的“常规”分区汇总本地数据与软件更新状态，可直接跳转到更新分类。

## 安装与运行

### 使用发布包

从 GitHub Releases 下载与电脑平台对应的文件：

- Apple Silicon Mac：`mac-arm64` DMG 或 ZIP。
- Intel Mac：`mac-x64` DMG 或 ZIP。
- 64 位 Windows：`windows-x64` 安装版、便携版或 ZIP。
- ARM Windows：`windows-arm64` 安装版、便携版或 ZIP。

Windows 安装版可选择安装目录；便携版可直接运行。发布页同时提供 `SHA256SUMS.txt` 用于校验下载文件。安装包文件名形如 `HangarLab.Studio-<版本>-<平台>-<架构>`。

### macOS 提示应用“已损坏”

macOS 发布包使用免费的 ad-hoc 签名，不需要 Apple Developer 证书。签名可以保证应用包内容完整，但无法获得 Apple 公证，因此首次安装时需要手工允许应用运行。

1. 将 `HangarLab Studio.app` 拖入“应用程序”。
2. 双击应用并关闭系统拦截提示。
3. 打开“系统设置 > 隐私与安全性”。
4. 在“安全性”区域找到 航坞联调台，点击“仍要打开”。
5. 使用登录密码或 Touch ID 确认。以后可正常双击运行当前版本。

也可以在 Finder 中按住 `Control` 点击应用，选择“打开”。如果系统仍然显示“已损坏”，确认安装包来自本项目发布页后，可在终端执行：

```bash
xattr -dr com.apple.quarantine "/Applications/HangarLab Studio.app"
open "/Applications/HangarLab Studio.app"
```

每次下载新版本时，macOS 都可能要求重新确认。公开发布且希望用户直接双击运行时，仍然只能使用 Developer ID 签名和 Apple 公证。

### 从旧版本升级（DJI Cloud Studio → 航坞联调台）

- 只改对外名称与图标：`appId` 与签名标识保持 `com.dji-cloud-studio.desktop`，macOS 会把新旧版本视为同一个应用，直接覆盖安装。
- 应用数据目录名改为 `HangarLab Studio`。首次启动时会把旧目录 `~/Library/Application Support/DJI Cloud Studio` 下的连接配置、加密凭据、设备档案、WebDAV 配置与同步状态、底图源和界面状态复制到新目录，旧目录原样保留，可回退旧版本；瓦片与媒体服务运行目录属于可重建缓存，不复制。
- `localStorage` 键名沿用 `dji-cloud-studio.*` 前缀，WebDAV 备份格式标识与云端目录名也保持不变，历史云端备份仍可正常识别和恢复。
- 更新检查按安装包文件名后缀匹配，因此新命名的安装包仍能被旧版本发现；升级完成后首次启动执行上面的数据迁移。

### 本地开发运行

环境要求：

- macOS 或 Windows。
- Node.js `22.12+`。
- npm `10.8.2`。

```bash
git clone https://github.com/Secret799/dji-cloud-debug-tool.git
cd dji-cloud-debug-tool
npm ci
npm run dev
```

`npm run dev` 会启动 Vite Renderer 和 Electron 桌面窗口。

## 功能使用方式

### 1. 配置 MQTT 连接

1. 点击顶栏连接信息，在已保存的连接列表中切换；需要新建或编辑连接时使用设备侧栏的连接设置。
2. 填写 Broker 地址、端口、协议版本、客户端 ID 和认证信息。
3. 使用 `mqtts` 或 `wss` 时，按需选择 CA、客户端证书和私钥。
4. 保存配置后点击“连接”。

### 2. 添加设备与订阅

1. 在左侧设备区添加机场、飞行器或 Pilot。
2. 填写设备 SN；机场设备还需选择 DJI 或草莓机场以及具体型号。
3. 确认自动生成的厂商 Topic，也可添加自定义 Topic。
4. 启用设备后，订阅会在连接成功或重连后自动恢复。

### 3. 检查和发布设备报文

1. 在设备工作台的“报文”页查看报文流或按 `tid` 聚合的事务。
2. 使用本设备/全部、Topic 类别、失败状态或 method、tid、bid、Topic、Payload 关键字筛选记录。
3. 在事务详情中核对请求、回执、耗时和错误码；未收到回执时等待窗口为 20 秒。
4. 从报文详情填入发布器，编辑 Topic、JSON Payload、QoS 和 Retain 后发送；重发会生成新的 `tid`。通用发布和重发均拒绝 `/drc/down` 下行，以及通过 `services` 发送 `drc_mode_enter` 或旧急停指令。
5. 需要长期保存时，将当前筛选结果导出为 NDJSON。

### 4. 查看遥测和设置属性

1. 在设备工作台选择已发现的机场或飞行器。
2. 查看合并后的 OSD/state 字段、设备在线状态和型号信息。
3. 对可写属性点击设置操作，根据类型和约束填写新值。
4. 发送后等待 `property/set_reply` 并检查结果。

### 5. 发送设备控制指令

1. 打开设备工作台的“指令”页签。
2. 选择机场、飞行、负载、喊话器或直播指令。
3. 核对网关 SN 和可编辑 JSON Payload。
4. 确认危险操作后发送，在右侧回执列查看成功、失败、超时或中断状态；指令 › 远程日志和指令 › 固件升级发出的服务请求也会在这里标注来源。
5. 失败回执可就地展开错误码说明，或点击“在报文中查看”跳到报文页的完整事务。
6. 指令页已移除旧的急停模板，会提示「急停将在实时飞控面板提供」；急停在「指令 › 实时飞控」子页签的应急区，进入 DRC 后可用。
7. 模拟会话没有界面入口。开发验证用 `npm test -- src/main/drc-session.test.ts`，无需机场或 MQTT Broker；开发版的 `DJI_STUDIO_ENABLE_DRC_SIMULATION=1` 也只启用内存模拟。模拟会话未结束时不能恢复 WebDAV 备份。
8. 只读投影可用 `npm test -- src/main/drc-telemetry.test.ts src/main/mqtt-manager.test.ts` 验证；渲染端通过 `window.djiApi.drc.onTelemetry` 监听批次并在卸载时调用返回的注销函数。
9. 真实 DRC 链路仅供连接自有 Dock 2/3 的台架联调：开发版以 `DJI_STUDIO_ENABLE_DRC=1 npm run dev` 启动，先连上机场所在的控制配置，再在开发者工具中分两步进入：先调用 `window.djiApi.drc.prepareEnter({ profileId, gatewaySn, brokerProfileId, osdFrequency, hsiFrequency })`（两个频率为 1–30 的整数），核对返回的脱敏摘要（机场 SN、连接名、Broker 地址、TLS、频率与「将先获取飞行控制权」提示）；再在 30 秒内调用 `window.djiApi.drc.enter(confirmId)`。确认 ID 只能用一次，过期、换设备、改配置、连接重连或窗口失焦都会被拒绝，需重新准备。主进程会先下发 `flight_authority_grab`，严格匹配回执且 `result` 为 0 才建立专用链路并下发 `drc_mode_enter`；抢权失败或 10 秒超时不进入、不重试。`drc.link({ action: 'start' })` 一步进入已不可用。进入后从 `window.djiApi.drc.runtime()` 取 `sessionId`，用 `window.djiApi.drc.link` 发送 `stop`（急停）、`landing`（紧急降落）、`pause` 或 `exit`。`arm` 需通过机况门禁并命中 `DJI_STUDIO_DRC_STICK_SIGNOFF`（机型取拓扑的 `domain-type-subtype`，固件取飞行器 state 的 `firmware_version`，多项用逗号分隔），失败时返回原因；`release` 在 `fault` 且机场 2 秒内上报 `drc_state=0` 时解除隔离。2 秒新鲜度只用于 OSD 的 `mode_code` 与电量；控制源、低电量阈值、固件版本和 HMS 告警列表都是变化推送，只要求本次连接内收到过，拒绝原因会注明「需要设备在本次连接内上报过该字段」或「本次连接尚未收到 HMS 告警列表」，此时需让设备重新上报；重连后须重新收到。急停是否带顶层 `seq`、杆量帧是否附带 `gimbal_pitch` 尚未核实，可用 `DJI_STUDIO_DRC_STOP_SEQ=0`、`DJI_STUDIO_DRC_GIMBAL_PITCH=1` 切换。退出 DRC 不会自动返航或降落，请确认由返航或现场遥控器接管。单元测试：`npm test -- src/main/drc-link.test.ts src/main/drc-enter-confirm.test.ts src/main/drc-transport.test.ts src/main/drc-frames.test.ts`。
10. 解锁后由主进程以 8 Hz 发送 `stick_control`（相邻帧超过 200 ms 即停发、不追补），杆量经首发限幅后换算为官方通道值。`renew` 需每 150 ms 发送一次，携带 `pressedCodes`（键位白名单：W/S 升降、A/D 偏航、方向键俯仰/横滚）、`axes`（四轴 -1–1）与 `deadman`；按键快照须与主进程 `before-input-event` 观测一致，否则归中并停止。失焦、隐藏、最小化、锁屏、休眠、租约 500 ms 超时或连续非中位 15 秒都会归中并解除解锁，需重新解锁。渲染端纯逻辑见 `src/renderer/src/lib/drc-input.ts` 与 `src/renderer/src/lib/drc-panel.ts`。
11. 界面操作（开发版且 `DJI_STUDIO_ENABLE_DRC=1`）：在设备工作台选中已保存的 DJI Dock 2/3，打开「指令 › 实时飞控」子页签（SuperDock 不显示此入口）。选择 DRC Broker（只列出 TCP/TLS 连接）与 OSD/HSI 频率后点「准备进入」，在页内确认卡核对机场 SN、连接、Broker 地址、TLS 与频率，30 秒内点「确认进入」；确认卡不是弹窗，切设备、失焦或过期即作废。进入后点「解锁杆量」，被拒时原文显示主进程原因（如「真机杆量未签核」「本次连接尚未收到 HMS 告警列表」）；解锁后按住 W/S、A/D、方向键或拖动两个摇杆控制，松开即归中，切走子页签或一级页签即卸载并停止杆量。右侧应急区的「急停」「紧急降落」不弹确认、没有快捷键，紧急降落后急停仍可用；紧急降落不会回舱，落地后需人工拾取。「退出 DRC」不会自动返航或降落；遥控器接管或控制源变化会置顶提示并停止杆量；「已停发（设备未确认）」状态下，机场上报 `drc_state=0` 后可点「解除隔离」。
12. 指点飞行（台架）：以 `DJI_STUDIO_ENABLE_DRC=1 DJI_STUDIO_DRC_FLYTO_SIGNOFF=<机型>:<固件> DJI_STUDIO_FLYTO_LIMITS=5:300:40:150 npm run dev` 启动（示例为最大 5 m/s、距机场 300 m、椭球高 40–150 m，按现场批准值填写）。飞行器在空中「手动飞行」且同机场无 DRC 会话时，在「指令 › 指点飞行」子页签填写纬度、经度（WGS84）、目标椭球高与整数最大速度，或先在地图页开启「指点选点」点地表生成草稿，再点「填入经纬度」（高度须手填，GCJ-02/BD-09 底图不能选点）。点「准备指点飞行」后在页内确认卡核对目标点与椭球高、飞行器当前位置、距机场距离和指点飞行高度 `commander_flight_height`（本次连接内未上报则拒绝，需让设备重新上报），30 秒内「确认下发」；主进程先抢权，成功后才下发。执行中可「更新目标点」（只在指令飞行状态、只针对本工具任务，更新指令不带任务 ID，需再次确认）。「结束指点飞行」是单独放置的一键按钮：点一次即由主进程下发 `fly_to_point_stop`，不弹确认、没有快捷键、不抢默认焦点；主进程复查机场、连接 epoch、任务归属与指令飞行状态，同一时刻只允许一条在途、不自动重发；回执不代表已停止，以进度事件为准；不可用时按钮仍显示并写原因。关闭桌面端或退出应用不会结束正在执行的指点飞行，面板会常驻提示。「状态未知」不会自动结束，飞行器新鲜上报已不在指令飞行状态后可「解除跟踪」。任务未结束时同机场不能进入 DRC，通用发布器也不能发送 `fly_to_point*`。单元测试：`npm test -- src/main/fly-to-session.test.ts src/main/fly-to-target.test.ts`。

### 6. 上传远程日志

1. 在「设置 › 对象存储」中创建阿里云 OSS、Amazon S3 或 MinIO 配置。
2. 在设备工作台的「指令 › 远程日志」子页签查询机场或飞行器日志列表。
3. 选择日志文件和对象存储目标，设置 Object Key。
4. 发起上传后查看进度，必要时取消任务；切换到其他一级或二级页签再回来，上传选择与进度仍保留。

### 7. 执行固件升级

1. 在「设置 › 对象存储」中配置可用的 OSS/S3/MinIO，并确保目标机场已连接。
2. 打开设备工作台的「指令 › 固件升级」子页签。
3. 选择本地固件包、上传目标和升级设备。
4. 等待上传完成，核对 URL、MD5、大小、当前版本和目标版本。
5. 发送升级任务并查看下载、安装和结果进度；切换到其他页签再回来，上传与下发状态仍保留。

### 8. 查看设备三维位置

1. 打开侧边栏的「地图」；首次启动已自动带一个零 Key 的 OpenStreetMap 影像源并设为默认，无需配置即可看到带 © OpenStreetMap contributors 署名的底图。
2. 需要更换底图时点击工具栏的「配置底图源」，选择预设或手动填写；把来源全部删除后不会自动重新预置。
3. 在线场景可直接选用高德或天地图预设并填写 API Key；离线场景选择「本地瓦片目录」或「本地 MBTiles 文件」并指定路径。
4. 点击「测试可用性」确认底图源可读取，再点击「保存」。
5. 保存后地图会加载底图，已上报定位的设备自动出现在地球上。
6. 需要地形时，在同一弹窗里把「图层」切到「地形」，选择 Cesium World Terrain / ArcGIS WorldElevation3D 预设，或选择自定义地形地址并填写自建 quantized-mesh 服务的根地址（即提供 `layer.json` 的地址）。
7. 两个地形预设都要自行免费注册并申请开发者凭据：分别到 cesium.com/ion 与 developers.arcgis.com 注册后领取 Access Token / API Key（免费额度与服务条款以厂商说明为准），填入对应的「Cesium ion Access Token」/「ArcGIS API Key」字段后保存；自建服务不需要令牌时留空，填了令牌时令牌会以 `Authorization: Bearer <令牌>` 随地形请求发出。
8. 地形加载失败（令牌或地址为空、3 秒内没有返回、上游不可用）不会卡住地图：自动回退椭球并在顶部以琥珀色提示条说明「地形加载失败：…，已回退椭球」，点右侧「检查地形配置」回到弹窗；删除地形源同样回到椭球。
9. 配置了多个底图源时，在底图源列表里点右侧星标「设为默认」即可切换地图使用的底图；列表中的「默认」标记与工具栏右侧的影像来源会同步跟着走。
10. 点击「定位设备」可飞到设备所在区域；无定位的设备列在右下角，并标注「未上报 position」。
11. 点击地图上的设备点会返回该设备工作台，并自动打开「遥测」页签。

坐标系说明：设备上报的是 WGS-84。若使用高德等 GCJ-02 底图或百度等 BD-09 底图，程序会自动转换后再摆点。
核对上报值请查看地图左下角的「已定位设备」面板，其中同时列出原始 WGS-84 读数与转换后的底图坐标，
这是地图视图中核对上报值的入口；设备工作台的遥测表同样展示设备上报的原始经纬度。
转换算法为公开近似算法，存在 1~2 米量级误差。

### 9. 使用本地或远程媒体服务

1. 打开媒体中心。
2. 需要本地服务时，设置 HTTP/API、RTMP 和 RTSP 端口后启动内置 ZLMediaKit。
3. 需要远程服务时，添加 ZLMediaKit、SRS 或 SecretEMS 地址和认证信息。
4. 选择媒体服务，输入应用名和流 ID，复制生成的推流/播放地址。
5. 将推流地址填入 DJI 直播配置，再使用 HLS 地址预览。
6. 在媒体中心右侧“码流预览”选择 HLS / WebRTC（SecretEMS 固定 HTTP-TS）后点击“预览”；本地 ZLMediaKit 与 SecretEMS 会同时启动 SEI 诊断，点击最近消息可查看详情。
7. 在设备 › 指令 › 相机与云台选择流媒体服务，点击“开始直播”即可在对应卡片中预览。点“停止直播”后视频框恢复占位。需要查看 SEI 时，点击“在媒体页预览”，媒体中心会自动选中对应服务、应用名和流 ID 并开始播放。
8. 在左侧相机列表查看设备上报的状态。尚未收到有效状态时显示“尚未上报”。要停止直播中的相机，点击该行右侧的“停止推流”，无需配置流媒体服务器。

媒体页的 SEI 面板显示编码、帧或 NAL 计数、解析异常数以及最近的 `payloadType`、长度、UUID 和受限预览。本地解析只针对标准 H.264/H.265 SEI 语法，客户端不会将未公开的 payload 推断为飞行遥测字段。

内置 ZLMediaKit 默认端口：

| 服务 | 默认端口 |
| --- | ---: |
| HTTP / API / HLS | `9090` |
| RTMP | `1935` |
| RTSP | `8554` |
| WebRTC | `8000` |

### 10. 查询错误码

1. 打开一级导航的「错误码」，选择大疆或草莓数据源。
2. 输入上云错误码、HMS 编码或现象关键字。
3. 查看可能原因、处理措施、建议日志和物料信息。

### 11. 使用 WebDAV 数据版本

1. 打开「设置 › 云同步」，进入 WebDAV 设置。
2. 填写端点地址、认证方式和凭据；使用自签名证书时可选择忽略证书错误。
3. 测试连接并保存配置，应用会立即执行首次同步；之后的数据变更会自动同步。
4. 需要立即检查云端时也可点击“立即同步”。
5. 在云端版本列表中可恢复或删除指定版本；恢复完成后应用会重新加载。

### 12. 更新应用

1. 打开侧边栏底部的“关于”。
2. 点击“检查更新”，发现新版本后点击“下载安装”。应用会自动下载并校验安装包，然后完成安装并重启；Windows 使用静默安装，macOS 自动挂载 DMG 并替换应用。若系统权限或安装路径限制导致自动安装失败，可从发布说明页手动下载安装包。

## 常用 DJI Topic

机场设备默认生成以下订阅：

```text
sys/product/{sn}/status
thing/product/{sn}/osd
thing/product/{sn}/state
thing/product/{sn}/services_reply
thing/product/{sn}/events
thing/product/{sn}/requests
thing/product/{sn}/property/set_reply
thing/product/{sn}/drc/up
```

服务指令发送到 `thing/product/{gateway_sn}/services`，基本格式如下：

```json
{
  "tid": "uuid",
  "bid": "uuid",
  "timestamp": 1598411295123,
  "method": "cover_open",
  "data": {}
}
```

## 测试与本地构建

```bash
npm test             # 运行单元测试
npm run typecheck    # TypeScript 类型检查
npm run build        # 生成 Electron 生产文件到 out/
npm run smoke:ui     # 构建后启动真实窗口并检查核心页面
npm run smoke:toast  # 检查通知交互
npm run smoke:logs   # 检查远程日志流程
npm run smoke:mqtt   # 通过公网 Broker 进行 MQTT 发布/订阅回环
```

`smoke:mqtt` 会连接公网 Broker 并真实发布消息，不属于默认发布门禁。

### macOS 本地打包

```bash
npm run package:mac:arm64  # Apple Silicon DMG + ZIP
npm run package:mac:x64    # Intel DMG + ZIP
```

安装包和解包应用生成到 `release/`。本地打包脚本会从固定 commit 动态构建 ZLMediaKit；也可单独执行：

```bash
npm run build:zlm -- arm64
npm run build:zlm -- x64
```

打包脚本会自动下载并校验固定版本的 FFmpeg 官方源码，再编译包含 RTMP 预览和 RTSP H.264/H.265 SEI 解析所需能力的 LGPL 版本。也可提前准备：

```bash
npm run prepare:ffmpeg:mac -- arm64
npm run prepare:ffmpeg:mac -- x64
```

### Windows 打包

Windows `x64` 和 `arm64` 正式安装包仅通过 GitHub Actions 生成。缓存未命中时，Windows Runner 会使用 Visual Studio 2022 和 CMake 编译目标架构的 `MediaServer.exe`，并下载经 SHA-256 校验的对应架构 FFmpeg。每个安装包只会携带当前平台与架构的 MediaServer 和 FFmpeg。

Windows FFmpeg 固定使用 BtbN 的月末构建（当前为 `autobuild-2026-08-31-13-27`）。上游仅保留最近 14 个每日构建，月末构建保留两年；升级时应选择仍在保留期内的月末版本，并同步更新 `scripts/prepare-ffmpeg-windows.ps1` 中两个架构的文件名和 SHA-256，避免缓存失效后下载返回 404。

ZLMediaKit 不作为二进制资源提交到代码仓库。GitHub Actions 会为 macOS 和 Windows 的 `x64/arm64` 四种目标动态编译，并分平台、架构缓存 MediaServer 与许可证。默认分支推送、每周维护任务和手工触发都可预热缓存；发布 tag 时优先恢复缓存，仅在首次运行、缓存过期或构建脚本变化时重新编译。

## GitHub Actions Tag 自动发布

发布工作流位于 `.github/workflows/release.yml`。仓库需配置 Actions Secret `UPDATE_SIGNING_KEY`（Ed25519 私钥 PEM），用于签发更新清单；缺少该 Secret 时发布会失败。推送符合以下格式的 tag 后会自动执行：

- 正式版：`v1.0.1`
- 预发布版：`v1.0.1-beta.1`

### macOS 无证书签名

macOS 构建使用 electron-builder 的 `identity: "-"` 执行 ad-hoc 签名，并在上传产物前通过 `codesign --verify --deep --strict` 检查签名完整性，再使用 `scripts/macos-package-smoke.mjs` 实际启动签名后的应用、确认主进程与界面正常加载。ad-hoc 签名没有 Team ID，因此仅在应用自身的 entitlements 中设置 `com.apple.security.cs.disable-library-validation`，以允许加载随包签名的 Electron 框架；保留 Hardened Runtime。该流程不需要配置 GitHub Actions Secrets，也不会向 Apple 提交公证。

### 使用项目脚本发布

先确保当前代码已提交并推送：

```bash
git status
git push origin main
npm run release:tag -- 1.0.1
```

`release:tag` 会：

1. 检查工作区是否干净。
2. 创建带注释的 `v1.0.1` tag。
3. 将 tag 推送到 `origin`。

### 手工创建 tag

```bash
git tag -a v1.0.1 -m "Release v1.0.1"
git push origin v1.0.1
```

### Actions 执行内容

1. 在 Ubuntu Runner 上执行单元测试和生产构建。
2. 并行生成 macOS Apple Silicon 和 Intel 产物。
3. 恢复或下载对应平台与架构的 FFmpeg，校验后写入安装包资源。
4. 在 macOS 和 Windows Runner 上恢复对应平台与架构的 ZLMediaKit 缓存，缓存未命中时动态编译。
5. 并行生成 Windows `x64` 和 `arm64` 安装版、便携版和 ZIP。
6. 对 macOS 应用执行 ad-hoc 签名，并使用 `codesign` 验证签名完整性。
7. 确认 macOS 应用使用的是 ad-hoc 签名。
8. 生成 `SHA256SUMS.txt`。
9. 创建草稿 Release，上传所有产物后生成并签名 `latest.json`，再发布 Release。
10. 已发布的 Release 不可覆盖；需要重发时提升版本号并推送新的 tag。

在 GitHub Actions 页面手工执行 `workflow_dispatch` 可用于验证构建；只有 tag 触发的工作流会自动创建 GitHub Release。工作流会使用 tag 中的版本号更新安装包版本，无需为每次发布手工修改 `package.json`。

### CI 覆盖升级冒烟

`release.yml` 的 `upgrade-smoke` 作业在隔离的 macOS Runner 上验证「旧版 → 新版」覆盖升级，它是发布门禁：`release` 作业 `needs: [package, upgrade-smoke]`，冒烟不过不会创建 Release。

流程：下载上一个正式版（默认 `v1.3.1`）的 DMG 与本次 `mac-arm64` 产物 → 安装旧版 → 启动旧版并通过 `window.djiApi` 写入可识别的连接配置、媒体服务、底图源、WebDAV 配置与 `localStorage` → 关闭旧版 → 安装新版 → 启动并校验：

- 版本号、应用名 `HangarLab Studio`、`userData` 指向新目录；
- 四类配置与 `localStorage` 在界面/API 中仍然可读，标题显示「航坞联调台」；
- `.user-data-migrated.json` 的 `copied` 覆盖四类配置与 `Local Storage`，旧 `DJI Cloud Studio` 目录保留；
- 两个 bundle 的 `CFBundleIdentifier` 都是 `com.dji-cloud-studio.desktop`；
- 二次启动不重复迁移（`migratedAt` 不变）。

Runner 是干净的临时环境，因此**不要**给这个作业传 `--user-data-dir` 或 `DJI_STUDIO_SKIP_LEGACY_MIGRATION`，否则测到的不是真实迁移路径。手工触发（分支上验证时同样只打包、不发布）：

```bash
gh workflow run release.yml --ref <分支名>
```

本地只做脚本级检查时可加 `UPGRADE_SMOKE_DRY_RUN=1`，跳过两版启动，仅验证安装包解析与 appId；不要在本机默认用户目录下跑完整流程。

## 错误码数据

结构化错误码数据位于 `src/renderer/src/data/dji-error-codes.json`，来源工作簿包含“上云错误码”、“机场 HMS 告警”和“上云常见问题解决”三类数据。对 `328XXX` 类回复码，程序会按数据规则转换为 HMS 错误码进行二次查询。

## License

本项目源代码使用 [MIT License](LICENSE)。发布包中的 FFmpeg 和 ZLMediaKit 为独立第三方程序，适用其各自资源目录内附带的许可证。

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
