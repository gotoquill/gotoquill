import { paritySuite } from '../../conformance/suite.mjs';
import { inspectPdf, detectPlacementsWithMeta, stampPdf } from '../src/index.js';
paritySuite({inspect:inspectPdf, detect:detectPlacementsWithMeta, stamp:stampPdf});
