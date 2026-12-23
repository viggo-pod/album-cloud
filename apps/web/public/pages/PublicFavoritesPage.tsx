import { appPaths, type VisitorFavoriteItem } from '@album-cloud/contracts';
import {
  clearVisitorFavorites,
  readVisitorFavorites,
  removeVisitorFavorite,
} from '@/lib/visitor-cloud-storage.js';
import { VisitorMediaCollectionPage } from '../components/VisitorMediaCollectionPage.js';

const getFavoriteCaption = (entry: VisitorFavoriteItem) => entry.albumTitle;

/**
 * 访客端本地「我的收藏」页（F2-014）：
 * 读取浏览器 localStorage（VISITOR_FAVORITES_STORAGE_KEY），支持刷新持久、点击回跳大图页、批量移除与一键清空，
 * 严格免登录、零云端个人账号。
 */
export default function PublicFavoritesPage() {
  return (
    <VisitorMediaCollectionPage<VisitorFavoriteItem>
      breadcrumbId="favorites"
      clearConfirmDescKey="public.cloud.clearFavoritesConfirmDesc"
      clearConfirmTitleKey="public.cloud.clearFavoritesConfirmTitle"
      clearItems={clearVisitorFavorites}
      clearedToastKey="public.cloud.favoritesCleared"
      countKey="public.cloud.photoCountTotal"
      emptyKey="public.cloud.favoritesEmpty"
      enableBatchDownload
      enableSelectAll
      endNoticeKey="public.cloud.favoritesEndNotice"
      fromRoute={appPaths.favorites()}
      getCaption={getFavoriteCaption}
      readItems={readVisitorFavorites}
      removeItem={removeVisitorFavorite}
      removedToastKey="public.cloud.favoritesRemoved"
      testIdPrefix="public-favorites"
      titleKey="public.cloud.myFavorites"
    />
  );
}
