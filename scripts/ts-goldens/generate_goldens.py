#!/usr/bin/env python3
"""Regenerate synthetic PDF parity references using the unchanged Python implementation."""
from __future__ import annotations

import hashlib
import io
import json
import os
from datetime import datetime, timezone
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT), str(ROOT / 'tests')]
from PIL import Image, ImageDraw, ImageFont
from gotoquill import pdf, placement
from pdfmake import Doc, sig_png

GOLDEN = ROOT / 'packages/conformance/golden'
FIXTURES = GOLDEN / 'fixtures'
AT = datetime(2026, 11, 29, 15, 20, tzinfo=timezone.utc)
FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'


def fixtures():
    """Reuse the same builders and layouts as placement, date and RTL unit tests."""
    result = {}
    def build(name, draw):
        doc = Doc()
        draw(doc)
        result[name] = doc.tobytes()
    def contract(doc):
        p = doc.new_page()
        p.insert_text((72, 72), 'Synthetic services agreement: Dana Cohen and Maya Chen')
        p.draw_line((72, 640), (272, 640))
        p.insert_text((72, 654), 'Signature', fontsize=10)
        p.draw_line((340, 640), (470, 640))
        p.insert_text((340, 654), 'Date', fontsize=10)
    build('english-contract', contract)
    def hebrew(doc):
        p = doc.new_page(width=900, height=792)
        p.insert_text((320, 300), 'חתימה', fontfile=FONT, fontsize=12)
        p.draw_line((100, 300), (308, 300))
        p.insert_text((320, 380), 'תאריך', fontfile=FONT, fontsize=12)
        p.draw_line((100, 380), (308, 380))
    build('hebrew-rtl', hebrew)
    def columns(doc):
        p = doc.new_page()
        for x, role, name in [(60, 'Party A', 'Dana Cohen'), (330, 'Party B', 'Maya Chen')]:
            p.insert_text((x, 580), role)
            p.insert_text((x, 605), name)
            p.draw_line((x, 700), (x + 180, 700))
            p.insert_text((x, 714), 'Signature', fontsize=10)
    build('two-column', columns)
    def fields(doc):
        p = doc.new_page()
        p.text_field('ClientSignature', (72, 600, 272, 640))
        p.text_field('SignDate', (350, 610, 470, 630))
    build('form-fields', fields)
    build('scanned-like', lambda d: [d.new_page(), d.new_page()])
    for label in ['Date', 'Dated', 'Fecha', 'Datum', 'candidate update']:
        def dates(doc, label=label):
            p = doc.new_page()
            p.text_field('ClientSignature', (72, 500, 272, 540))
            p.insert_text((72, 600), label, fontsize=11)
            p.draw_line((180, 600), (320, 600))
        build('date-' + label.lower().replace(' ', '-'), dates)
        if label != 'candidate update':
            def inline_date(doc, label=label):
                p = doc.new_page()
                p.text_field('ClientSignature', (72, 500, 272, 540))
                p.insert_text((72, 600), label + ':', fontsize=11)
                p.draw_line((120, 600), (260, 600))
            build('date-inline-' + label.lower(), inline_date)
    def identity(doc):
        p = doc.new_page()
        p.insert_text((320, 300), 'ID number', fontsize=12)
        p.draw_line((100, 300), (308, 300))
        p.insert_text((320, 450), 'Signature', fontsize=12)
        p.draw_line((100, 450), (308, 450))
    build('id-protection', identity)
    build('multi-page', lambda d: [contract(d), contract(d)])
    def initials(doc):
        p = doc.new_page()
        p.insert_text((72, 600), 'Initials:', fontsize=12)
        p.draw_line((130, 600), (220, 600))
    build('initials', initials)
    return result


def normal(data, placements):
    return [{k: p[k] for k in ('page', 'x', 'y', 'width', 'height', 'kind', 'field_name') if k in p}
            for p in [dict(resolved, **({'field_name': original['field_name']} if 'field_name' in original else {}))
                      for original, resolved in zip(placements, placement.with_rects(data, placements))]]


def raster(name, data, width=700):
    pages = []
    for page in range(1, pdf.inspect_pdf(data, 100)['page_count'] + 1):
        png = pdf.render_page_png(data, page, width)
        path = f'{name}-{page}.png'
        (GOLDEN / path).write_bytes(png)
        image = Image.open(io.BytesIO(png)).convert('RGB')
        pages.append({'file': path, 'width': image.width, 'height': image.height,
                      'pixel_sha256': hashlib.sha256(image.tobytes()).hexdigest()})
    return pages


def main():
    FIXTURES.mkdir(parents=True, exist_ok=True)
    # ReportLab test builders include timestamps. Retain committed fixture bytes;
    # remove a fixture explicitly when intentionally changing its construction.
    for name, data in fixtures().items():
        path = FIXTURES / f'{name}.pdf'
        if not path.exists():
            path.write_bytes(data)
    signature = sig_png()
    (FIXTURES / 'signature.png').write_bytes(signature)
    sources = sorted(FIXTURES.glob('*.pdf')) + sorted((ROOT / 'packages/conformance/fixtures').glob('*.pdf'))
    sources += sorted((ROOT / 'tests').rglob('*.pdf'))
    for name, text in [('typed-name', 'Dana Cohen'), ('typed-hebrew', 'דנה כהן')]:
        image = Image.new('RGBA', (400, 100))
        ImageDraw.Draw(image).text((20, 20), text, font=ImageFont.truetype(FONT, 40), fill=(21, 62, 117, 255))
        image.save(FIXTURES / (name + '.png'))
    source_image = Image.open(io.BytesIO(signature)).convert('RGBA')
    source_image.quantize(colors=16).save(FIXTURES / 'png-indexed.png')
    source_image.convert('LA').save(FIXTURES / 'png-gray-alpha.png')
    white = Image.new('RGB', source_image.size, 'white')
    white.paste(source_image, mask=source_image.getchannel('A'))
    white.save(FIXTURES / 'png-rgb-white.png')
    faint = source_image.copy()
    faint.putalpha(source_image.getchannel('A').point(lambda n: 5 if n else 0))
    faint.save(FIXTURES / 'png-low-alpha.png')
    cases = []
    for source in sources:
        data = source.read_bytes()
        name = source.stem
        if any(case['name'] == name for case in cases):
            raise ValueError(f'Duplicate fixture name: {name}')
        pls, info = placement.plan(data, None, add_date=True)
        # Initials are explicitly requested in Python; detection is separately recorded.
        stamp_pls = pls
        if name == 'initials':
            stamp_pls = [{'kind': 'initials', 'page': 1, 'x': 130, 'y': 570, 'width': 90, 'height': 28}]
        signed = pdf.stamp(data, stamp_pls, signature, AT, 'Dana Cohen', 'synthetic-golden',
                           signer={'date_format': 'DD/MM/YYYY'}, initials_png=signature)
        cases.append({'name': name, 'fixture': os.path.relpath(source, ROOT / 'packages/conformance'),
                      'inspection': pdf.inspect_pdf(data, 100), 'placements': normal(data, pls), 'placement_info': info,
                      'stamp_placements': normal(data, stamp_pls),
                      'original': raster(name + '-original', data), 'stamped': raster(name + '-stamped', signed)})
    # Same box, different signing capabilities. These isolate stamping from detection.
    data = (FIXTURES / 'english-contract.pdf').read_bytes()
    variants = []
    base = {'page': 1, 'x': 72, 'y': 300, 'width': 200, 'height': 60, 'kind': 'signature'}
    for name, pls, options in [
        ('proof-line', [dict(base, add_date=True, fill_document_date=False)], {}),
        ('signed-by', [base], {'signed_by_line': True}),
        ('signed-by-proof-choice', [dict(base, add_date=True, fill_document_date=False)], {'signed_by_line': True, 'signer': {'date_format': 'MM/DD/YYYY', 'date_text': '11/27/2026'}}),
        ('auto-date', [dict(base, y=580, add_date=True, proof_line=False)], {}),
        *[(name, [base], {'signature_png': (FIXTURES / (name + '.png')).read_bytes()})
          for name in ['png-indexed', 'png-gray-alpha', 'png-rgb-white', 'png-low-alpha']],
        ('typed-name', [base], {'signature_png': (FIXTURES / 'typed-name.png').read_bytes()}),
        ('typed-hebrew', [base], {'signature_png': (FIXTURES / 'typed-hebrew.png').read_bytes()}),
        ('initials-text', [dict(base, kind='initials')], {'signature_png': b'', 'initials_png': None}),
        ('blue-initials', [dict(base, kind='initials')], {'signature_png': b'', 'initials_png': None, 'appearance': {'version': 1, 'ink_color': 'blue', 'pen_thickness': 'bold'}}),
        ('date-us', [dict(base, kind='date', date_format='MM/DD/YYYY')], {}),
        ('date-iso', [dict(base, kind='date', date_format='YYYY-MM-DD')], {}),
        ('date-zone', [dict(base, add_date=True, fill_document_date=False)], {'signer': {'timezone': 'America/New_York'}}),
    ]:
        kwargs = {'signature_png': signature, 'signed_at': AT, 'signer_name': 'Dana Cohen',
                  'request_id': 'synthetic-golden', 'initials_png': signature, **options}
        signed = pdf.stamp(data, pls, **kwargs)
        variants.append({'name': name, 'placements': pls,
                         'options': {k: v for k, v in options.items() if k not in ('signature_png', 'initials_png')},
                         'no_image': options.get('signature_png') == b'',
                         'image': name + '.png' if name.startswith(('typed-', 'png-')) else 'signature.png', 'stamped': raster(name, signed)})
    (GOLDEN / 'python.json').write_text(json.dumps({'schema': 1, 'width_px': 700, 'signed_at': AT.isoformat(),
        'signer_name': 'Dana Cohen', 'cases': cases, 'variants': variants}, indent=2, ensure_ascii=False) + '\n')
    print(f'Generated {len(cases)} detection cases and {len(variants)} stamping variants')


if __name__ == '__main__':
    main()
