/**
 * 访客端相册瀑布流（Shortest-Column Masonry）纯算法模块：
 * - 基于后端已提供的媒体 width / height 预计算纵横比，首屏即可锁定占位比例，实现 CLS = 0。
 * - 将高宽比（height / width）限幅在 [0.5, 2.0]，防止极端宽图或超长截图拉穿单列。
 * - 按当前排序顺序逐张分配到累计高度最小的列（相同时取最左列），保持左→右、上→下的自然阅读顺序。
 */

export const MASONRY_MIN_HEIGHT_RATIO = 0.5;
export const MASONRY_MAX_HEIGHT_RATIO = 2.0;
export const MASONRY_DEFAULT_GAP_WEIGHT = 0.04;

export interface MasonryAspectInput {
  width?: number | null;
  height?: number | null;
}

/**
 * 计算单张卡片的规范化高宽比（height / width），异常或缺失时回退为 1（正方形）。
 */
export function resolveMasonryHeightRatio(
  item: MasonryAspectInput,
  minRatio: number = MASONRY_MIN_HEIGHT_RATIO,
  maxRatio: number = MASONRY_MAX_HEIGHT_RATIO,
): number {
  const width = Number(item.width);
  const height = Number(item.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 1;
  }
  const raw = height / width;
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  return Math.min(maxRatio, Math.max(minRatio, raw));
}

/**
 * 返回可直接写入内联 CSS `aspectRatio` 的宽高比字符串（width / height）。
 */
export function formatMasonryAspectRatio(
  item: MasonryAspectInput,
  minRatio: number = MASONRY_MIN_HEIGHT_RATIO,
  maxRatio: number = MASONRY_MAX_HEIGHT_RATIO,
): string {
  const heightRatio = resolveMasonryHeightRatio(item, minRatio, maxRatio);
  const widthRatio = 1 / heightRatio;
  return `${Number(widthRatio.toFixed(4))}`;
}

export interface MasonryColumnEntry<T> {
  item: T;
  index: number;
  aspectRatio: string;
}

/**
 * 最短列贪心分列：将一维有序媒体列表分配至 `columnCount` 列。
 */
export function distributeMasonryColumns<T extends MasonryAspectInput>(
  items: readonly T[],
  columnCount: number,
  gapWeight: number = MASONRY_DEFAULT_GAP_WEIGHT,
): MasonryColumnEntry<T>[][] {
  const safeCount = Math.max(1, Math.floor(columnCount));
  const columns: MasonryColumnEntry<T>[][] = Array.from(
    { length: safeCount },
    () => [],
  );
  const heights = new Array<number>(safeCount).fill(0);

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    let targetCol = 0;
    let minHeight = heights[0]!;
    for (let col = 1; col < safeCount; col += 1) {
      if (heights[col]! < minHeight) {
        minHeight = heights[col]!;
        targetCol = col;
      }
    }

    const heightRatio = resolveMasonryHeightRatio(item);
    columns[targetCol]!.push({
      item,
      index,
      aspectRatio: `${Number((1 / heightRatio).toFixed(4))}`,
    });
    heights[targetCol] = minHeight + heightRatio + gapWeight;
  }

  return columns;
}
