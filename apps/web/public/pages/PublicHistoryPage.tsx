import { appPaths, type VisitorViewHistoryItem } from '@album-cloud/contracts';
import { formatCompactDateTime } from '@/lib/locale-format.js';
import {
  clearVisitorViewHistory,
  readVisitorViewHistory,
  removeVisitorViewHistoryItem,
} from '@/lib/visitor-cloud-storage.js';
import { VisitorMediaCollectionPage } from '../components/VisitorMediaCollectionPage.js';

export function formatHistoryTimestamp(
  iso: string,
  locale: string,
  timeZone: string,
): string {
  return formatCompactDateTime(iso, locale, timeZone, iso);
}

const getHistoryCaption = (
  entry: VisitorViewHistoryItem,
  locale: string,
  timeZone: string,
) => formatHistoryTimestamp(entry.viewedAt, locale, timeZone);

/**
 * 访客端图片级带时间戳「浏览历史」页（F2-014）：
 * 对照 my-history.jpg 空间分布（顶栏标题 + 右侧编辑钮 + 图片网格 + 底部「已显示全部历史」提示），
 * 每张历史浏览图片下标精确展示具体浏览日期时间，支持批量移除、一键清空与点击回跳大图页。
 */
export default function PublicHistoryPage() {
  return (
    <VisitorMediaCollectionPage<VisitorViewHistoryItem>
      breadcrumbId="history"
      clearConfirmDescKey="public.cloud.clearHistoryConfirmDesc"
      clearConfirmTitleKey="public.cloud.clearHistoryConfirmTitle"
      clearItems={clearVisitorViewHistory}
      clearedToastKey="public.cloud.historyCleared"
      countKey="public.cloud.historyCountTotal"
      emptyKey="public.cloud.historyEmpty"
      endNoticeKey="public.cloud.historyEndNotice"
      fromRoute={appPaths.history()}
      getCaption={getHistoryCaption}
      readItems={readVisitorViewHistory}
      removeItem={removeVisitorViewHistoryItem}
      removedToastKey="public.cloud.historyRemoved"
      testIdPrefix="public-history"
      titleKey="public.cloud.viewHistory"
    />
  );
}
