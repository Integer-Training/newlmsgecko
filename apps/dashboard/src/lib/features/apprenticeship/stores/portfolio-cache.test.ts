import { describe, expect, it, vi } from 'vitest';
import { ALL_PARTS, createInflight, createLru, planFetch, type FetchKey } from './portfolio-cache';

describe('planFetch', () => {
  it('fetches everything the first time', () => {
    expect(planFetch(new Map(), ALL_PARTS, 1000)).toEqual({ portfolio: true, parts: [...ALL_PARTS] });
  });

  it('fetches nothing that is still fresh, and only what is missing or stale', () => {
    const at = new Map<FetchKey, number>([
      ['portfolio', 1000],
      ['tasks', 1000],
      ['evidence', 1000 - 40_000]
    ]);
    expect(planFetch(at, ['tasks'], 1000 + 29_999, 30_000)).toEqual({ portfolio: false, parts: [] });
    expect(planFetch(at, ['tasks', 'evidence', 'reviews'], 1000 + 10, 30_000)).toEqual({
      portfolio: false,
      parts: ['evidence', 'reviews']
    });
    expect(planFetch(at, ['tasks'], 1000 + 30_000, 30_000)).toEqual({ portfolio: true, parts: ['tasks'] });
  });

  it('keeps the requested order and asks for no parts when a page shows none', () => {
    expect(planFetch(new Map(), [], 0)).toEqual({ portfolio: true, parts: [] });
    expect(planFetch(new Map(), ['overview', 'evidence'], 0).parts).toEqual(['overview', 'evidence']);
  });
});

describe('createLru', () => {
  it('evicts the least recently used entry past max', () => {
    const lru = createLru<number>(2);
    lru.set('a', 1);
    lru.set('b', 2);
    expect(lru.get('a')).toBe(1); // a is now the most recent
    lru.set('c', 3);
    expect(lru.get('b')).toBeUndefined();
    expect(lru.values()).toEqual([1, 3]);
    lru.clear();
    expect(lru.size).toBe(0);
  });
});

describe('createInflight', () => {
  it('shares one request between concurrent callers and forgets it once settled', async () => {
    const load = vi.fn(async (k: string) => ({ k }));
    const get = createInflight(load);
    const [a, b] = await Promise.all([get('x'), get('x')]);
    expect(a).toBe(b);
    expect(load).toHaveBeenCalledTimes(1);
    await get('x');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('does not share a request older than the window', async () => {
    let t = 0;
    let release!: () => void;
    const load = vi.fn(() => new Promise<string>((r) => (release = () => r('done'))));
    const get = createInflight(load, { windowMs: 250, now: () => t });
    const first = get('x');
    t = 100;
    expect(get('x')).toBe(first);
    t = 300;
    const second = get('x');
    expect(second).not.toBe(first);
    expect(load).toHaveBeenCalledTimes(2);
    release();
  });

  it('does not keep a failed request', async () => {
    let n = 0;
    const get = createInflight(async () => {
      n += 1;
      if (n === 1) throw new Error('boom');
      return 'ok';
    });
    await expect(get('x')).rejects.toThrow('boom');
    await expect(get('x')).resolves.toBe('ok');
  });
});
