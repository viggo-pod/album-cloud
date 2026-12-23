import type { ApiMessageKey } from './en-US.js';

// 后端 API 中文文案词典（受 ApiMessageKey 编译期严格校验，确保中英 key 100% 对齐）
export const zhCnApiMessages: Record<ApiMessageKey, string> = {
  // 通用与网关错误
  'api.common.payloadTooLarge': '请求数据体积超出允许限制',
  'api.common.invalidPayload': '请求参数格式无效',
  'api.common.invalidIdOrNumber': '标识符或数字参数格式无效',
  'api.common.conflict': '资源已存在或数据冲突',
  'api.common.invalidReference': '所引用的关联资源无效',
  'api.common.internalError': '服务器内部错误，请稍后重试',
  'api.common.requestRejected': '请求已被拒绝',
  'api.common.tooManyRequests': '请求过于频繁，请稍后再试',
  'api.common.invalidIdempotencyKey': '幂等请求头 X-Idempotency-Key 无效',
  'api.common.idempotencyConflict': '该幂等键已用于其他不同内容的请求',

  // 鉴权与权限
  'api.auth.originNotAllowed': '不被允许的请求来源',
  'api.auth.authenticationRequired': '请先登录后再操作',
  'api.auth.permissionDenied': '权限不足，无法执行此操作',
  'api.auth.organizationRequired': '缺少当前店铺组织上下文',
  'api.auth.approvalTargetMismatch': '审批目标与当前操作不匹配',
  'api.auth.ownerOrAdminRequired': '仅店主或管理员可执行此操作',
  'api.auth.invalidLoginRequest': '登录参数无效',
  'api.auth.singleStoreBrowserOnly': '当前单店 Web 版本仅支持浏览器端登录',
  'api.auth.validEmailOrPhoneRequired': '请输入有效的邮箱或手机号码',
  'api.auth.credentialsNotConfigured': '服务端环境变量尚未配置管理员凭据',
  'api.auth.invalidCredentials': '账号或密码错误',
  'api.auth.sessionInvalid': '登录会话已失效，请重新登录',

  // 相册
  'api.albums.invalid': '相册参数无效',
  'api.albums.notCreated': '相册创建失败',
  'api.albums.notFound': '相册不存在或不可访问',
  'api.albums.invalidItems': '相册照片条目参数无效',
  'api.albums.notRestorable': '相册已超过可恢复期限',
  'api.albums.invalidItemRefs': '相册内关联的媒资无效',
  'api.albums.invalidFolder': '所属文件夹不存在或已移入回收站',
  'api.albums.invalidDeleteMode': '无效的相册删除模式',
  'api.albums.invalidMediaAttach': '相册挂载照片参数无效',
  'api.albums.invalidMediaBatch': '相册批量照片操作参数无效',
  'api.albums.targetAlbumNotFound': '目标相册不存在或已移入回收站',
  'api.albums.sameTargetAlbum': '目标相册不能与当前相册相同',
  'api.albums.batchFailed': '相册照片批量操作全部失败，请检查选中项状态',
  'api.folders.invalid': '文件夹参数无效',
  'api.folders.notFound': '文件夹不存在或已移入回收站',
  'api.folders.parentNotFound': '目标父文件夹不存在或已移入回收站',
  'api.folders.cycleDetected': '禁止将文件夹移动到自身或其子孙文件夹下',
  'api.folders.maxDepthExceeded': '文件夹嵌套层级超过最大 8 级限制',
  'api.folders.notCreated': '文件夹创建失败',
  'api.directory.invalidQuery': '目录查询参数无效',
  'api.directory.invalidBatch': '批量操作参数无效',
  'api.directory.batchFailed': '批量操作全部失败，请检查目标目录或选中项状态',
  'api.albums.expiredCannotPublish': '已过期的相册不能发布上架',

  // 商品与分类属性

  // 互动、评论、埋点与联系店铺
  'api.albums.invalidApprovalOp': '无效的相册审批操作',
  'api.engagement.invalidContactTarget': '联系目标无效或私密分享访问已失效',

  // 询盘线索

  // 订单与优惠券

  // 支付

  // 一客一价与报价

  // 媒资库、分片上传、以图搜图与目录标签
  'api.media.notFound': '媒资文件不存在',
  'api.media.downloadDisabled': '店铺当前未开启文件下载权限',
  'api.media.watermarkConfigMissing': '已开启水印保护，但尚未配置水印文字',
  'api.media.variantNotFound': '请求的媒资清晰度版本不存在',
  'api.media.mimeMismatch': '仅支持格式与 MIME 一致的 JPEG、PNG、WebP 与 MP4 文件',
  'api.media.uploadRejected': '上传文件被系统安全策略拒绝',
  'api.media.fileSizeLimit': '上传文件大小超出限制（上限 {maxUploadBytes} 字节）',
  'api.media.fileCountLimit': '单次上传文件数量超出允许限制',
  'api.media.imageRequired': '请至少选择一张图片',
  'api.media.invalidPreflight': '上传预检请求参数无效',
  'api.media.invalidFilter': '媒资库筛选条件无效',
  'api.media.invalidIdFilter': '媒资 ID 筛选参数无效',
  'api.media.invalidExportRequest': '媒资打包导出请求无效',
  'api.media.duplicateMediaIds': '导出列表中存在重复的媒资 ID',
  'api.media.selectedUnavailable': '所选媒资部分不可用',
  'api.media.exportSizeLimit': '导出文件总大小超出系统允许上限',
  'api.media.exportCreateFailed': '创建媒资压缩导出任务失败',
  'api.media.invalidBatchAction': '照片批量操作参数无效',
  'api.media.batchFailed': '照片批量操作全部失败，请检查选中项状态',
  'api.media.videoQueueUnavailable': '视频转码队列服务暂不可用',
  'api.media.invalidId': '无效的媒资 ID',
  'api.media.failedVideoNotFound': '未找到对应的失败视频任务',
  'api.media.videoRetryFailed': '视频无法重新加入转码重试队列',
  'api.media.invalidPreviewRequest': '媒资预览请求参数无效',
  'api.media.previewNotFound': '媒资预览图不存在',
  'api.media.invalidApprovalOp': '无效的审批操作类型',
  'api.media.idRequired': '缺少媒资 ID',
  'api.media.uploadInProgress': '该媒资仍在上传或处理中，请稍候',
  'api.media.stillReferenced': '该媒资仍被相册或商品引用，无法直接删除',
  'api.media.stateChangedRetryDelete': '媒资状态已变更，请重新尝试删除',
  'api.media.invalidSignature': '文件头签名与声明的媒体类型不匹配',
  'api.media.disallowedMarkup': '检测到不允许的脚本或标记片段，文件已被拦截',
  'api.media.invalidMp4Brand': '无效的 MP4 容器编码格式',
  'api.media.inRecycleBin': '相同校验和的媒资文件位于回收站中',
  'api.media.uploadAlreadyInProgress': '相同媒资文件正在上传处理中',
  'api.media.sessionConflict': '上传会话与现有媒资记录冲突',
  'api.media.uploadKeyInvalid': '上传对象键无法关联到有效媒资记录',
  'api.media.finalizationOwnerRequired': '缺少上传完成归属标识',
  'api.media.finalizationLeaseLost': '上传处理租约已丢失，请重试上传',
  'api.media.fileTypeNotAllowed': '不支持上传该文件类型',
  'api.media.byteCountMismatch': '实际接收字节数与声明文件大小不一致',
  'api.media.checksumMismatch': '文件校验和（SHA-256）不匹配',
  'api.media.imageExtMismatch': '图片实际格式与文件扩展名不一致',
  'api.media.storageReservationExpired': '存储空间预留已过期，请重新发起上传',

  // 分片续传与媒资目录标签
  'api.resumable.initRequired': 'filename、totalBytes 与 chunkSize 为必填项',
  'api.resumable.positiveIntegers': 'totalBytes 与 chunkSize 必须为正整数',
  'api.resumable.invalidSession': '无效的分片上传会话',
  'api.resumable.sessionNotFound': '分片上传会话不存在或已过期',
  'api.resumable.chunkRequired': 'offset 与 chunkBase64 为必填项',
  'api.resumable.chunkEmpty': '上传分片内容不能为空',
  'api.resumable.invalidChunk': '无效的分片数据或偏移量',
  'api.resumable.completeFailed': '合并完成分片上传失败',
  'api.resumable.uploadOrChunkLimit':
    '上传文件或分片大小超出允许上限（{limit} 字节）',
  'api.resumable.chunkLimit': '上传分片大小超出允许上限（{limit} 字节）',
  'api.storage.membershipSingleFileLimit': '上传文件超出店铺套餐单文件大小限制',
  'api.storage.membershipStorageQuota': '存储空间已超出店铺套餐总配额上限',
  'api.mediaTaxonomy.invalidBatchUpdate': '批量更新媒资分类参数无效',
  'api.mediaTaxonomy.mediaNotFound': '所选媒资中有一项或多项不存在',
  'api.mediaTaxonomy.invalidOrder': '媒资排序参数无效',
  'api.mediaTaxonomy.duplicateOrderIds': '排序列表中存在重复的媒资 ID',

  // 店铺设置与存储生命周期
  'api.settings.invalid': '店铺设置项无效：{fields}',
  'api.settings.ownerOnlyCaps': '仅店主可调整数据保留期或上传大小上限',
  'api.settings.exceedsHostLimits': '上传大小设置不能超过服务端宿主机的最大限制',
  'api.settings.invalidPublicQuery': '公开设置查询参数无效',
  'api.settings.posterTranslateEmpty': '请先输入需要翻译的源语言文案',
  'api.settings.translationUnavailable': '翻译服务未配置',
  'api.settings.translationFailed': '译文生成失败，请稍后重试',
  'api.storage.invalidRecycleId': '回收站条目 ID 无效',
  'api.storage.recycleNotFound': '回收站中未找到该条目',
  'api.storage.recycleNotRestorable': '该回收站条目已过期或已被清理，无法恢复',
  'api.storage.recycleCannotPurgeYet': '该回收站条目尚处于保护期或被引用，暂不能彻底删除',
  'api.storage.invalidRecycleBatch': '回收站批量操作参数无效',
  'api.storage.recycleBatchFailed': '回收站批量操作全部失败，请检查选中项状态',

  // 批量运营与价格批次

  // 目录导入

  // 推送与上新聚合批次
  'api.notifications.invalidPreferences': '推送偏好设置参数无效',
  'api.notifications.unavailable': 'Web Push 浏览器推送服务暂不可用',
  'api.notifications.invalidSubscription': '浏览器推送订阅信息无效',
  'api.notifications.endpointBoundElsewhere': '该推送端点已绑定其他访客会话',
  'api.notifications.invalidEndpoint': '非法的推送服务端点地址',
  'api.arrivals.campaignNotFound': '未找到对应的上新推送批次',
  'api.arrivals.invalidCampaignUpdate': '上新推送批次更新参数无效',
  'api.arrivals.notPendingWindow': '仅待发送窗口期内的上新批次支持修改文案',
  'api.arrivals.notWaitingToSend': '当前上新批次不处于可立即发送的状态',
  'api.arrivals.cannotCancel': '当前状态下无法取消该上新推送批次',
  'api.arrivals.pushNotConfigured': '服务端尚未配置 Web Push 密钥参数',
  'api.arrivals.invalidPreviewSubscription': '用于预览测试的浏览器推送订阅信息无效',
  'api.arrivals.digestTitle': '{storeName} 更新了 {count} 本新相册',
  'api.arrivals.singleBody': '新相册已公开发布，点击立即浏览大图',
  'api.arrivals.digestBody': '{sampleNames} 等已更新，点击立即查看',
  'api.arrivals.previewTitle': '订阅提醒预览测试',
  'api.arrivals.previewBody': '您的浏览器通知通道连接正常，相册更新将按配置窗口聚合推送。',
  'api.arrivals.previewSubscriptionExpired': '浏览器推送订阅已过期，请重新授权通知权限',
  'api.arrivals.previewDeliveryFailed': '测试推送发送失败，请检查网络或推送服务配置',

  // 隐私、私密分享、短链、任务与社交域
  'api.shares.invalidLink': '私密相册分享链接无效或已过期',
  'api.media.downloadForbidden': '该内容不允许下载',
  'api.directory.folderNotFound': '文件夹不存在或无权访问',
  'api.shortLinks.invalidTarget': '短链生成目标参数无效',
  'api.shortLinks.notFound': '短链不存在或已失效',
  'api.feishu.unconfigured': '服务端尚未配置飞书机器人 Webhook 环境变量',
  'api.feishu.deliveryFailed': '飞书机器人 Webhook 消息投递失败',
  'api.gdrive.unconfigured': '服务端尚未配置 Google Drive 云端备份环境变量',
  'api.gdrive.backupFailed': 'Google Drive 云端备份快照上传失败',
};
