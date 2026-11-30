import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { sizeOf, limits } from './registry.mjs';

// File labels cover every test, including dynamically generated subtests.
// node:test catches asynchronous stalls; elapsed checks also catch blocking work.
export function sizedTest(url) {
  const size = sizeOf(url);
  if (size === 'large' && process.env.GOTOQUILL_TEST_PROFILE === 'pr') {
    throw new Error('Large tests cannot run on pull_request');
  }
  return wrap(nodeTest, size);
}

function wrap(register, size) {
  const sized = (name, options, fn) => {
    if (typeof options === 'function') { fn = options; options = {}; }
    const timeout = Math.min(options?.timeout ?? Infinity, limits[size]);
    return register(`[${size}] ${name}`, { ...options, timeout }, fn && (async t => {
      const start = performance.now();
      t.test = wrap(t.test.bind(t), size);
      try { await fn(t); }
      finally {
        assert.ok(performance.now() - start <= timeout, `${size} test exceeded ${timeout}ms: ${name}`);
      }
    }));
  };
  for (const mode of ['skip', 'todo', 'only']) {
    sized[mode] = (name, options, fn) => {
      if (typeof options === 'function') { fn = options; options = {}; }
      return sized(name, { ...options, [mode]: true }, fn);
    };
  }
  return sized;
}
