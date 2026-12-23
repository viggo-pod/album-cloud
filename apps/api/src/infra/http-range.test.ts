import { describe, expect, it } from 'vitest';

import { parseHttpByteRange } from './http-range.js';

describe('parseHttpByteRange', () => {
  it('handles missing, empty, non-bytes, and multi-range headers', () => {
    expect(parseHttpByteRange(undefined, 100)).toEqual({ kind: 'none' });
    expect(parseHttpByteRange('   ', 100)).toEqual({ kind: 'none' });
    expect(parseHttpByteRange('items=0-5', 100)).toEqual({ kind: 'ignore' });
    expect(parseHttpByteRange('bytes=0-1, 4-5', 100)).toEqual({
      kind: 'ignore',
    });
  });

  it('parses bounded, open-ended, suffix, and clamped ranges', () => {
    expect(parseHttpByteRange('bytes=0-1', 100)).toEqual({
      kind: 'range',
      start: 0,
      end: 1,
    });
    expect(parseHttpByteRange('bytes=95-', 100)).toEqual({
      kind: 'range',
      start: 95,
      end: 99,
    });
    expect(parseHttpByteRange('bytes=-10', 100)).toEqual({
      kind: 'range',
      start: 90,
      end: 99,
    });
    expect(parseHttpByteRange('bytes=-500', 100)).toEqual({
      kind: 'range',
      start: 0,
      end: 99,
    });
    expect(parseHttpByteRange('bytes=90-500', 100)).toEqual({
      kind: 'range',
      start: 90,
      end: 99,
    });
  });

  it('rejects unsatisfiable or malformed byte ranges', () => {
    expect(parseHttpByteRange('bytes=100-105', 100)).toEqual({
      kind: 'unsatisfiable',
    });
    expect(parseHttpByteRange('bytes=20-10', 100)).toEqual({
      kind: 'unsatisfiable',
    });
    expect(parseHttpByteRange('bytes=-0', 100)).toEqual({
      kind: 'unsatisfiable',
    });
    expect(parseHttpByteRange('bytes=-', 100)).toEqual({
      kind: 'unsatisfiable',
    });
    expect(parseHttpByteRange('bytes=abc-def', 100)).toEqual({
      kind: 'unsatisfiable',
    });
    expect(parseHttpByteRange('bytes=0-0', 0)).toEqual({
      kind: 'unsatisfiable',
    });
  });
});
