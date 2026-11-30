import { sizedTest } from '../../../scripts/test-sizes/sized-test.mjs';
const it = sizedTest(import.meta.url);
import { paritySuite } from '../../conformance/suite.mjs';
import { inspectPdf, detectPlacementsWithMeta, stampPdf } from '../src/index.js';
paritySuite(it, {inspect:inspectPdf, detect:detectPlacementsWithMeta, stamp:stampPdf});
