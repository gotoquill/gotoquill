import { sizedTest } from '../../../scripts/test-sizes/sized-test.mjs';
const it = sizedTest(import.meta.url);
import assert from 'node:assert/strict';
import { DEFAULT_INK, INK_PALETTE, readAppearance, DEFAULT_THICKNESS, PEN_THICKNESS, penScale } from '../src/appearance.js';
import { proofMessageV3 } from '../src/crypto.js';
it('fixed palette, black default and authenticated appearance', () => {
 assert.equal(DEFAULT_INK,'black'); assert.equal(Object.keys(INK_PALETTE).length,5);
 assert.deepEqual(INK_PALETTE.blue,[21,62,117]); assert.equal(readAppearance(undefined),undefined);
 assert.throws(()=>readAppearance({version:1,ink_color:'red'}));
 const proof=(ink_color:string)=>proofMessageV3('r','d','s','i',{appearance:{version:1,ink_color}},[],'consent');
 assert.notEqual(proof('blue'),proof('black'));
});

it('thickness validates strictly and legacy color-only appearance retains Medium rendering',()=>{
 assert.equal(DEFAULT_THICKNESS,'medium');assert.deepEqual(PEN_THICKNESS,{thin:0.55,medium:1,bold:1.6});
 const legacy={version:1,ink_color:'black'};
 assert.deepEqual(readAppearance(legacy),legacy);assert.equal(penScale(readAppearance(legacy)),1);assert.equal(penScale(),1);
 for(const pen_thickness of ['thin','medium','bold'])assert.equal(readAppearance({...legacy,pen_thickness})?.pen_thickness,pen_thickness);
 for(const pen_thickness of ['wide','Medium','',null,undefined,1,[],{},'constructor','__proto__'])assert.throws(()=>readAppearance({...legacy,pen_thickness}));
 const proof=(pen_thickness:string)=>proofMessageV3('r','d','s','i',{appearance:{...legacy,pen_thickness}},[],'consent');
 assert.notEqual(proof('thin'),proof('bold'));
});
