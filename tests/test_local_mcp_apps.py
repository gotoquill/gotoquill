"""Local MCP Apps contracts, including both supported SDK capability shapes."""
import base64
import hashlib
import json
import time
from types import SimpleNamespace

import anyio
import pytest

from gotoquill import mcp_server
from gotoquill.mcp_metadata import merge_resource_meta
from test_flow import _mcp_call


def fake_context(caps, legacy=False):
    if legacy:
        return SimpleNamespace(session=SimpleNamespace(client_params=SimpleNamespace(capabilities=caps)))
    return SimpleNamespace(client_capabilities=caps)


@pytest.mark.parametrize('legacy', [False, True])
@pytest.mark.parametrize('container', ['extensions', 'experimental'])
def test_capabilities(legacy, container):
    assert mcp_server.client_supports_ui(fake_context({container: {mcp_server.UI_EXT: {}}}, legacy))
    assert not mcp_server.client_supports_ui(fake_context({}, legacy))


def test_stdio_metadata(monkeypatch):
    monkeypatch.setenv('GOTOQUILL_CLOUD_PUBLIC_BASE', 'https://mcp.example.invalid')
    ui = merge_resource_meta()['ui']
    assert 'domain' not in ui
    assert not ui.get('csp', {}).get('connectDomains')
    assert not ui.get('csp', {}).get('resourceDomains')


def test_http_metadata():
    url = 'https://sign.example.org/mcp/'
    meta = merge_resource_meta(connector_url=url)
    assert meta['ui']['domain'] == hashlib.sha256(url.encode()).hexdigest()[:32] + '.claudemcpcontent.com'
    assert not meta['ui'].get('csp')


def test_ui_resource_and_tools():
    async def check():
        srv = mcp_server.build_server()
        tools = {t.name: t for t in await srv.list_tools()}
        assert tools['sign_pdf'].meta['ui'] == tools['request_signature'].meta['ui']
        assert tools['ui_load_page'].meta['ui']['visibility'] == ['app']
        assert mcp_server.UI_URI == 'ui://gotoquill/sign-v2.html'
        assert list(await srv.read_resource(mcp_server.UI_URI)) == list(await srv.read_resource('ui://gotoquill/sign.html'))
    anyio.run(check)


@pytest.mark.parametrize('tool', ['request_signature', 'sign_pdf'])
@pytest.mark.parametrize('explicit', [False, True])
def test_card_returns_before_wait(env, pdf_file, monkeypatch, tool, explicit):
    context = fake_context({'extensions': {mcp_server.UI_EXT: {}}})
    original = mcp_server.client_supports_ui
    monkeypatch.setattr(mcp_server, 'client_supports_ui', lambda _: original(context))
    async def check():
        call = _mcp_call(mcp_server.build_server())
        args = {'pdf_path': str(pdf_file)}
        if explicit:
            args.update(delivery='page', wait_seconds=15)
        start = time.monotonic()
        with anyio.fail_after(2):
            result = await call(tool, args)
        assert time.monotonic() - start < 2
        assert result['shown_in_chat'] and result['sign_token']
        assert not result['browser_opened']
        assert result['next_call']['tool'] == 'wait_for_signature'
        assert 'same turn' in result['next'] and 'panel' in result['next']
        assert 'final_status' not in result
    anyio.run(check)


@pytest.mark.parametrize('ui', [False, True])
@pytest.mark.parametrize('share_setting', [False, True])
def test_link_default_and_explicit(env, pdf_file, monkeypatch, ui, share_setting):
    from gotoquill.config import get_settings
    get_settings().share_link = share_setting
    context = fake_context({'extensions': {mcp_server.UI_EXT: {}}} if ui else {})
    original = mcp_server.client_supports_ui
    monkeypatch.setattr(mcp_server, 'client_supports_ui', lambda _: original(context))
    async def check():
        args = {'pdf_path': str(pdf_file)}
        if ui:
            args.update(delivery='link', share_link=True)
        r = await _mcp_call(mcp_server.build_server())('request_signature', args)
        assert '#' in r['sign_url'] and 'sign_token' not in r
        assert not r['shown_in_chat']
    anyio.run(check)


def test_document_metadata_and_page_chunks(env, pdf_file):
    r = env.request(pdf_path=str(pdf_file), serve=False)
    token = env.sessions[r['request_id']].sign_token
    view = env.ui_view(token)
    assert 'pages' not in view and view['page_count'] > 0
    parts, offset = [], 0
    while offset is not None:
        part = env.ui_load_page(token, 1, offset, 10**8)
        raw = base64.b64decode(part['data'])
        assert len(raw) <= 48 * 1024
        assert len(json.dumps(part)) < 120_000
        parts.append(raw)
        offset = part['next_offset']
    assert b''.join(parts) == env._page_image(token, 1)
    assert part['mime_type'] in ('image/jpeg', 'image/webp')
    for args in [(0, 0, 1), (999, 0, 1), (1, -1, 1), (1, 0, 0)]:
        from gotoquill.core import SignError
        with pytest.raises(SignError):
            env.ui_load_page(token, *args)


def test_fifty_dense_pages_stay_under_wire_budget(env, tmp_path):
    from reportlab.pdfgen import canvas
    path = tmp_path / 'dana-cohen-agreement.pdf'
    document = canvas.Canvas(str(path), pagesize=(595, 842))
    for page in range(50):
        document.setFont('Helvetica', 11)
        for y in range(800, 120, -16):
            document.drawString(40, y, f'Dana Cohen and Eli Levy: sample agreement, clause {y}, page {page + 1}.')
        document.showPage()
    document.save()
    r = env.request(pdf_path=str(path), serve=False,
                    placements=[{'page': 50, 'x': 80, 'y': 730, 'width': 180, 'height': 60}])
    token = env.sessions[r['request_id']].sign_token

    async def check():
        srv = mcp_server.build_server()

        async def app_call(name, arguments):
            response = await srv.call_tool(name, arguments)
            # SDK 2.x returns CallToolResult directly; 1.x can wrap content in a tuple.
            if hasattr(response, 'model_dump_json'):
                assert len(response.model_dump_json(by_alias=True)) < 120_000
                return json.loads(response.content[0].text)
            content = response[0] if isinstance(response, tuple) else response
            assert len(json.dumps({'content': [c.model_dump(by_alias=True) for c in content]})) < 120_000
            return json.loads(content[0].text)

        view = await app_call('ui_load_document', {'sign_token': token})
        assert view['page_count'] == 50 and 'pages' not in view
        for page in range(1, 51):
            offset, data = 0, bytearray()
            while offset is not None:
                part = await app_call('ui_load_page', {'sign_token': token, 'page': page, 'offset': offset})
                raw = base64.b64decode(part['data'])
                assert len(raw) <= 48 * 1024
                data.extend(raw)
                offset = part['next_offset']
            assert data == env._page_image(token, page)
        env.cancel(r['request_id'])
        error = await app_call('ui_load_page', {'sign_token': token, 'page': 1})
        assert error['code'] == 410
        assert env.sessions[r['request_id']].page_image == b''
    anyio.run(check)


def test_app_wire_budget_accounts_for_json_escaping(env, monkeypatch):
    monkeypatch.setattr(env, 'ui_view', lambda _: {'message': '"' * 70_000})
    async def check():
        result = await _mcp_call(mcp_server.build_server())('ui_load_document', {'sign_token': 'synthetic-token'})
        assert 'too large' in result['error']
    anyio.run(check)


def test_known_http_connector_metadata(env):
    from gotoquill.mcp_http import create_http_app
    # A fixed synthetic credential is never displayed or used outside this in-process app.
    app, _, _ = create_http_app(pairing_code='synthetic-local-fixture', public_base='https://sign.example.org',
                                mcp_path='/custom/mcp')
    async def check():
        resources = await app.state.mcp_server.list_resources()
        expected = hashlib.sha256(b'https://sign.example.org/custom/mcp').hexdigest()[:32] + '.claudemcpcontent.com'
        for resource in resources:
            if str(resource.uri).startswith('ui://'):
                assert resource.meta['ui']['domain'] == expected
                assert not resource.meta['ui'].get('csp')
    anyio.run(check)
