// 后端 API 英文文案词典（作为全量词条键唯一真源，编译期约束 zh-CN 完全对齐）
export const enUsApiMessages = {
  // 通用与网关错误
  'api.common.payloadTooLarge': 'Request payload exceeds allowed size',
  'api.common.invalidPayload': 'Invalid request payload',
  'api.common.invalidIdOrNumber': 'Invalid identifier or numeric parameter',
  'api.common.conflict': 'Resource already exists',
  'api.common.invalidReference': 'Referenced resource is invalid',
  'api.common.internalError': 'Internal server error',
  'api.common.requestRejected': 'Request rejected',
  'api.common.tooManyRequests': 'Too many requests',
  'api.common.invalidIdempotencyKey': 'Invalid X-Idempotency-Key header',
  'api.common.idempotencyConflict':
    'Idempotency key already used with different request payload',

  // 鉴权与权限
  'api.auth.originNotAllowed': 'Origin is not allowed',
  'api.auth.authenticationRequired': 'Authentication required',
  'api.auth.permissionDenied': 'Permission denied',
  'api.auth.organizationRequired': 'Organization context is required',
  'api.auth.approvalTargetMismatch': 'Approval target does not match action',
  'api.auth.ownerOrAdminRequired': 'Owner or admin role is required',
  'api.auth.invalidLoginRequest': 'Invalid login request',
  'api.auth.singleStoreBrowserOnly':
    'Only the browser platform is supported in the single-store Web scope',
  'api.auth.validEmailOrPhoneRequired': 'A valid email or phone is required',
  'api.auth.credentialsNotConfigured':
    'Admin credentials are not configured in environment',
  'api.auth.invalidCredentials': 'Invalid credentials',
  'api.auth.sessionInvalid': 'Session is no longer valid',

  // 相册
  'api.albums.invalid': 'Invalid album',
  'api.albums.notCreated': 'Album was not created',
  'api.albums.notFound': 'Album not found',
  'api.albums.invalidItems': 'Invalid album media items',
  'api.albums.notRestorable': 'Album is no longer restorable',
  'api.albums.invalidItemRefs': 'Album media references are invalid',
  'api.albums.invalidFolder': 'Target folder does not exist or is in recycle bin',
  'api.albums.invalidDeleteMode': 'Invalid album delete mode',
  'api.albums.invalidMediaAttach': 'Invalid album media attachment payload',
  'api.albums.invalidMediaBatch': 'Invalid album media batch payload',
  'api.albums.targetAlbumNotFound': 'Target album does not exist or is in recycle bin',
  'api.albums.sameTargetAlbum': 'Target album must be different from source album',
  'api.albums.batchFailed': 'Album media batch operation failed for all selected items',
  'api.folders.invalid': 'Invalid folder input',
  'api.folders.notFound': 'Folder not found',
  'api.folders.parentNotFound': 'Target parent folder does not exist or is in recycle bin',
  'api.folders.cycleDetected': 'Cannot move a folder into itself or one of its descendants',
  'api.folders.maxDepthExceeded': 'Folder nesting depth exceeds the maximum limit of 8 levels',
  'api.folders.notCreated': 'Folder was not created',
  'api.directory.invalidQuery': 'Invalid directory query parameters',
  'api.directory.invalidBatch': 'Invalid directory batch operation payload',
  'api.directory.batchFailed': 'Directory batch operation failed for all selected items',
  'api.albums.expiredCannotPublish': 'Expired albums cannot be published',

  // 商品与分类属性

  // 互动、评论、埋点与联系店铺
  'api.albums.invalidApprovalOp': 'Invalid album approval operation',
  'api.engagement.invalidContactTarget': 'Invalid contact target',

  // 询盘线索

  // 订单与优惠券

  // 支付

  // 一客一价与报价

  // 媒资库、分片上传、以图搜图与目录标签
  'api.media.notFound': 'Media not found',
  'api.media.downloadDisabled': 'Media download is not enabled',
  'api.media.watermarkConfigMissing':
    'Watermark protection is enabled but watermark text is not configured',
  'api.media.variantNotFound': 'Media variant not found',
  'api.media.mimeMismatch':
    'Only JPEG, PNG, WebP and MP4 files with matching MIME are accepted',
  'api.media.uploadRejected': 'Upload rejected',
  'api.media.fileSizeLimit':
    'Upload exceeds the configured file size limit ({maxUploadBytes} bytes)',
  'api.media.fileCountLimit': 'Upload exceeds the configured file count limit',
  'api.media.imageRequired': 'At least one image is required',
  'api.media.invalidPreflight': 'Invalid preflight payload',
  'api.media.invalidFilter': 'Invalid media library filter',
  'api.media.invalidIdFilter': 'Invalid media identifier filter',
  'api.media.invalidExportRequest': 'Invalid media export request',
  'api.media.duplicateMediaIds': 'Duplicate media identifiers are not allowed',
  'api.media.selectedUnavailable': 'Selected media is unavailable',
  'api.media.exportSizeLimit':
    'Media export exceeds the configured total size limit',
  'api.media.exportCreateFailed': 'Unable to create media export',
  'api.media.invalidBatchAction': 'Invalid media batch action payload',
  'api.media.batchFailed': 'Media batch operation failed for all selected items',
  'api.media.videoQueueUnavailable': 'Video processing queue is unavailable',
  'api.media.invalidId': 'Invalid media identifier',
  'api.media.failedVideoNotFound': 'Failed video not found',
  'api.media.videoRetryFailed': 'Video could not be queued for retry',
  'api.media.invalidPreviewRequest': 'Invalid media preview request',
  'api.media.previewNotFound': 'Media preview not found',
  'api.media.invalidApprovalOp': 'Invalid approval operation',
  'api.media.idRequired': 'Media id is required',
  'api.media.uploadInProgress': 'Media upload is still in progress',
  'api.media.stillReferenced': 'Media is still referenced',
  'api.media.stateChangedRetryDelete': 'Media state changed; retry the delete',
  'api.media.invalidSignature':
    'File signature does not match the declared media type',
  'api.media.disallowedMarkup':
    'Disallowed script or markup signature detected in media',
  'api.media.invalidMp4Brand': 'Invalid MP4 container brand',
  'api.media.inRecycleBin': 'Media with this checksum is in the recycle bin',
  'api.media.uploadAlreadyInProgress': 'Media upload is already in progress',
  'api.media.sessionConflict':
    'Media upload session conflicts with an existing media',
  'api.media.uploadKeyInvalid': 'Upload key does not identify a media object',
  'api.media.finalizationOwnerRequired':
    'Upload finalization owner is required',
  'api.media.finalizationLeaseLost': 'Upload finalization lease was lost',
  'api.media.fileTypeNotAllowed': 'Upload file type is not allowed',
  'api.media.byteCountMismatch': 'Upload byte count mismatch',
  'api.media.checksumMismatch': 'Upload checksum mismatch',
  'api.media.imageExtMismatch':
    'Image format does not match the declared file extension',
  'api.media.storageReservationExpired': 'Storage reservation expired',

  // 分片续传与媒资目录标签
  'api.resumable.initRequired':
    'filename, totalBytes and chunkSize are required',
  'api.resumable.positiveIntegers':
    'totalBytes and chunkSize must be positive integers',
  'api.resumable.invalidSession': 'Invalid upload session',
  'api.resumable.sessionNotFound': 'Upload session not found',
  'api.resumable.chunkRequired': 'offset and chunkBase64 are required',
  'api.resumable.chunkEmpty': 'Upload chunk must not be empty',
  'api.resumable.invalidChunk': 'Invalid upload chunk',
  'api.resumable.completeFailed': 'Upload could not be completed',
  'api.resumable.uploadOrChunkLimit':
    'Upload size or chunk size exceeds the configured limit ({limit} bytes)',
  'api.resumable.chunkLimit':
    'Upload chunk exceeds the configured limit ({limit} bytes)',
  'api.storage.membershipSingleFileLimit':
    'Upload exceeds the membership single-file limit',
  'api.storage.membershipStorageQuota':
    'Upload exceeds the membership storage quota',
  'api.mediaTaxonomy.invalidBatchUpdate': 'Invalid batch media update',
  'api.mediaTaxonomy.mediaNotFound': 'One or more media records were not found',
  'api.mediaTaxonomy.invalidOrder': 'Invalid media order payload',
  'api.mediaTaxonomy.duplicateOrderIds': 'Duplicate media IDs in order payload',

  // 店铺设置与存储生命周期
  'api.settings.invalid': 'Invalid settings: {fields}',
  'api.settings.ownerOnlyCaps':
    'Only organization owners can adjust retention or upload caps',
  'api.settings.exceedsHostLimits':
    'Upload settings cannot exceed host server limits',
  'api.settings.invalidPublicQuery': 'Invalid public settings query',
  'api.settings.posterTranslateEmpty': 'Please enter source copy before translating',
  'api.settings.translationUnavailable': 'Translation service is not configured',
  'api.settings.translationFailed': 'Translation generation failed, please retry',
  'api.storage.invalidRecycleId': 'Recycle-bin id is invalid',
  'api.storage.recycleNotFound': 'Recycle-bin item not found',
  'api.storage.recycleNotRestorable': 'Recycle-bin item is no longer restorable',
  'api.storage.recycleCannotPurgeYet': 'Recycle-bin item cannot be purged yet',
  'api.storage.invalidRecycleBatch': 'Invalid recycle-bin batch payload',
  'api.storage.recycleBatchFailed': 'Recycle-bin batch operation failed for all selected items',

  // 批量运营与价格批次

  // 目录导入

  // 推送与上新聚合批次
  'api.notifications.invalidPreferences': 'Invalid push preference payload',
  'api.notifications.unavailable': 'Push notifications are unavailable',
  'api.notifications.invalidSubscription': 'Invalid push subscription',
  'api.notifications.endpointBoundElsewhere':
    'Push endpoint is already bound to another visitor',
  'api.notifications.invalidEndpoint': 'Invalid push endpoint',
  'api.arrivals.campaignNotFound': 'Campaign not found',
  'api.arrivals.invalidCampaignUpdate': 'Invalid campaign update payload',
  'api.arrivals.notPendingWindow':
    'Campaign is not in pending window state',
  'api.arrivals.notWaitingToSend': 'Campaign is not waiting to send',
  'api.arrivals.cannotCancel':
    'Campaign cannot be cancelled in its current state',
  'api.arrivals.pushNotConfigured': 'Web Push is not configured on the server',
  'api.arrivals.invalidPreviewSubscription':
    'Invalid push subscription for test preview',
  'api.arrivals.digestTitle': '{storeName}: {count} New Albums',
  'api.arrivals.singleBody': 'New album published — tap to browse photos',
  'api.arrivals.digestBody': '{sampleNames} and more are live now',
  'api.arrivals.previewTitle': 'Subscription Alert Preview Test',
  'api.arrivals.previewBody':
    'Web Push channel is active and ready for aggregated album updates.',
  'api.arrivals.previewSubscriptionExpired':
    'Browser push subscription expired; re-grant permission first',
  'api.arrivals.previewDeliveryFailed':
    'Failed to deliver test Web Push notification',

  // 隐私、私密分享、短链、任务与社交域
  'api.shares.invalidLink': 'Invalid share link',
  'api.media.downloadForbidden': 'Downloading is not allowed for this content',
  'api.directory.folderNotFound': 'Folder not found or not accessible',
  'api.shortLinks.invalidTarget': 'Invalid short link target',
  'api.shortLinks.notFound': 'Short link not found',
  'api.feishu.unconfigured':
    'Feishu webhook is not configured in server environment',
  'api.feishu.deliveryFailed': 'Feishu webhook delivery failed',
  'api.gdrive.unconfigured':
    'Google Drive cloud backup is not configured in server environment',
  'api.gdrive.backupFailed': 'Google Drive backup failed',
} as const;

export type ApiMessageKey = keyof typeof enUsApiMessages;
