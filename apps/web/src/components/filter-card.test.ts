import { describe, expect, it } from 'vitest';
import {
  removeSavedFilterState,
  upsertSavedFilterState,
  type SavedFilterState,
} from './filter-card.js';

interface TestCriteria extends Record<string, unknown> {
  query: string;
  status: string;
  sort: string;
}

describe('filter-card saved filter reducer', () => {
  it('replaces the currently applied filter tag instead of appending duplicates', () => {
    let seq = 0;
    const createId = () => `id-${++seq}`;
    let state: SavedFilterState<TestCriteria> = { items: [], activeId: null };

    // 1. 首次保存“published”筛选，生成第 1 个标签并自动高亮为当前应用标签
    state = upsertSavedFilterState(
      state,
      { query: 'coat', status: 'published', sort: 'createdAt' },
      'coat',
      createId,
    ).nextState;
    expect(state.items).toHaveLength(1);
    expect(state.activeId).toBe('id-1');

    // 2. 在当前应用标签基础上修改条件并再次点击“保存筛选”，应原地替换而非新增第 2 个标签
    state = upsertSavedFilterState(
      state,
      { query: 'jacket', status: 'draft', sort: 'name' },
      'jacket',
      createId,
    ).nextState;
    expect(state.items).toHaveLength(1);
    expect(state.items[0]?.id).toBe('id-1');
    expect(state.items[0]?.label).toBe('jacket');
    expect(state.items[0]?.criteria.status).toBe('draft');
  });

  it('allows multiple distinct presets after clearing active selection and replaces applied one on edit', () => {
    let seq = 0;
    const createId = () => `id-${++seq}`;
    let state: SavedFilterState<TestCriteria> = { items: [], activeId: null };

    state = upsertSavedFilterState(
      state,
      { query: 'dress', status: '', sort: 'createdAt' },
      'dress',
      createId,
    ).nextState;

    // 清除激活态后再保存另一组不同筛选，才会新增第二个标签
    state = { ...state, activeId: null };
    state = upsertSavedFilterState(
      state,
      { query: 'shoes', status: 'published', sort: 'name' },
      'shoes',
      createId,
    ).nextState;
    expect(state.items.map((item) => item.label)).toEqual(['shoes', 'dress']);

    // 应用旧标签 'dress' 后调整条件再保存，必须原地替换 'dress' 而非新增第 3 个标签
    state = { ...state, activeId: 'id-1' };
    state = upsertSavedFilterState(
      state,
      { query: 'dress', status: 'archived', sort: 'updatedAt' },
      'dress',
      createId,
    ).nextState;
    expect(state.items).toHaveLength(2);
    expect(state.items.find((item) => item.id === 'id-1')?.criteria.status).toBe(
      'archived',
    );
  });

  it('deduplicates repeated saves with default fallback label or identical signature', () => {
    let seq = 0;
    const createId = () => `id-${++seq}`;
    let state: SavedFilterState<TestCriteria> = { items: [], activeId: null };

    state = upsertSavedFilterState(
      state,
      { query: '', status: '', sort: 'createdAt' },
      'Filter',
      createId,
    ).nextState;

    // 模拟未激活任何标签时再次使用默认名称保存（例如修改日期但未填关键词）
    state = { ...state, activeId: null };
    state = upsertSavedFilterState(
      state,
      { query: '', status: '', sort: 'name' },
      'Filter',
      createId,
    ).nextState;
    expect(state.items).toHaveLength(1);
    expect(state.items[0]?.criteria.sort).toBe('name');

    state = removeSavedFilterState(state, 'id-1');
    expect(state.items).toHaveLength(0);
    expect(state.activeId).toBeNull();
  });
});
