import io
from datetime import datetime, timezone

import pytest
from PIL import Image
from pypdf import PdfReader
from reportlab.pdfgen.canvas import Canvas

from gotoquill.appearance import DEFAULT_INK, INK_PALETTE, read_appearance, proof_message_v3
from gotoquill.pdf import stamp


def test_palette_and_proof():
    assert DEFAULT_INK == 'black'
    assert INK_PALETTE == {'black': (17,17,17), 'blue': (21,62,117), 'navy': (11,26,74),
                           'green': (20,83,45), 'burgundy': (122,31,43)}
    assert read_appearance(None) is None
    for value in [{'version': 1, 'ink_color': 'red'}, {'version': 2, 'ink_color': 'black'}]:
        with pytest.raises(ValueError):
            read_appearance(value)
    obj = {'appearance': {'version': 1, 'ink_color': 'black'}}
    black = proof_message_v3('rid', 'doc', 'sig', 'init', obj, [], 'Consent')
    obj['appearance']['ink_color'] = 'blue'
    assert black != proof_message_v3('rid', 'doc', 'sig', 'init', obj, [], 'Consent')


@pytest.mark.parametrize('color', INK_PALETTE)
def test_png_pixels_and_independent_initials(color):
    buf = io.BytesIO()
    c = Canvas(buf); c.showPage(); c.save()
    def png(size):
        image = Image.new('RGBA', size, (*INK_PALETTE[color], 255))
        image.putpixel((0,0), (*INK_PALETTE[color], 0))
        image.putpixel((1,0), (*INK_PALETTE[color], 128))
        data = io.BytesIO(); image.save(data, format='PNG'); return data.getvalue()
    result = stamp(buf.getvalue(), [dict(kind=kind, page=1, x=50, y=50+i*100, width=100, height=40)
                                   for i,kind in enumerate(['signature', 'initials'])],
                   png((30,10)), datetime(2026,11,26,tzinfo=timezone.utc), 'Dana Cohen', 'color-preview',
                   initials_png=png((10,20)), appearance={'version':1, 'ink_color':color, 'pen_thickness':'bold'})
    images = [im.image.convert('RGBA') for im in PdfReader(io.BytesIO(result)).pages[0].images]
    assert {im.size for im in images} == {(30,10),(10,20)}
    assert all(im.getpixel((2,0))[:3] == INK_PALETTE[color] for im in images)

    assert all(im.getpixel((0,0))[3] == 0 and im.getpixel((1,0))[3] == 128 for im in images)


def test_core_submission_keeps_independent_initials_and_audit(env, sample_pdf):
    import base64
    from gotoquill.core import get_service
    service = get_service()
    request = service.request_signature(pdf_base64=base64.b64encode(sample_pdf).decode(), signer_name='Dana Cohen',
        placements=[dict(kind='signature',page=1,x=72,y=500,width=180,height=50),
                    dict(kind='initials',page=1,x=72,y=700,width=60,height=30)])
    def png(size):
        stream=io.BytesIO();Image.new('RGBA',size,(*INK_PALETTE['blue'],255)).save(stream,'PNG');return stream.getvalue()
    signature, initials = png((30,10)), png((10,20))
    service.submit(request['sign_token'],decision='sign',consent=True,signer_name='Dana Cohen',
        signature_png_base64=base64.b64encode(signature).decode(),initials_png_base64=base64.b64encode(initials).decode(),
        appearance={'version':1,'ink_color':'blue'})
    result=service.apply(request['request_id'],request['agent_token'])
    doc=PdfReader(io.BytesIO(base64.b64decode(result['signed_pdf_base64'])))
    assert {im.image.size for im in doc.pages[0].images} >= {(30,10),(10,20)}
    assert result['audit']['appearance']['ink_color']=='blue'


def test_saved_legacy_png_is_not_recolored(env):
    from gotoquill import vault
    stream=io.BytesIO();Image.new('RGBA',(30,10),(10,26,74,255)).save(stream,'PNG')
    legacy=stream.getvalue()
    vault.save('signature',legacy,'drawn','Dana Cohen')
    assert vault.get_png('signature')==legacy
    # Choosing a palette entry does not mutate saved appearance bytes.
    read_appearance({'version':1,'ink_color':'blue'})
    assert vault.get_png('signature')==legacy


def test_pen_thickness_validation_and_legacy_default():
    from gotoquill.appearance import DEFAULT_THICKNESS, PEN_THICKNESS, pen_scale
    assert DEFAULT_THICKNESS == 'medium'
    assert PEN_THICKNESS == {'thin': 0.55, 'medium': 1, 'bold': 1.6}
    legacy = {'version': 1, 'ink_color': 'black'}
    assert read_appearance(legacy) == legacy
    assert pen_scale(read_appearance(legacy)) == pen_scale() == 1
    for thickness, scale in PEN_THICKNESS.items():
        assert pen_scale(read_appearance(dict(legacy, pen_thickness=thickness))) == scale
    for invalid in ['wide', 'Medium', '', None, 1, [], {}, '__proto__']:
        with pytest.raises(ValueError):
            read_appearance(dict(legacy, pen_thickness=invalid))
