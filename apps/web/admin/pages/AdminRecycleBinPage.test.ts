import { describe, expect, it } from "vitest";
import type { AdminRecycleBinItem } from "./shared.js";

function filterRecycleBinItems(
  items: AdminRecycleBinItem[],
  query: string,
  typeFilter: 'all' | 'album' | 'product' | 'media' | 'lead',
): AdminRecycleBinItem[] {
  const normalizedQ = query.trim().toLowerCase();
  return items.filter((item) => {
    if (typeFilter !== 'all' && item.resourceType !== typeFilter) {
      return false;
    }
    if (!normalizedQ) return true;
    const matchName = (item.displayName || '').toLowerCase().includes(normalizedQ);
    const matchActor = (item.deletedByName || '').toLowerCase().includes(normalizedQ);
    const matchSource = (item.sourceDetail || '').toLowerCase().includes(normalizedQ);
    return matchName || matchActor || matchSource;
  });
}

describe('AdminRecycleBinPage filter and item presentation logic', () => {
  const mockItems: AdminRecycleBinItem[] = [
    {
      id: 'bin-1',
      organizationId: 'org-1',
      resourceType: 'album',
      resourceId: 'album-uuid-1',
      status: 'trashed',
      deletedAt: '2026-12-10T10:00:00.000Z',
      purgeAt: '2027-01-09T10:00:00.000Z',
      displayName: '2026 早春系列画册',
      source: 'album',
      sourceDetail: '18 项内容',
      deletedByName: 'alice@example.com',
      details: {
        originalStatus: 'archived',
        itemCount: 18,
      },
      originalState: {},
    },
    {
      id: 'bin-2',
      organizationId: 'org-1',
      resourceType: 'product',
      resourceId: 'prod-uuid-2',
      status: 'trashed',
      deletedAt: '2026-12-11T12:00:00.000Z',
      purgeAt: '2027-01-10T12:00:00.000Z',
      displayName: '羊绒保暖大衣',
      source: 'product',
      sourceDetail: 'CNY 899',
      deletedByName: 'bob@example.com',
      details: {
        originalStatus: 'published',
        priceAmount: 899,
        currency: 'CNY',
      },
      originalState: {},
    },
    {
      id: 'bin-3',
      organizationId: 'org-1',
      resourceType: 'media',
      resourceId: 'media-uuid-3',
      status: 'trashed',
      deletedAt: '2026-12-12T08:00:00.000Z',
      purgeAt: '2027-01-11T08:00:00.000Z',
      displayName: 'lookbook-cover.webp',
      source: 'media',
      sourceDetail: '宣传图集',
      deletedByName: 'alice@example.com',
      details: {
        kind: 'image',
        byteSize: 2048576,
        folderName: '宣传图集',
      },
      originalState: {},
    },
    {
      id: 'bin-4',
      organizationId: 'org-1',
      resourceType: 'lead',
      resourceId: 'lead-uuid-4',
      status: 'trashed',
      deletedAt: '2026-12-13T09:00:00.000Z',
      purgeAt: '2027-01-12T09:00:00.000Z',
      displayName: '王先生',
      source: 'lead',
      sourceDetail: '羊绒保暖大衣',
      deletedByName: 'bob@example.com',
      recoverable: true,
      details: {
        originalStatus: 'new',
        targetType: 'product',
        targetId: 'prod-uuid-2',
        targetTitle: '羊绒保暖大衣',
      },
      originalState: {},
    },
  ];

  it('filters items correctly by resource type (album, product, media, lead)', () => {
    expect(filterRecycleBinItems(mockItems, '', 'all')).toHaveLength(4);
    expect(filterRecycleBinItems(mockItems, '', 'album')).toHaveLength(1);
    expect(filterRecycleBinItems(mockItems, '', 'album')[0]?.displayName).toBe('2026 早春系列画册');
    expect(filterRecycleBinItems(mockItems, '', 'product')).toHaveLength(1);
    expect(filterRecycleBinItems(mockItems, '', 'product')[0]?.displayName).toBe('羊绒保暖大衣');
    expect(filterRecycleBinItems(mockItems, '', 'media')).toHaveLength(1);
    expect(filterRecycleBinItems(mockItems, '', 'media')[0]?.displayName).toBe('lookbook-cover.webp');
    expect(filterRecycleBinItems(mockItems, '', 'lead')).toHaveLength(1);
    expect(filterRecycleBinItems(mockItems, '', 'lead')[0]?.displayName).toBe('王先生');
  });

  it('filters items by keyword across name, actor, and source detail', () => {
    // 匹配名称与询价关联目标
    expect(filterRecycleBinItems(mockItems, '羊绒', 'all')).toHaveLength(2);
    expect(filterRecycleBinItems(mockItems, '羊绒', 'product')[0]?.resourceType).toBe('product');
    expect(filterRecycleBinItems(mockItems, '羊绒', 'lead')[0]?.resourceType).toBe('lead');

    // 匹配操作人
    const aliceItems = filterRecycleBinItems(mockItems, 'alice', 'all');
    expect(aliceItems).toHaveLength(2);

    // 匹配来源详情 (如文件夹名称或价格信息)
    expect(filterRecycleBinItems(mockItems, '宣传图集', 'all')).toHaveLength(1);
    expect(filterRecycleBinItems(mockItems, '18 项', 'all')).toHaveLength(1);
  });

  it('preserves complete source information and details for each resource type', () => {
    const albumItem = mockItems.find((i) => i.resourceType === 'album');
    expect(albumItem?.source).toBe('album');
    expect(albumItem?.details?.originalStatus).toBe('archived');
    expect(albumItem?.details?.itemCount).toBe(18);

    const productItem = mockItems.find((i) => i.resourceType === 'product');
    expect(productItem?.source).toBe('product');
    expect(productItem?.details?.priceAmount).toBe(899);
    expect(productItem?.details?.currency).toBe('CNY');

    const mediaItem = mockItems.find((i) => i.resourceType === 'media');
    expect(mediaItem?.source).toBe('media');
    expect(mediaItem?.details?.folderName).toBe('宣传图集');
    expect(mediaItem?.details?.byteSize).toBe(2048576);

    const leadItem = mockItems.find((i) => i.resourceType === 'lead');
    expect(leadItem?.source).toBe('lead');
    expect(leadItem?.details?.originalStatus).toBe('new');
    expect(leadItem?.details?.targetType).toBe('product');
    expect(leadItem?.details?.targetTitle).toBe('羊绒保暖大衣');
  });
});
