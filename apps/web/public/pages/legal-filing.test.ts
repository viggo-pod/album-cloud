import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';

import { LegalFilingNumbers } from './shared.js';

describe('LegalFilingNumbers', () => {
  it('renders nothing when both filing numbers are empty or whitespace', () => {
    expect(
      renderToStaticMarkup(
        createElement(LegalFilingNumbers, {
          icpFilingNumber: null,
          policeFilingNumber: '   ',
        }),
      ),
    ).toBe('');
  });

  it('renders trimmed ICP and police filing numbers when configured', () => {
    const html = renderToStaticMarkup(
      createElement(LegalFilingNumbers, {
        icpFilingNumber: '  浙ICP备2026000001号-1 ',
        policeFilingNumber: ' 浙公网安备 33010602000001号 ',
      }),
    );
    expect(html).toContain('data-testid="legal-icp-filing"');
    expect(html).toContain('浙ICP备2026000001号-1');
    expect(html).toContain('data-testid="legal-police-filing"');
    expect(html).toContain('浙公网安备 33010602000001号');
  });

  it('renders only the populated filing number when the other is blank', () => {
    const html = renderToStaticMarkup(
      createElement(LegalFilingNumbers, {
        icpFilingNumber: '浙ICP备2026000001号-1',
        policeFilingNumber: '',
      }),
    );
    expect(html).toContain('浙ICP备2026000001号-1');
    expect(html).not.toContain('legal-police-filing');
  });
});
