import { useCallback, useState } from 'react';
import { showToast } from '@/components/ui/toast.js';
import { adminApiGateway } from '@/lib/admin-api-gateway.js';

export interface AdminUploadProgress {
  current: number;
  total: number;
}

interface UseAdminMediaUploadOptions {
  t: (key: string, params?: Record<string, string | number>) => string;
  successKey: string;
  onAfterUpload?: (uploadedIds: string[]) => Promise<void>;
}

/**
 * 统一商家端批量图片/视频上传 Hook：
 * - 统一以 MIME 前缀 video/ 判定视频上传路径（消除相册页与全部照片页判定漂移）；
 * - 严格按服务端返回条数统计成功数；
 * - 自动失效 storageUsage 缓存并弹出统一进度/结果反馈。
 */
export function useAdminMediaUpload({
  t,
  successKey,
  onAfterUpload,
}: UseAdminMediaUploadOptions) {
  const [progress, setProgress] = useState<AdminUploadProgress | null>(null);

  const uploadFiles = useCallback(
    async (fileList: FileList | File[] | null) => {
      const files = fileList ? Array.from(fileList) : [];
      if (files.length === 0 || progress) return;

      setProgress({ current: 0, total: files.length });
      const uploadedIds: string[] = [];
      let failed = 0;

      try {
        for (let i = 0; i < files.length; i += 1) {
          const file = files[i]!;
          setProgress({ current: i + 1, total: files.length });
          try {
            const isVideo = file.type.toLowerCase().startsWith('video/');
            const results = isVideo
              ? await adminApiGateway.uploadVideoMediaFile(
                  file,
                  () => undefined,
                  async () => undefined,
                )
              : await adminApiGateway.uploadMediaFile(file, () => undefined);
            const normalized = Array.isArray(results) ? results : [results];
            for (const item of normalized) {
              if (item?.id) {
                uploadedIds.push(item.id);
              }
            }
          } catch {
            failed += 1;
          }
        }

        if (onAfterUpload && uploadedIds.length > 0) {
          await onAfterUpload(uploadedIds);
        } else if (onAfterUpload && uploadedIds.length === 0) {
          // 即使全部失败也不额外触发刷新
        } else {
          adminApiGateway.invalidateCache(adminApiGateway.paths.storageUsage);
        }
        if (uploadedIds.length > 0) {
          adminApiGateway.invalidateCache(adminApiGateway.paths.storageUsage);
        }

        if (failed > 0 && uploadedIds.length > 0) {
          showToast(
            t('admin.albumDetail.uploadPartial', {
              succeeded: uploadedIds.length,
              failed,
            }),
            { variant: 'error' },
          );
        } else if (uploadedIds.length > 0) {
          showToast(t(successKey, { count: uploadedIds.length }));
        } else {
          showToast(t('admin.albumDetail.uploadFailed'), { variant: 'error' });
        }
      } catch (err) {
        showToast(
          err instanceof Error
            ? err.message
            : t('admin.albumDetail.uploadFailed'),
          { variant: 'error' },
        );
      } finally {
        setProgress(null);
      }
    },
    [onAfterUpload, progress, successKey, t],
  );

  return {
    progress,
    isUploading: progress !== null,
    uploadFiles,
  };
}
