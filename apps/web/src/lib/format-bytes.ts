/** 统一字节大小紧凑格式化工具（用于相册数据与原图按钮提示）。 */
export function formatBytesCompact(
  bytes: number | undefined | null,
  options: { emptyLabel?: string; zeroKbUnder1Mb?: boolean } = {},
): string {
  const { emptyLabel = '0 B', zeroKbUnder1Mb = false } = options;
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes) || bytes <= 0) {
    return emptyLabel;
  }
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${zeroKbUnder1Mb ? kb.toFixed(0) : kb.toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
