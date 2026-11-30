import { sizedTest } from '../../../scripts/test-sizes/sized-test.mjs';
const it = sizedTest(import.meta.url);
import assert from 'node:assert/strict';
import { logicalLabel, roleHint } from '../src/labels.js';
import { localSigningDate } from '../src/pdf.js';
import { detectLocalPlacementsWithMeta } from '../src/placement.js';
import { readFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { isSignatureLabel } from '../src/labels.js';

it('finds role-qualified English signature lines on every contract page', async () => {
  for (const label of ['Tenant signature:', 'Signature of tenant:', 'Landlord signature:']) {
    assert.equal(isSignatureLabel(label), true);
  }
  for (const label of ['Signal strength', 'Signatureless agreement', 'Design approval']) {
    assert.equal(isSignatureLabel(label), false);
  }
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 12; i++) {
    const page = doc.addPage([595, 842]);
    page.drawText('Dana Cohen and Eli Levy: sample rental agreement.', {x:40,y:790,size:12,font});
    page.drawText('Tenant signature:', {x:40,y:i % 2 ? 140 : 100,size:12,font});
    page.drawLine({start:{x:40,y:110},end:{x:290,y:110},thickness:1});
  }
  const result = await detectLocalPlacementsWithMeta(await doc.save());
  assert.equal(result.placements.length, 12);
  for (const [i, placement] of result.placements.entries()) {
    assert.equal(placement.page, i + 1);
    assert.equal(placement.source, 'label');
    assert.equal(placement.x, 40);
    assert.equal(placement.width, 220);
    assert.ok(Math.abs(placement.y + placement.height - 732) < 3);
  }
});

for (const inline of ['drawn', 'underscores', 'attached', 'wide_gap']) {
  for (const belowFirst of [true, false]) {
    it(`inline ${inline} prevents using a rule below the caption (below first: ${belowFirst})`, async () => {
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Courier);
      const page = doc.addPage([595, 842]);
      page.drawText('Signature:' + (inline === 'attached' ? '____________________' : ''),
        {x:40, y:142, size:12, font});
      const below = () => page.drawLine({start:{x:40,y:138},end:{x:290,y:138},thickness:1});
      if (belowFirst) below();
      if (inline === 'drawn') {
        page.drawLine({start:{x:160,y:136},end:{x:380,y:136},thickness:1});
      } else if (inline === 'underscores' || inline === 'wide_gap') {
        page.drawText('____________________', {x:inline === 'wide_gap' ? 180 : 160,y:142,size:12,font});
      }
      if (!belowFirst) below();
      const result = await detectLocalPlacementsWithMeta(await doc.save());
      assert.equal(result.placement_info?.guess, false);
      assert.equal(result.placements.length, 1);
      const spot = result.placements[0];
      assert.ok(spot.x! >= 100); // The overlapping rule starts at 40.
      if (inline === 'drawn' || inline === 'underscores') assert.equal(spot.x, 160);
    });
  }
}

it('repairs visual Hebrew labels without reversing Latin names or logical Hebrew', () => {
  for (const text of ['חתימת הנישום','םושינה תמיתח','הנישום חתימת','תמיתח םושינה']) {
    assert.equal(logicalLabel(text), 'חתימת הנישום');
    assert.equal(roleHint(text), 'signer?');
  }
  assert.equal(logicalLabel('Dana Cohen 2026 םושינה תמיתח'), 'Dana Cohen 2026 חתימת הנישום');
  assert.equal(roleHint('חתימת פקיד'), 'official?');
});

it('validates human calendar choices and preserves the signer timezone at midnight', () => {
  const when = new Date('2026-11-26T22:30:00Z');
  assert.equal(localSigningDate(when, {timezone:'Asia/Jerusalem',locale:'en-US'}), '11/27/2026');
  assert.equal(localSigningDate(when, {date_format:'DD/MM/YYYY',date_text:'27/11/2026'}), '27/11/2026');
  for (const date_text of ['31/02/2026','01/01/1800','Nov 27, 2026']) {
    assert.throws(() => localSigningDate(when, {date_format:'DD/MM/YYYY',date_text}));
  }
});

it('selected signature spots scope automatic dates and reject invalid spot numbers', async () => {
  const data=readFileSync(new URL('../../conformance/golden/fixtures/multi-page.pdf',import.meta.url));
  const all=await detectLocalPlacementsWithMeta(data,{addDate:true});
  const first=await detectLocalPlacementsWithMeta(data,{addDate:true,spots:'first'});
  assert.equal(first.placements.filter(p=>p.kind!=='date').length,1);
  assert.equal(first.placements[0].page,all.placements[0].page);
  assert.ok(first.placements.every(p=>p.page===first.placements[0].page));
  await assert.rejects(detectLocalPlacementsWithMeta(data,{spots:[99]}),/out of range/);
});
