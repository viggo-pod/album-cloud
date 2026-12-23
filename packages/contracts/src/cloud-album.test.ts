import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SUBSCRIPTION_SETTINGS,
  DEFAULT_WATERMARK_CONFIG,
  FOLDER_MAX_DEPTH,
  VISITOR_FAVORITES_MAX_ITEMS,
  VISITOR_FAVORITES_STORAGE_KEY,
  VISITOR_GRID_DENSITY_STORAGE_KEY,
  VISITOR_VIEW_HISTORY_MAX_ITEMS,
  VISITOR_VIEW_HISTORY_STORAGE_KEY,
  albumDeleteModeSchema,
  albumMediaBatchActionSchema,
  albumV2CreateSchema,
  albumV2UpdateSchema,
  allMediaBatchActionSchema,
  directoryBatchActionSchema,
  folderCreateSchema,
  folderUpdateSchema,
  merchantProfileSettingsSchema,
  recycleBinBatchSchema,
  safeMediaOrHttpUrlSchema,
  subscriptionSettingsSchema,
  visitorFavoriteItemSchema,
  visitorViewHistoryItemSchema,
  watermarkConfigSchema,
} from './cloud-album.js';

const UUID_1 = '00000000-0000-4000-8000-000000000001';
const UUID_2 = '00000000-0000-4000-8000-000000000002';

describe('v2 cloud album contracts', () => {
  it('exposes expected constants and default configs', () => {
    expect(FOLDER_MAX_DEPTH).toBe(8);
    expect(VISITOR_FAVORITES_STORAGE_KEY).toBe('ac_v2_favorites_v1');
    expect(VISITOR_FAVORITES_MAX_ITEMS).toBe(500);
    expect(VISITOR_VIEW_HISTORY_STORAGE_KEY).toBe('ac_v2_view_history_v1');
    expect(VISITOR_VIEW_HISTORY_MAX_ITEMS).toBe(200);
    expect(VISITOR_GRID_DENSITY_STORAGE_KEY).toBe('ac_v2_grid_density_v1');
    expect(watermarkConfigSchema.parse({})).toEqual(DEFAULT_WATERMARK_CONFIG);
    expect(subscriptionSettingsSchema.parse({})).toEqual(
      DEFAULT_SUBSCRIPTION_SETTINGS,
    );
  });

  it('validates folder create/update with localized names and rejects blank names', () => {
    const created = folderCreateSchema.parse({
      parentId: UUID_1,
      name: { 'zh-CN': '2026春夏', 'en-US': 'SS2026' },
      visibility: 'public',
      isPinned: true,
    });
    expect(created.name).toEqual({ 'zh-CN': '2026春夏', 'en-US': 'SS2026' });

    expect(
      folderCreateSchema.safeParse({ name: '   ' }).success,
    ).toBe(false);
    // 严格拒绝未知语种键与非字符串值
    expect(
      folderCreateSchema.safeParse({
        name: { 'zh-CN': '有效', unknown: 'bad' },
      }).success,
    ).toBe(false);
    expect(
      folderCreateSchema.safeParse({
        name: { 'zh-CN': '有效', 'en-US': 123 },
      }).success,
    ).toBe(false);
    expect(
      folderUpdateSchema.parse({ visibility: 'hidden', allowDownload: false }),
    ).toEqual({ visibility: 'hidden', allowDownload: false });
  });

  it('validates v2 album inputs, delete modes, and batch actions', () => {
    const album = albumV2CreateSchema.parse({
      folderId: UUID_1,
      title: 'Toys 03 Dec-updated',
      visibility: 'public',
      defaultGridDensity: 'medium',
      photoSortOrder: 'asc',
      watermarkEnabled: true,
      allowShare: true,
      allowDownload: false,
      showContactButton: true,
    });
    expect(album.defaultGridDensity).toBe('medium');
    expect(albumDeleteModeSchema.parse('album_only')).toBe('album_only');
    expect(albumDeleteModeSchema.parse('with_media')).toBe('with_media');

    expect(
      directoryBatchActionSchema.parse({
        action: 'move',
        targetFolderId: null,
        items: [{ kind: 'folder', id: UUID_1 }],
      }).action,
    ).toBe('move');

    expect(
      albumMediaBatchActionSchema.parse({
        action: 'move',
        targetAlbumId: UUID_2,
        mediaIds: [UUID_1],
      }).action,
    ).toBe('move');

    expect(
      allMediaBatchActionSchema.parse({
        action: 'add_to_album',
        targetAlbumId: UUID_2,
        mediaIds: [UUID_1],
      }).action,
    ).toBe('add_to_album');

    expect(recycleBinBatchSchema.parse({ ids: [UUID_1] }).ids).toEqual([
      UUID_1,
    ]);
    // 批量接口拒绝重复 ID，且相册更新不允许篡改 slug
    expect(
      recycleBinBatchSchema.safeParse({ ids: [UUID_1, UUID_1] }).success,
    ).toBe(false);
    expect(
      directoryBatchActionSchema.safeParse({
        action: 'delete',
        items: [
          { kind: 'folder', id: UUID_1 },
          { kind: 'folder', id: UUID_1 },
        ],
      }).success,
    ).toBe(false);
    expect(
      albumV2UpdateSchema.safeParse({ slug: 'NewSlg' }).success,
    ).toBe(false);
  });

  it('validates merchant profile and rejects unsafe URL schemes, credentials, and traversal paths', () => {
    expect(
      merchantProfileSettingsSchema.parse({
        storeName: 'Atelier Cloud',
        logoUrl: '/media/abc/medium.webp',
        contactQrUrl: '  HTTPS://media.example.com/public/media/qr.webp  ',
        phone: '+61 400 000 000',
        bio: 'Minimalist cloud album',
      }).storeName,
    ).toBe('Atelier Cloud');

    for (const badUrl of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      '//evil.example/a.png',
      'https://user:pass@example.com/qr.png',
      '/media///bad',
      '/media/../secret',
    ]) {
      expect(safeMediaOrHttpUrlSchema.safeParse(badUrl).success).toBe(false);
      expect(
        merchantProfileSettingsSchema.safeParse({ contactQrUrl: badUrl })
          .success,
      ).toBe(false);
    }
  });

  it('validates visitor local favorites and timestamped view history items and blocks XSS thumbUrl', () => {
    const fav = visitorFavoriteItemSchema.parse({
      mediaId: UUID_1,
      albumSlug: 'Ab12Cd',
      albumTitle: 'Toys 03',
      thumbUrl: '/media/00000000-0000-4000-8000-000000000001/thumbnail.webp',
      mediaKind: 'image',
      savedAt: '2026-12-18T08:00:00.000Z',
    });
    expect(fav.mediaId).toBe(UUID_1);

    const hist = visitorViewHistoryItemSchema.parse({
      mediaId: UUID_2,
      albumSlug: 'Ab12Cd',
      albumTitle: 'Toys 03',
      thumbUrl: '/media/00000000-0000-4000-8000-000000000002/thumbnail',
      mediaKind: 'video',
      viewedAt: '2026-12-18T08:15:30.000Z',
    });
    expect(hist.viewedAt).toBe('2026-12-18T08:15:30.000Z');

    expect(
      visitorFavoriteItemSchema.safeParse({
        ...fav,
        thumbUrl: 'javascript:alert(1)',
      }).success,
    ).toBe(false);
    expect(
      visitorViewHistoryItemSchema.safeParse({
        ...hist,
        thumbUrl: 'data:text/html;base64,PHNjcmlwdD4=',
      }).success,
    ).toBe(false);
  });
});
