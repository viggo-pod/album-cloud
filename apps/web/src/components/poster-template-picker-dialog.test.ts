import { describe, expect, it } from 'vitest';

import {
  SHARE_POSTER_TEMPLATES,
  type SharePosterTemplateId,
} from '@/lib/styled-poster.js';

import {
  mergeTranslatedPosterCopy,
  resolvePosterCopyForApply,
  resolvePosterCopyTargetLocale,
  selectPosterTemplatesToRender,
  type RenderedPosterSignature,
} from './poster-template-picker-dialog.js';

function buildCompleteCache(baseSignature: string, fullSignature: string) {
  const previews: Partial<Record<SharePosterTemplateId, string>> = {};
  const renderedSignatures: Partial<
    Record<SharePosterTemplateId, RenderedPosterSignature>
  > = {};
  for (const tpl of SHARE_POSTER_TEMPLATES) {
    previews[tpl.id] = `data:image/png;base64,${tpl.id}`;
    renderedSignatures[tpl.id] = { baseSignature, fullSignature };
  }
  return { previews, renderedSignatures };
}

describe('poster-template-picker-dialog render queue', () => {
  it('queues all 12 templates outward from activeIndex on initial open', () => {
    const queue = selectPosterTemplatesToRender({
      templates: SHARE_POSTER_TEMPLATES,
      activeIndex: 4,
      previews: {},
      renderedSignatures: {},
      baseSignature: 'base-1',
      fullSignature: 'base-1::text-1',
    });

    expect(queue).toHaveLength(SHARE_POSTER_TEMPLATES.length);
    expect(queue[0]?.id).toBe(SHARE_POSTER_TEMPLATES[4]?.id);
    expect(queue[1]?.id).toBe(SHARE_POSTER_TEMPLATES[5]?.id);
    expect(queue[2]?.id).toBe(SHARE_POSTER_TEMPLATES[3]?.id);
  });

  it('re-renders only the active template when only subtitle/footer text changes', () => {
    const { previews, renderedSignatures } = buildCompleteCache(
      'base-1',
      'base-1::text-1',
    );

    // 仅修改副标题/底栏文案时，baseSignature 保持不变，fullSignature 更新
    const queue = selectPosterTemplatesToRender({
      templates: SHARE_POSTER_TEMPLATES,
      activeIndex: 4,
      previews,
      renderedSignatures,
      baseSignature: 'base-1',
      fullSignature: 'base-1::text-2',
    });

    expect(queue.map((tpl) => tpl.id)).toEqual([SHARE_POSTER_TEMPLATES[4]?.id]);
  });

  it('lazily refreshes another template when activeIndex moves to a stale slide', () => {
    const { previews, renderedSignatures } = buildCompleteCache(
      'base-1',
      'base-1::text-1',
    );
    // 模拟索引 4 已用新文案重绘，随后用户切换到仍保留旧文案缓存的索引 6
    const tpl4 = SHARE_POSTER_TEMPLATES[4]!;
    renderedSignatures[tpl4.id] = {
      baseSignature: 'base-1',
      fullSignature: 'base-1::text-2',
    };

    const queue = selectPosterTemplatesToRender({
      templates: SHARE_POSTER_TEMPLATES,
      activeIndex: 6,
      previews,
      renderedSignatures,
      baseSignature: 'base-1',
      fullSignature: 'base-1::text-2',
    });

    expect(queue.map((tpl) => tpl.id)).toEqual([SHARE_POSTER_TEMPLATES[6]?.id]);
  });

  it('refreshes all templates when base branding/QR parameters change', () => {
    const { previews, renderedSignatures } = buildCompleteCache(
      'base-1',
      'base-1::text-1',
    );

    const queue = selectPosterTemplatesToRender({
      templates: SHARE_POSTER_TEMPLATES,
      activeIndex: 2,
      previews,
      renderedSignatures,
      baseSignature: 'base-2',
      fullSignature: 'base-2::text-1',
    });

    expect(queue).toHaveLength(SHARE_POSTER_TEMPLATES.length);
    expect(queue[0]?.id).toBe(SHARE_POSTER_TEMPLATES[2]?.id);
  });

  it('returns empty queue when every template matches current signatures', () => {
    const { previews, renderedSignatures } = buildCompleteCache(
      'base-1',
      'base-1::text-1',
    );

    const queue = selectPosterTemplatesToRender({
      templates: SHARE_POSTER_TEMPLATES,
      activeIndex: 0,
      previews,
      renderedSignatures,
      baseSignature: 'base-1',
      fullSignature: 'base-1::text-1',
    });

    expect(queue).toEqual([]);
  });
});

describe('PosterTemplatePickerDialog locale-aware copy helpers', () => {
  it('targets sibling locale based strictly on active UI i18n locale', () => {
    expect(resolvePosterCopyTargetLocale('zh-CN')).toBe('en-US');
    expect(resolvePosterCopyTargetLocale('en-US')).toBe('zh-CN');
  });

  it('writes returned translation to target locale while preserving source locale copy', () => {
    expect(
      mergeTranslatedPosterCopy({
        draftMap: { 'zh-CN': '冬季上新', 'en-US': 'Old copy' },
        targetLocale: 'en-US',
        sourceHasText: true,
        translatedText: 'Winter arrivals',
        maxLength: 120,
      }),
    ).toEqual({
      'zh-CN': '冬季上新',
      'en-US': 'Winter arrivals',
    });

    expect(
      mergeTranslatedPosterCopy({
        draftMap: { 'en-US': 'Old copy' },
        targetLocale: 'en-US',
        sourceHasText: false,
        translatedText: null,
        maxLength: 120,
      }),
    ).toEqual({});
  });

  it('clears sibling locale copy on apply when current UI locale inputs are cleared', () => {
    expect(
      resolvePosterCopyForApply({
        editableCopy: true,
        hasSourceText: false,
        draftSubtitleMap: { 'zh-CN': '', 'en-US': 'Old EN subtitle' },
        draftFooterMap: { 'zh-CN': '', 'en-US': 'Old EN footer' },
      }),
    ).toEqual({
      subtitle: null,
      footerText: null,
    });
  });
});
