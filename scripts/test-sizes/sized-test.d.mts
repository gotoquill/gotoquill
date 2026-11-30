import type { test } from 'node:test';

/** Register tests and subtests using their file's size and enforced timeout. */
export function sizedTest(url: string | URL): typeof test;
