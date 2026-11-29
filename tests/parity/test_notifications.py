"""User-configured loopback notifications, validation and exact wire HMAC."""
import hashlib
import hmac
import json
from pathlib import Path

import pytest
from tests.parity.test_core import call

pytestmark = pytest.mark.anyio


async def test_status_is_read_only(server):
    status = await call(server, 'connect_notifications', action='status')
    assert status['exists'] is False and status['targets'] == []
    assert not Path(status['path']).exists()
    again = await call(server, 'connect_notifications', action='status')
    assert again == status


@pytest.mark.parametrize('bad', [
    {'headers': {'Host': 'example.invalid'}},
    {'headers': {'Authorization': 'env:NOT VALID'}},
    {'headers': {'X-Dana': 'value\r\ninjection'}},
    {'body_template': '"plain string"'},
    {'body_template': '42'},
    {'body_template': '{broken'},
])
async def test_notification_validation(server, mailbox, bad):
    result = await server.call_tool('connect_notifications', dict(webhook_url=mailbox[0] + '/notify',
                        openclaw=False, test=False, **bad))
    assert result.model_dump(by_alias=True).get('isError') or json.loads(result.content[0].text).get('error')
    status = await call(server, 'connect_notifications', action='status')
    assert status['targets'] == []


async def test_webhook_hmac_and_masking(server, mailbox):
    result = await call(server, 'connect_notifications', webhook_url=mailbox[0] + '/notify',
                        openclaw=False, test=False, headers={'X-Dana': 'synthetic-header'},
                        body_template={'event': '{{status}}', 'request': '{{request_id}}'})
    assert result['ok'], result
    assert 'synthetic-header' not in json.dumps(result)
    status = await call(server, 'connect_notifications', action='status')
    assert status['hmac_secret'] == 'set'
    store = json.loads(Path(status['path']).read_text())['store']
    result = await call(server, 'connect_notifications', action='test')
    assert result['ok'], result
    headers, body = mailbox[1].notifications[-1]
    assert json.loads(body) == {'event': 'test', 'request': 'req_testping'}
    assert headers['X-Dana'] == 'synthetic-header'
    timestamp = headers['X-Gotoquill-Timestamp']
    expected = hmac.new(store['secret'].encode(), timestamp.encode() + b'.' + body, hashlib.sha256).hexdigest()
    assert hmac.compare_digest(headers['X-Gotoquill-Signature'], 'sha256=' + expected)
