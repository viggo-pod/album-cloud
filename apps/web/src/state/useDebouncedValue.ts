// 防抖状态 Hook：用于搜索关键词与筛选输入，避免每次击键直发 API；flush() 递增修订号确保重复点击搜索按钮必触发查询
import { useCallback, useEffect, useState } from 'react';

export function useDebouncedValue<T>(
  value: T,
  delayMs = 1000,
): readonly [T, () => void, number] {
  const [debounced, setDebounced] = useState<T>(value);
  const [flushRevision, setFlushRevision] = useState(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebounced(value);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs, value]);

  // 提供立即同步方法（如按下回车或点击搜索按钮时跳过剩余防抖等待并强制刷新一次）
  const flush = useCallback(() => {
    setDebounced(value);
    setFlushRevision((current) => current + 1);
  }, [value]);

  return [debounced, flush, flushRevision] as const;
}
