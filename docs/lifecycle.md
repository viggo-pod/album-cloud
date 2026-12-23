# Album Cloud 生命周期与状态流转契约规范

本文档是 `v1.0.0` 云相册核心资源生命周期、数据流转、异步处理与前端交互锚点的权威契约定义。v1 遗留的电商全链路（商品、订单、支付、定价、购物车、线索与访客社交资料）已在 `v1.0.0` 中彻底移除并完成架构解耦。

---

## 一、生命周期矩阵总览

| 契约编码 | 生命周期名称 | 关键参与端 | 核心驱动模式 | 异常与防护策略 |
| :--- | :--- | :--- | :--- | :--- |
| **LC-FOLDER-01** | 目录文件夹与 3 态视图切换 | Admin Web / API | 同步 HTTP + 客户端持久化 | CTE 深度防环（<=8）、循环移动检测 |
| **LC-ALBUM-01** | 相册创建、发布与过期管理 | Admin Web / API / Worker | 同步 HTTP + 异步定时任务 | 父链公开性递归穿透、过期自动下架 |
| **LC-MEDIA-01** | 媒体上传、分片续传、转码与变体生成 | Admin Web / API / Worker | TUS/分片断点续传 + 异步处理 | 24h 遗弃分片释放、30d 物理清除、锁序防 TOCTOU |
| **LC-ALLPHOTOS-01** | 全部照片素材库、自适应布局与批量操作 | Admin Web / API | 同步 HTTP 批处理 + 事务锁 | `albums -> media(id ASC)` 锁序、ZIP 流式打包 |
| **LC-RECYCLE-01** | 回收站两步恢复与多级物理级联清理 | Admin Web / API / Worker | 软删除 + 异步存储回收 | 备份清册新鲜度前置断言、Cloudflare CDN 边缘 Purge |
| **LC-SHARE-01** | 目录/相册公开分享、短链解析与海报渲染 | Public Web / API | 边缘缓存 + 客户端 Canvas | 速率限制、短链随机 Base62 编码防枚举 |
| **LC-SUBSCRIPTION-01** | 上新订阅与 Web Push 批量推送通道 | Public / Admin / Worker | 浏览器 Push API + 异步任务 | VAPID 签名鉴权、失效端点自动去活清理 |
| **LC-NOTIF-01** | 飞书自定义机器人 Webhook 运维告警 | Admin Web / API / Worker | 异步事件总线 (TaskQueue) | HMAC-SHA256 防重放、官方白名单防 SSRF |
| **LC-BACKUP-01** | Google Drive 云端双引擎灾备与快照 | Admin Web / API / Worker | 同步手动 + 异步轮询任务 | OAuth2/ServiceAccount 自动轮转、分月幂等覆盖 |
| **LC-VISITOR-01** | 访客多维抽屉与合规联系渠道导航 | Public Web | 客户端交互 + 严格白名单 | 违规社媒渠道硬过滤、全屏 Lightbox 二维码防形变 |
| **LC-STORAGE-LOCAL-01** | 访客免登录本地收藏与历史足迹 | Public Web | 纯客户端 `localStorage` | Zod 严格模式防污染、500/200 条容量上限去重置顶 |
| **LC-PHOTO-DETAIL-01** | 单图全屏沉浸浏览与原图直链下载保护 | Public Web / API | 客户端 Stage + 内存流渲染 | 速率限制、父链下载穿透覆盖、动态文字水印保护 |
| **LC-LEGAL-01** | 法律合规服务条款与双清单合规审查 | Public / Admin Web | 动态插值 + Hash 深度路由 | 国内/国际版双向切换、无账号声明与隐私隔离 |

---

## 二、核心生命周期契约细则

### `LC-FOLDER-01` 目录文件夹与 3 态视图生命周期
- **前端锚点**：
  - 页面：`apps/web/admin/pages/AdminDirectoryPage.tsx`
  - 组件：`CloudContainerGrid`、`CloudContainerSettingsDrawer`、`ConfirmDialog`
- **后端锚点**：
  - 路由：`apps/api/src/modules/folders.ts`（`GET/POST/PATCH/DELETE /api/v1/admin/folders/*`）
  - 批处理：`apps/api/src/modules/folders.ts`（`POST /api/v1/admin/directory/batch`）
  - 平铺列表：`GET /api/v1/admin/folders`
- **状态流转与逻辑流**：
  1. **视图切换与持久化**：支持 `'large'`（大图卡片）、`'medium'`（紧凑卡片）、`'tree'`（树形折叠列表）三态。客户端通过 `localStorage('ac:admin:directory-view-mode')` 读写持久化。切至 `tree` 视图时异步加载全量平铺树结构。
  2. **多级面包屑注入**：通过 `useTopBarHierarchy` 动态向顶栏注入全链路文件夹祖先节点面包屑；根目录展示店铺名称，子目录展示完整父级链路。
  3. **批量移动与归属变更**：触发移动时拉取文件夹平铺结构，目标选择器在确认前执行环路拦截。
- **异常路径与兜底策略**：
  - **防环检测（Cycle Prevention）**：前端通过 `collectBlockedMoveTargets(allFolders, selectedFolderIds)` 递归将选中的文件夹及其全部子孙文件夹节点列入 Blocked 集合，目标弹窗中强制禁用；后端执行 CTE 递归校验，深度超过 `FOLDER_MAX_DEPTH (8)` 或发现重复 `parent_id` 抛出 `400 VALIDATION_ERROR`。
  - **整链公开性**：仅当整条父级文件夹链路均满足 `visibility = 'public'` 且 `deleted_at IS NULL` 时，其内部相册才可对公网公开访问（`folderChainIsPublicSql`）。

---

### `LC-ALBUM-01` 相册创建、编辑与过期下架生命周期
- **前端锚点**：
  - 页面：`apps/web/admin/pages/AdminDirectoryPage.tsx`、`apps/web/admin/pages/AdminAlbumDetailPage.tsx`
  - 弹窗：新建相册 Dialog、相册设置抽屉
- **后端锚点**：
  - 路由：`apps/api/src/modules/albums.ts`
  - 核心逻辑：`apps/api/src/modules/album-lifecycle.ts`
  - 定时任务：`taskQueue` 注册的 `report:album-expiration` 处理器
- **状态流转与逻辑流**：
  1. **创建与发布**：新建默认 `status = 'published'`，`visibility = 'public'`（v2 已按 `当前公开端设计` 移除面向用户的私密相册口令/独立加密访问页入口）。
  2. **历史凭证自动吊销**：当相册转为 `draft`、`archived`、软删除进入回收站或所属父文件夹被设置为 `hidden` 时，事务内调用 `revokeAlbumShareLinks`，立即吊销任何残留历史分享凭证并记录审计日志。
  3. **定时过期下架**：若相册配置了 `expiresAt`，系统自动入队 `album-expiration` 延时任务；到期由 Task Worker 自动将相册移出公开索引并下架。
- **异常路径与兜底策略**：
  - **祖先链隐藏拦截**：若相册父级链上存在 `visibility = 'hidden'` 目录，公共 API 通过 `albumFolderChainNotHiddenOrDeletedSql` 强行返回 404，杜绝隐藏目录下的未授权访问。

---

### `LC-MEDIA-01` 媒体上传、分片续传断点、转码与衍生变体生命周期
- **前端锚点**：
  - 页面：`apps/web/admin/pages/AdminAlbumDetailPage.tsx`、`apps/web/admin/pages/AdminAllPhotosPage.tsx`
  - 上传器：文件分片断点续传器、视频上传进度条
- **后端锚点**：
  - 断点续传路由：`apps/api/src/modules/media-resumable-routes.ts`
  - 媒体元数据管理：`apps/api/src/modules/media.ts`
  - 转码与存储：`apps/api/src/modules/video-transcoding.ts`、`apps/api/src/modules/storage-lifecycle.ts`
- **状态流转与逻辑流**：
  1. **分片握手与上传**：客户端初始化分片会话（`resumable_upload_sessions`），生成租约；分片有序传输并校验分片 SHA256。
  2. **终态合并与变体生成**：所有分片上传完成后，服务端终态合并写入持久存储桶（R2/S3），提取宽、高、MIME、ByteSize，图片生成 WebP/AVIF 多阶缩略图（thumbnail, medium, large）；视频媒体入队 `transcode:video` 异步转码生成 MP4 H.264 与视频海报帧。
  3. **边缘访问同步**：调用 `syncMediaPublicEdgeVisibility` 刷新边缘公开前缀规则。
- **异常路径与兜底策略**：
  - **遗弃分片清理（Abandonment Cleanup）**：超过 24 小时未更新的分片会话由 `cleanupResumableUploads` 自动变更为 `aborted` 并回收临时分片文件；超过 30 天的废弃会话记录物理清除。
  - **上传并发安全**：终态合并时对 `resumableUploadSessions` 加行锁，避免重复终态合并竞争。

---

### `LC-ALLPHOTOS-01` 全部照片（All Photos）素材库与批量归档生命周期
- **前端锚点**：
  - 页面：`apps/web/admin/pages/AdminAllPhotosPage.tsx`
  - 组件：`CloudPhotoGrid`、`CloudBatchBar`、目标相册选择器 `Dialog`、上传选择菜单 `Drawer`
- **后端锚点**：
  - 路由：`apps/api/src/modules/media.ts`（`GET /api/v1/admin/media`、`POST /api/v1/admin/media/batch`）
- **状态流转与逻辑流**：
  1. **自适应浏览与过滤**：支持 3 列（紧凑小图）与 2 列（常规中图）自适应切换；支持按「全部素材」、「未归类相册素材」、「纯视频素材」即时客户端过滤。
  2. **批量编辑激活**：进入多选模式后，顶部与底部动态呼出 `CloudBatchBar`，支持单选、全选/反选与批量计数。
  3. **批量归入相册（`add_to_album`）**：选择目标相册后，发起批量请求；服务端在数据库事务中按 `albums -> media(id ASC)` 严格加排他锁与共享锁（`FOR SHARE`），防并发软删 TOCTOU 冲突；去重后批量插入 `album_items`，刷新目标相册封面与数量，记录审计日志。
  4. **批量移入回收站（`trash`）**：二次破坏性确认弹窗通过后，将素材软删除写入 `recycle_bin_items`。
  5. **批量打包下载（`download`）**：调用 `streamOriginalMediaZipDownload`，内存中流式将所选原图素材打包为 ZIP 流传输，零服务器本地磁盘临时文件开销。
- **异常路径与兜底策略**：
  - **部分失效容错**：归入相册时若部分素材已被物理删除，跳过失效条目，在响应中明确返回 `succeeded` 与 `failed` 清单，前端弹窗给出精确反馈。

---

### `LC-RECYCLE-01` 回收站软删除、恢复与物理级联清理生命周期
- **前端锚点**：
  - 页面：`apps/web/admin/pages/AdminRecycleBinPage.tsx`
  - 弹窗：`ConfirmDialog`（包含红色警示与条目数校验）
- **后端锚点**：
  - 路由：`apps/api/src/modules/storage-lifecycle.ts`（`/api/v1/admin/recycle-bin*、/api/v1/admin/storage/recycle-bin*`）
  - 异步任务：`TaskQueue` 中的 `upload:storage-cleanup` 处理程序
  - 调度程序：`apps/api/src/cli/lifecycle-worker.ts`
- **状态流转与逻辑流**：
  1. **软删除入站**：文件夹、相册或媒体删除时，仅打上 `deleted_at = NOW()` 标记，同时记录至 `recycle_bin_items`，保留期默认 30 天。
  2. **双向恢复（Restore）**：商家可单选或批量恢复；恢复时清除 `deleted_at` 标记；若原所属父文件夹已被永久清除，自动将恢复项提至根目录，防止孤儿悬空。
  3. **永久清理（Purge）**：商家在前端确认弹窗二次授权后，软删除条目彻底清除出数据库；同时向 `taskQueue` 写入异步持久化任务 `upload:storage-cleanup`。
  4. **异步存储回收与 CDN Purge**：Task Worker 消费清理任务，物理删除 S3/R2 存储桶对象，并调用 Cloudflare API 刷新边缘 CDN 缓存（`cloudflarePurge`）。
- **异常路径与兜底策略**：
  - **冷备完整性断言（Freshness Guard）**：执行硬删除前，系统通过 `backupManifestIsFresh` 校验本地灾备快照清单是否在安全时间窗口内，防止灾难性意外删库。
  - **Worker 异常捕获**：定时清理任务若遭遇网络抖动或存储驱动异常，捕获错误并触发飞书告警投递，保障运维可知性。

---

### `LC-SHARE-01` 目录/相册公开分享、短链与海报生命周期
- **前端锚点**：
  - 页面：`apps/web/public/pages/PublicDirectoryPage.tsx`、`apps/web/public/pages/PublicAlbumCloudPage.tsx`
  - 抽屉：`apps/web/src/components/cloud-share-drawer.tsx`
  - 弹窗：`cloud-share-drawer.tsx (inline Dialog)`、`cloud-share-drawer.tsx (inline Dialog)`
- **后端锚点**：
  - 路由：`apps/api/src/modules/public-cloud.ts`、`apps/api/src/modules/short-links.ts`
- **状态流转与逻辑流**：
  1. **公开访问与渲染**：访客端公开目录与相册免登录浏览；目录页支持卡片与平铺列表双密度展示；相册详情页展示拍摄/上传日期分组。
  2. **短链生成与重定向**：分享抽屉调用 `POST /api/v1/public/short-links` 生成短链编码（`/to?code=<code>`）；访客访问 `/to?code=<code>` 时，前端调用 `GET /api/v1/public/short-links/:code` 解析目标并跳转至合规公开目录或相册路径。
  3. **海报与二维码合成**：前端基于 HTML5 Canvas 动态将相册封面、标题、店铺 Logo 与公开落地页二维码合成精美宣传海报，支持直接保存至本地相册。
- **异常路径与兜底策略**：
  - **短链单向哈希防护**：短链编码使用加密安全随机生成，杜绝自增 ID 枚举遍历。

---

### `LC-SUBSCRIPTION-01` 上新订阅与 Web Push 批量推送生命周期
- **前端锚点**：
  - 组件：`apps/web/src/components/push-preferences.tsx`（内嵌于 `VisitorMoreDrawer`）
  - 商家端：`apps/web/admin/pages/AdminMePage.tsx`
- **后端锚点**：
  - 订阅路由：`apps/api/src/modules/notifications.ts`
  - 活动投递：`apps/api/src/modules/new-arrivals.ts`
  - 任务处理器：`task-handlers.ts` 中的 `report:new-arrival-campaign`
- **状态流转与逻辑流**：
  1. **访客授权与注册**：访客在“更多”抽屉开启订阅提醒，浏览器唤起 Push Permission 对话框；同意后向后端注册端点密钥并持久化语言偏好（locale）。
  2. **上新活动触发**：商家发布新相册并勾选推送提醒，系统入队 `report:new-arrival-campaign`。
  3. **分批异步广播**：Task Worker 按批次调用 Web Push 协议投递推送通知；若发现端点返回 410 Gone，自动在数据库中解绑失效端点。
- **异常路径与兜底策略**：
  - **安全撤回机制**：访客随时可在抽屉关闭开关，本地立即吊销凭证并通知后端注销订阅，严格保障访客隐私权。

---

### `LC-NOTIF-01` 飞书自定义机器人 Webhook 运维告警生命周期
- **前端锚点**：
  - 页面：`apps/web/admin/pages/AdminMePage.tsx`
  - 抽屉：飞书机器人配置抽屉（`admin-me-feishu-drawer`）、测试发送按钮（`admin-me-feishu-test-btn`）
- **后端锚点**：
  - 核心模块：`apps/api/src/modules/feishu-webhook.ts`
  - 测试路由：`POST /api/v1/admin/notifications/feishu/test`
  - 任务注册：`report:feishu-webhook`
- **状态流转与逻辑流**：
  1. **环境接入与状态感知**：通过服务端环境变量 `FEISHU_WEBHOOK_URL` 与可选 `FEISHU_WEBHOOK_SECRET` 注入。前端接口仅返回 `feishuWebhookConfigured: boolean`，严格杜绝密钥在 HTTP 响应中明文回显。
  2. **连通性校验（Test Ping）**：管理员点击「发送测试消息」，后端向飞书官方 API 推送连通性通知，校验网络与签名有效性。
  3. **异步运维告警分发**：当系统触发 `storage.quota_warning`（配额超限预警）、`recycle.purge_notice`（回收站到期通知）、`backup.completed`/`backup.failed`（云端备份事件）或 `lifecycle.error` 时，调用 `enqueueFeishuAlert` 入队，后台自动重试投递（最大 5 次）。
- **异常路径与兜底策略**：
  - **SSRF 域名白名单防护**：通过 `isAllowedFeishuWebhookUrl` 强校验，仅允许向官方域名（`open.feishu.cn` / `open.larksuite.com`）发送网络请求，拦截内网 IP 或恶意跳转地址。
  - **HMAC 防重放签名**：配置密钥时，后端自动生成基于 Unix 时间戳与密钥的 Base64 签名摘要防伪造。

---

### `LC-BACKUP-01` Google Drive 云端双引擎灾备与快照生命周期
- **前端锚点**：
  - 页面：`apps/web/admin/pages/AdminMePage.tsx`
  - 抽屉：云端备份抽屉（`admin-me-backup-drawer`）、手动触发按钮（`admin-me-backup-trigger-btn`）
- **后端锚点**：
  - 核心模块：`apps/api/src/modules/gdrive-backup.ts`
  - 触发路由：`POST /api/v1/admin/backups/gdrive/snapshot`
  - 任务注册：`report:gdrive-cloud-backup`
- **状态流转与逻辑流**：
  1. **凭证加载与换票**：支持 Service Account（Base64 JSON / 密钥文件）与 OAuth2 Refresh Token 双模式，通过 Google OAuth2 接口实时换取短效 Access Token。
  2. **快照数据包生成**：`buildCloudAlbumBackupSnapshot` 抽取 `schemaVersion: 'v1.0.0'` 的全量未删除文件夹、相册与 R2 媒体索引元数据（含 SHA256 与存储路径）。
  3. **分级目录幂等归档**：在 Google Drive 指定父目录下检查并创建 `YYYY-MM` 子文件夹，按 `album-cloud-snapshot-YYYY-MM-DD.json` 规则检索现有文件；存在则执行 PATCH 更新，不存在则发起 Multipart 创角上传。
  4. **运维告警级联通知**：备份成功或失败后，自动联动飞书机器人广播通知详细快照文件及统计摘要。
- **异常路径与兜底策略**：
  - **未配置环境防御**：未注入配置时手动触发接口返回 400 `GDRIVE_BACKUP_UNCONFIGURED`，前端禁用操作并提示配置环境变量。
  - **网络超时熔断**：Google API 所有请求均绑定 `AbortSignal.timeout(10_000)`，超时自动释放连接。

---

### `LC-VISITOR-01` 访客多维抽屉与合规联系渠道生命周期
- **前端锚点**：
  - 菜单抽屉：`apps/web/public/components/VisitorMoreDrawer.tsx`
  - 联系抽屉：`apps/web/src/components/contact-merchant-drawer.tsx`
  - 落地页面：`PublicDirectoryPage.tsx`、`PublicAlbumCloudPage.tsx`、`PublicAlbumCloudPage.tsx`
- **状态流转与逻辑流**：
  1. **顶部「更多」抽屉展开**：聚合通知提醒开关卡片、我的收藏与浏览历史快速入口、联系商家按钮以及服务条款与隐私政策合规链接。
  2. **底部「联系商家」抽屉展开**：展示商家 Avatar 头像、店铺名、简介 Bio、联系二维码以及全量合规社交媒体通道。
  3. **二维码沉浸放大与复制**：点击联系二维码拉起 `ImageLightbox` 全屏防形变查看；社媒条目根据类型自动分流为“一键复制剪贴板”（唤起 Toast）或“外链新窗口安全跳转”。
- **异常路径与兜底策略**：
  - **平台白名单防注入**：通过 `filterCompliantSocialLinks` 严格校验 `COMPLIANT_PLATFORM_SET`，非合规或格式错误的平台直接滤除，杜绝 XSS 与违规协议拉起。

---

### `LC-STORAGE-LOCAL-01` 访客免登录本地收藏与历史足迹生命周期
- **前端锚点**：
  - 页面：`apps/web/public/pages/PublicFavoritesPage.tsx`、`apps/web/public/pages/PublicHistoryPage.tsx`
  - 核心存储模块：`apps/web/src/lib/visitor-cloud-storage.ts`
- **状态流转与逻辑流**：
  1. **无感记录（View History）**：访客进入任意单图详情页时，自动捕获图片缩略图、相册 Slug、相册标题与媒体类型，更新时间戳并置顶存入 `ac_v2_view_history_v1`（硬上限 200 条，网格密度偏好存 `ac_v2_grid_density_v1`）。
  2. **收藏切换（Favorites Toggle）**：在大图页或详情卡片点击爱心图标，触发 `toggleVisitorFavorite`；已收藏则移出，未收藏则置顶追加进 `ac_v2_favorites_v1`（硬上限 500 条）。
  3. **独立维护与清除**：访客可进入收藏页/历史页进行全选批量移除或一键完全清空，所有数据完全保留在访客自身终端设备上。
- **异常路径与兜底策略**：
  - **防无痕模式崩溃与配额越界**：`getSafeLocalStorage` 统一拦截 `SecurityError` 与 `QuotaExceededError`；写入前通过 Zod Schema 解析过滤脏数据，确保纯 JSON 列表解析安全。

---

### `LC-PHOTO-DETAIL-01` 单图全屏沉浸浏览与原图直链下载保护生命周期
- **前端锚点**：
  - 页面：`apps/web/public/pages/PublicAlbumCloudPage.tsx`
  - 组件：`ImageLightbox`、五项底栏（下载原图 / 添加到我的 / 分享 / 联系商家 / 浏览历史）、原图探针
- **后端锚点**：
  - 路由：`apps/api/src/modules/public-cloud.ts`（`GET /api/v1/public/media/:id/download`）
  - 核心方法：`renderWatermarkedImage`（文字水印合成）
- **状态流转与逻辑流**：
  1. **沉浸式 Stage 渲染**：居中展示图片/视频媒体，支持左右箭头与键盘 Arrow 快捷切换；支持查看原始分辨率探测（`new Image()` 探针加载，避免界面白屏）。
  2. **下载权限鉴权流**：点击底栏「下载原图」，触发受保护 API。服务端严格校验：
     - 访问频率限制（30 次/分）；
     - 媒体处理就绪且已发布；
     - 所在相册与祖先目录处于公开状态且未被逻辑删除；
     - 相册自身开启下载且商户功能开通；
     - **祖先覆盖策略**：若任一祖先目录配置 `allowDownload: false`，则判定下载被禁止。
  3. **内存水印实时防护（Watermark Guard）**：若相册或祖先文件夹启用了水印，服务端在内存流中调用 `renderWatermarkedImage` 动态合成水印再返回；私有存储桶内原图保持纯净。
  4. **客户端 Blob 下载与内存回收**：前端通过带鉴权凭证的 fetch 读取二进制 Blob，创建临时 `URL.createObjectURL` 模拟下载；设置 4 秒延时计时器主动执行 `URL.revokeObjectURL` 释放浏览器内存。
- **异常路径与兜底策略**：
  - **下载禁用状态反馈**：未开启下载时，前端底栏按钮置灰禁用；直接请求接口则返回 403 `api.media.downloadForbidden`。

---

### `LC-LEGAL-01` 法律服务条款与双清单合规审查生命周期
- **前端锚点**：
  - 页面：`apps/web/public/pages/LegalPage.tsx`
  - 内容定义：`apps/web/public/pages/legal-content.ts`
  - 商家配置抽屉：`apps/web/admin/pages/AdminMePage.tsx` 中的合规设置抽屉
- **后端锚点**：
  - 设置持久化：`apps/api/src/modules/settings.ts`（键 `legalCompliance`）
- **状态流转与逻辑流**：
  1. **双适用版本切换**：支持国内合规版（`cn`）与国际通用版（`global`），根据界面语种自动初始化，并允许访客手动覆写切换。
  2. **双清单三页签路由**：隐私政策页面内建三页签，支持 URL Hash（`#checklist` 收集清单 / `#sharing` 共享清单）深度定位与分享直达。
  3. **主体信息动态穿透**：主体名称、联系邮箱、地址、第三方基础设施提供商政策外链及 ICP/公安备案号由商户设置自动插值呈现。
- **异常路径与兜底策略**：
  - **缺省安全回退**：若商户未配置专门联系邮箱，系统自动回退至所配置的有效社媒联系渠道，确保条款随时可达可联系。
