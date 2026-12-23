# Task Handler Contracts (`v1.0.0`)

## 目标

任务队列（`task_queue_tasks`）只允许在 `apps/api/src/infra/task-handlers.ts` 中显式注册的可信处理器执行；未注册的任务键必须 fail-closed 失败，不得伪造成功。处理器键由 `kind` 与 `payload.task` 组合而成。

## 当前已实现处理器

### `upload:storage-cleanup`
- **生产者**：媒体上传失败回滚、回收站永久清理与生命周期存储回收路径。
- **payload**：`{ "task": "storage-cleanup", "prefix": "media/<UUID>", "error"?: string }`。
- **约束**：`prefix` 仅允许指向单个媒体 UUID 目录；执行前后校验 lease，仅调用受控 `StorageAdapter.deletePrefix`，拒绝绝对路径或路径穿越。

### `report:album-expiration`
- **生产者**：生命周期巡检任务（`apps/api/src/cli/lifecycle-worker.ts`）。
- **职责**：处理已到期相册或分享链接的状态收敛与日志记录，执行前后校验 lease。

### `report:new-arrival-campaign`
- **生产者**：管理端上新推送活动触发路径（`apps/api/src/modules/new-arrivals.ts`）。
- **职责**：按批次向有效 `push_subscriptions` 投递 Web Push 通知并记录 `push_deliveries` 状态；失败按队列策略重试。

### `report:feishu-webhook`
- **生产者**：管理端测试消息与生命周期/推送汇总通知路径（`apps/api/src/modules/feishu-webhook.ts`）。
- **职责**：向白名单内的飞书官方 HTTPS Webhook 地址发送签名通知消息；未配置或校验失败时显式失败并按队列策略重试。

### `report:gdrive-cloud-backup`
- **生产者**：生命周期备份任务或管理端触发路径（`apps/api/src/modules/gdrive-backup.ts`）。
- **职责**：使用运营者配置的 Service Account（固定 `https://oauth2.googleapis.com/token`）或 OAuth 凭据将 JSON 快照按 `YYYY-MM/album-cloud-snapshot-<YYYY-MM-DD>.json` 幂等上传至 Google Drive。

### `translation:localized-copy`
- **生产者**：多语言文案异步翻译任务（`apps/api/src/modules/content-translations.ts`）。
- **职责**：调用已配置的翻译供应商（Google / Azure）并遵守月度字符配额（`TRANSLATION_MONTHLY_CHAR_LIMIT`），未配置凭据或超额时显式失败。

### `transcode:video`
- **生产者**：视频媒体上传入库后的异步转码路径（`apps/api/src/modules/media.ts`）。
- **职责**：使用受控超时（`FFMPEG_TIMEOUT_MS`）生成视频可播放变体与封面图，执行前后校验 lease 并回写媒体处理状态。

## 失败与隔离契约

- 所有未在 `task-handlers.ts` 注册的 `kind:task` 组合一律由 worker 显式标记失败。
- Worker 通过心跳续约 `TASK_LEASE_MS` 防止并发双跑，并在写入最终结果前再次确认 lease 归属。
