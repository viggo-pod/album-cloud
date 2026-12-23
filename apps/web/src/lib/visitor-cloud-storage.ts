import {
  VISITOR_FAVORITES_MAX_ITEMS,
  VISITOR_FAVORITES_STORAGE_KEY,
  VISITOR_GRID_DENSITY_STORAGE_KEY,
  VISITOR_VIEW_HISTORY_MAX_ITEMS,
  VISITOR_VIEW_HISTORY_STORAGE_KEY,
  visitorFavoriteItemSchema,
  visitorViewHistoryItemSchema,
  type VisitorFavoriteItem,
  type VisitorViewHistoryItem,
} from '@album-cloud/contracts';

export type VisitorGridDensity = 'small' | 'medium';
export type VisitorViewMode = 'medium' | 'large' | 'tree';

const VISITOR_VIEW_MODE_STORAGE_KEY = 'ac:user:view-mode';

function getSafeLocalStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** 读取访客端持久化的 3 态视图偏好（中图 / 大图 / 目录树）。 */
export function readVisitorViewMode(): VisitorViewMode | null {
  const storage = getSafeLocalStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(VISITOR_VIEW_MODE_STORAGE_KEY);
    return raw === 'medium' || raw === 'large' || raw === 'tree' ? raw : null;
  } catch {
    return null;
  }
}

/** 持久化访客端 3 态视图偏好（同步更新密度，确保收藏/历史与相册一致）。 */
export function writeVisitorViewMode(mode: VisitorViewMode): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    storage.setItem(VISITOR_VIEW_MODE_STORAGE_KEY, mode);
    if (mode === 'medium') {
      storage.setItem(VISITOR_GRID_DENSITY_STORAGE_KEY, 'small');
    } else if (mode === 'large') {
      storage.setItem(VISITOR_GRID_DENSITY_STORAGE_KEY, 'medium');
    }
  } catch {
    // 忽略无痕模式或存储配额异常
  }
}

/** 计算访客端初始 3 态视图（默认对齐既有密度偏好）。 */
export function resolveInitialVisitorViewMode(
  albumDefault?: VisitorGridDensity | null,
): VisitorViewMode {
  const storedMode = readVisitorViewMode();
  if (storedMode) return storedMode;
  const density = resolveInitialGridDensity(albumDefault);
  return density === 'medium' ? 'large' : 'medium';
}

/** 读取访客端持久化的相册网格密度偏好（小图 3 列 / 中图 2 列）。 */
export function readVisitorGridDensity(): VisitorGridDensity | null {
  const storage = getSafeLocalStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(VISITOR_GRID_DENSITY_STORAGE_KEY);
    return raw === 'small' || raw === 'medium' ? raw : null;
  } catch {
    return null;
  }
}

/** 持久化访客端相册网格密度偏好至浏览器 localStorage。 */
export function writeVisitorGridDensity(density: VisitorGridDensity): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    storage.setItem(VISITOR_GRID_DENSITY_STORAGE_KEY, density);
  } catch {
    // 忽略无痕模式或存储配额异常
  }
}

/** 计算相册页初始网格密度：优先访客本地偏好，其次相册默认配置，兜底小图 3 列。 */
export function resolveInitialGridDensity(
  albumDefault?: VisitorGridDensity | null,
): VisitorGridDensity {
  return readVisitorGridDensity() ?? (albumDefault === 'medium' ? 'medium' : 'small');
}

function writeJsonList(key: string, value: unknown): void {
  const storage = getSafeLocalStorage();
  if (!storage) return;
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // 忽略无痕模式或存储配额异常
  }
}

function readValidatedMediaList<T extends { mediaId: string }>(
  key: string,
  schema: { safeParse: (input: unknown) => { success: true; data: T } | { success: false } },
  maxItems: number,
): T[] {
  const storage = getSafeLocalStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: T[] = [];
    const seen = new Set<string>();
    for (const entry of parsed) {
      const checked = schema.safeParse(entry);
      if (checked.success && !seen.has(checked.data.mediaId)) {
        seen.add(checked.data.mediaId);
        valid.push(checked.data);
      }
      if (valid.length >= maxItems) break;
    }
    return valid;
  } catch {
    return [];
  }
}

/** 读取浏览器本地收藏列表（「添加到我的」= 本地「我的收藏」，免登录）。 */
export function readVisitorFavorites(): VisitorFavoriteItem[] {
  return readValidatedMediaList(
    VISITOR_FAVORITES_STORAGE_KEY,
    visitorFavoriteItemSchema,
    VISITOR_FAVORITES_MAX_ITEMS,
  );
}

/** 判断指定图片是否已保存在本地「我的收藏」中。 */
export function isVisitorFavorite(mediaId: string): boolean {
  return readVisitorFavorites().some((item) => item.mediaId === mediaId);
}

/** 切换指定图片的本地收藏状态（按 mediaId 去重，上限 500 条）。 */
export function toggleVisitorFavorite(
  input: Omit<VisitorFavoriteItem, 'savedAt'> & { savedAt?: string },
): { saved: boolean; items: VisitorFavoriteItem[] } {
  const current = readVisitorFavorites();
  const exists = current.some((item) => item.mediaId === input.mediaId);
  if (exists) {
    const next = current.filter((item) => item.mediaId !== input.mediaId);
    writeJsonList(VISITOR_FAVORITES_STORAGE_KEY, next);
    return { saved: false, items: next };
  }
  const candidate = visitorFavoriteItemSchema.safeParse({
    ...input,
    savedAt: input.savedAt ?? new Date().toISOString(),
  });
  if (!candidate.success) {
    return { saved: false, items: current };
  }
  const next = [
    candidate.data,
    ...current.filter((item) => item.mediaId !== candidate.data.mediaId),
  ].slice(0, VISITOR_FAVORITES_MAX_ITEMS);
  writeJsonList(VISITOR_FAVORITES_STORAGE_KEY, next);
  return { saved: true, items: next };
}

/** 从本地「我的收藏」移除单张图片。 */
export function removeVisitorFavorite(mediaId: string): VisitorFavoriteItem[] {
  const next = readVisitorFavorites().filter((item) => item.mediaId !== mediaId);
  writeJsonList(VISITOR_FAVORITES_STORAGE_KEY, next);
  return next;
}

/** 清空本地「我的收藏」。 */
export function clearVisitorFavorites(): void {
  writeJsonList(VISITOR_FAVORITES_STORAGE_KEY, []);
}

/** 读取浏览器本地图片级带时间戳浏览历史（上限 200 条）。 */
export function readVisitorViewHistory(): VisitorViewHistoryItem[] {
  return readValidatedMediaList(
    VISITOR_VIEW_HISTORY_STORAGE_KEY,
    visitorViewHistoryItemSchema,
    VISITOR_VIEW_HISTORY_MAX_ITEMS,
  );
}

/** 记录或刷新单张图片的浏览历史时间戳（按 mediaId 去重并置顶，上限 200 条）。 */
export function recordVisitorViewHistory(
  input: Omit<VisitorViewHistoryItem, 'viewedAt'> & { viewedAt?: string },
): VisitorViewHistoryItem[] {
  const current = readVisitorViewHistory();
  const candidate = visitorViewHistoryItemSchema.safeParse({
    ...input,
    viewedAt: input.viewedAt ?? new Date().toISOString(),
  });
  if (!candidate.success) {
    return current;
  }
  const next = [
    candidate.data,
    ...current.filter((item) => item.mediaId !== candidate.data.mediaId),
  ].slice(0, VISITOR_VIEW_HISTORY_MAX_ITEMS);
  writeJsonList(VISITOR_VIEW_HISTORY_STORAGE_KEY, next);
  return next;
}

/** 从本地浏览历史移除单条记录。 */
export function removeVisitorViewHistoryItem(
  mediaId: string,
): VisitorViewHistoryItem[] {
  const next = readVisitorViewHistory().filter((item) => item.mediaId !== mediaId);
  writeJsonList(VISITOR_VIEW_HISTORY_STORAGE_KEY, next);
  return next;
}

/** 清空本地浏览历史。 */
export function clearVisitorViewHistory(): void {
  writeJsonList(VISITOR_VIEW_HISTORY_STORAGE_KEY, []);
}

export const VISITOR_ORIGINALS_STORAGE_KEY = 'ac:user:cached-originals';
const VISITOR_ORIGINALS_MAX_ITEMS = 1000;

/** 读取访客浏览器已缓存/已查看原图的 mediaId 集合。 */
export function readVisitorCachedOriginalIds(): Set<string> {
  const storage = getSafeLocalStorage();
  if (!storage) return new Set();
  try {
    const raw = storage.getItem(VISITOR_ORIGINALS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === 'string'));
  } catch {
    return new Set();
  }
}

/** 判断指定图片是否在访客端浏览器已缓存/已查看过原图。 */
export function isVisitorOriginalCached(mediaId: string): boolean {
  return readVisitorCachedOriginalIds().has(mediaId);
}

/** 记录指定图片原图已在访客浏览器加载与缓存（去重并保留最新上限 1000 条）。 */
export function recordVisitorCachedOriginal(mediaId: string): void {
  const current = Array.from(readVisitorCachedOriginalIds());
  const next = [mediaId, ...current.filter((id) => id !== mediaId)].slice(
    0,
    VISITOR_ORIGINALS_MAX_ITEMS,
  );
  writeJsonList(VISITOR_ORIGINALS_STORAGE_KEY, next);
}

/** 清空原图缓存记录。 */
export function clearVisitorCachedOriginals(): void {
  writeJsonList(VISITOR_ORIGINALS_STORAGE_KEY, []);
}
