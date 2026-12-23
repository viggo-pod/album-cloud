import { useCallback, useState } from 'react';

/** 统一管理列表/网格页面的批量多选状态（单选切换、全选/反选、清空与退出）。 */
export function useBatchSelection(totalIds: readonly string[]) {
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  const toggleItem = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelectedIds((prev) => {
      if (totalIds.length > 0 && prev.size === totalIds.length) {
        return new Set();
      }
      return new Set(totalIds);
    });
  }, [totalIds]);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const exitBatchMode = useCallback(() => {
    setBatchMode(false);
    setSelectedIds(new Set());
  }, []);

  return {
    batchMode,
    setBatchMode,
    selectedIds,
    setSelectedIds,
    toggleItem,
    toggleSelectAll,
    clearSelection,
    exitBatchMode,
  };
}
