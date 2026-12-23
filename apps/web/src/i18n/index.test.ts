import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from './en.js';
import { roleStorageKey } from '../lib/role-storage.js';
import {
  LOCALE_STORAGE_NAME,
  enumLabel,
  i18n,
  normalizeBrowserLocale,
  resolveEffectiveLocale,
} from './index.js';
import zhCN from './zh-CN.js';

describe('i18next modular configuration', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('translates parameterized photo counts across locales', async () => {
    await i18n.changeLanguage('zh-CN');
    expect(i18n.t('admin.directory.photoCount', { count: 12 })).toBe('12张照片');
    await i18n.changeLanguage('en-US');
    expect(i18n.t('admin.directory.photoCount', { count: 12 })).toBe('12 photos');
  });

  it('resolves enum labels with safe raw-code fallback', async () => {
    await i18n.changeLanguage('zh-CN');
    expect(enumLabel('availability', 'limited')).toBe('少量库存');
    expect(enumLabel('availability', 'unmapped_code')).toBe('unmapped_code');
    expect(enumLabel('availability', null)).toBe('—');
  });

  it('maps simplified/traditional Chinese to zh-CN and non-Chinese locales to en-US', () => {
    expect(normalizeBrowserLocale('zh-CN')).toBe('zh-CN');
    expect(normalizeBrowserLocale('zh-TW')).toBe('zh-CN');
    expect(normalizeBrowserLocale('zh-HK')).toBe('zh-CN');
    expect(normalizeBrowserLocale('zh-Hant')).toBe('zh-CN');
    expect(normalizeBrowserLocale('zh')).toBe('zh-CN');
    expect(normalizeBrowserLocale('en-US')).toBe('en-US');
    expect(normalizeBrowserLocale('en-GB')).toBe('en-US');
    expect(normalizeBrowserLocale('ja-JP')).toBe('en-US');
    expect(normalizeBrowserLocale('fr-FR')).toBe('en-US');
    expect(normalizeBrowserLocale('')).toBeNull();
  });

  it('prefers browser primary language over store default when empty-state storage is unset', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      location: { search: '' },
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
      },
    });

    vi.stubGlobal('navigator', {
      languages: ['zh-TW', 'en-US'],
      language: 'zh-TW',
    });
    expect(resolveEffectiveLocale('en-US')).toBe('zh-CN');

    vi.stubGlobal('navigator', {
      languages: ['ja-JP', 'zh-CN'],
      language: 'ja-JP',
    });
    expect(resolveEffectiveLocale('zh-CN')).toBe('en-US');

    store.set(roleStorageKey(LOCALE_STORAGE_NAME, 'user'), 'zh-CN');
    expect(resolveEffectiveLocale('en-US')).toBe('zh-CN');
  });

  it('applies ?lang= for the page session without persisting or leaking into the other role', () => {
    const store = new Map<string, string>();
    const stubWindow = (search: string, pathname = '/') =>
      vi.stubGlobal('window', {
        location: { search, pathname },
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => store.set(key, value),
        },
      });
    vi.stubGlobal('navigator', { languages: ['ja-JP'], language: 'ja-JP' });

    stubWindow('?lang=zh-CN');
    expect(resolveEffectiveLocale()).toBe('zh-CN');
    // 不写入任何本地存储键
    expect([...store.keys()]).toEqual([]);
    // 同一页面会话后续解析（URL 已无 lang）仍保持覆盖值
    stubWindow('');
    expect(resolveEffectiveLocale()).toBe('zh-CN');

    // 商家端已保存的语言偏好使用独立键，互不影响
    store.set(roleStorageKey(LOCALE_STORAGE_NAME, 'admin'), 'en-US');
    expect(store.get(roleStorageKey(LOCALE_STORAGE_NAME, 'user'))).toBeUndefined();
  });

  it('maintains 100% key parity across zh-CN and en-US resource bundles', () => {
    const zhKeys = Object.keys(zhCN).sort();
    const enKeys = Object.keys(en).sort();
    expect(zhKeys).toEqual(enKeys);
  });

  it('keeps placeholder parameters identical and single-braced across locales', () => {
    const extractParams = (text: string) =>
      [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of Object.keys(zhCN) as Array<keyof typeof zhCN>) {
      const zhText = String(zhCN[key]);
      const enText = String(en[key]);
      expect(zhText).not.toContain('{{');
      expect(enText).not.toContain('{{');
      expect(extractParams(zhText)).toEqual(extractParams(enText));
    }
  });

  it('resolves newly externalized platform labels and poster initial fallbacks', async () => {
    await i18n.changeLanguage('zh-CN');
    expect(i18n.t('social.platform.WeChat')).toBe('微信');
    expect(i18n.t('admin.shareDialog.posterLabel.fallbackInitial')).toBe('店');
    expect(i18n.t('admin.albumDetail.deleteConfirmBtn')).toBe('确认删除');

    await i18n.changeLanguage('en-US');
    expect(i18n.t('social.platform.WeChat')).toBe('WeChat');
    expect(i18n.t('admin.shareDialog.posterLabel.fallbackInitial')).toBe('S');
    expect(i18n.t('admin.albumDetail.deleteConfirmBtn')).toBe('Confirm delete');
  });

  it('contains zero unused orphan i18n keys outside documented dynamic prefixes', () => {
    const collectSourceFiles = (dir: string, skipSubdirs: string[] = []): string[] => {
      const files: string[] = [];
      for (const entry of readdirSync(dir)) {
        if (entry === 'node_modules' || entry === 'dist') continue;
        const full = join(dir, entry);
        if (skipSubdirs.some((skip) => full === skip)) continue;
        const st = statSync(full);
        if (st.isDirectory()) {
          files.push(...collectSourceFiles(full, skipSubdirs));
        } else if (full.endsWith('.ts') || full.endsWith('.tsx')) {
          files.push(full);
        }
      }
      return files;
    };

    const webRoot = resolve(__dirname, '../..');
    const contractsRoot = resolve(__dirname, '../../../../packages/contracts/src');
    const dictDirs = [resolve(__dirname, 'zh-CN'), resolve(__dirname, 'en')];
    const sources = [
      ...collectSourceFiles(webRoot, dictDirs),
      ...collectSourceFiles(contractsRoot),
    ]
      .filter((filePath) => !filePath.endsWith('i18n/index.test.ts'))
      .map((filePath) => readFileSync(filePath, 'utf8'))
      .join('\n');

    const dynamicPrefixes = [
      'enum.',
      'social.platform.',
      'settings.qrTemplate.',
      'settings.qrTemplateTag.',
      'settings.posterTemplate.',
      'settings.theme.',
    ];

    const quotedKeySet = new Set<string>();
    for (const match of sources.matchAll(/['"`]([a-zA-Z0-9_.-]+)['"`]/g)) {
      if (match[1]) quotedKeySet.add(match[1]);
    }

    const orphans = Object.keys(zhCN).filter(
      (key) =>
        !dynamicPrefixes.some((prefix) => key.startsWith(prefix)) &&
        !quotedKeySet.has(key),
    );
    expect(orphans).toEqual([]);

    // 反向断言：所有静态 t('...') / i18n.t('...') 引用的 Key 必须存在于词典中
    const missingRefs = new Set<string>();
    const prodSources = collectSourceFiles(webRoot, dictDirs)
      .filter((filePath) => !filePath.endsWith('.test.ts') && !filePath.endsWith('.test.tsx'))
      .map((filePath) => readFileSync(filePath, 'utf8'));
    for (const content of prodSources) {
      for (const match of content.matchAll(/\b(?:i18n\.)?t\(\s*['"]([^'"]+)['"]/g)) {
        const refKey = match[1];
        if (refKey && !(refKey in zhCN)) {
          missingRefs.add(refKey);
        }
      }
    }
    expect([...missingRefs]).toEqual([]);
  });
});
