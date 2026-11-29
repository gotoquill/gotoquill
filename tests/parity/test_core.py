"""The same assertions run against Python and Node over stdio, without server imports.
Synthetic signature receipts simulate the browser for test fixtures only.
"""
import asyncio
import base64
import hashlib
import hmac
import json
import re
import zlib
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs

import httpx
import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pdfmake import image_count, sig_png, text

pytestmark = pytest.mark.anyio


async def call(server, tool_name, **args):
    result = await server.call_tool(tool_name, args)
    return result.model_dump(by_alias=True).get("structuredContent") or json.loads(result.content[0].text)


def file_data(result):
    html = Path(result["html_path"]).read_text()
    return html, json.loads(re.search(r"const D = (\{.*?\});\n", html).group(1))


def receipt(data, **extra):
    png = sig_png()
    response = dict(type="gotoquill-response", version=1, request_id=data["request_id"],
                    original_sha256=data["original_sha256"], decision="sign",
                    signature_png="data:image/png;base64," + base64.b64encode(png).decode(),
                    method="drawn", typed_name="", signer_name="Dana Cohen", consent=True,
                    consent_text=data["consent_text"], client_timestamp=datetime.now(timezone.utc).isoformat(),
                    user_agent="parity fixture אבג")
    response.update(extra)
    message = "|".join(["gotoquill/v1", data["request_id"], data["original_sha256"],
                        hashlib.sha256(png).hexdigest(), response["method"], response["typed_name"],
                        response["signer_name"], response["client_timestamp"]])
    response["proof"] = hmac.new(bytes.fromhex(data["key"]), message.encode(), hashlib.sha256).hexdigest()
    return response


async def create_file(server, contract_pdf, **args):
    result = await call(server, "request_signature", pdf_path=str(contract_pdf), delivery="file", **args)
    assert result.get("status") == "pending", result
    return result


async def test_discovery(server, python_contract):
    assert {t.name: t.model_dump(by_alias=True)["inputSchema"] for t in (await server.list_tools()).tools} == python_contract["tools"]
    assert (await server.list_prompts()).model_dump(mode="json", by_alias=True) == python_contract["prompts"]
    assert (await server.list_resources()).model_dump(mode="json", by_alias=True) == python_contract["resources"]
    assert (await server.list_resource_templates()).model_dump(mode="json", by_alias=True) == python_contract["templates"]
    prompt = await server.get_prompt("try_gotoquill")
    assert prompt.messages
    for uri in ["gotoquill://help", "ui://gotoquill/sign-v2.html"]:
        result = await server.read_resource(uri)
        assert result.contents[0].text


@pytest.mark.parametrize("wire", ["path", "compact"])
async def test_file_round_trip(server, contract_pdf, tmp_path, wire):
    result = await create_file(server, contract_pdf)
    html, data = file_data(result)
    assert base64.b64decode(data["pdf_base64"]) == contract_pdf.read_bytes()
    assert data["stamp_plan"]["operations"]
    assert "connect-src 'none'" in html
    assert "Download signature receipt" in html and "Download signed PDF" in html
    assert "signature-capture:start" in html
    response = receipt(data)
    if wire == "path":
        path = tmp_path / "Dana signature.gotoquill"
        path.write_text(json.dumps(response))
        args = {"response_path": str(path)}
    else:
        compressor = zlib.compressobj(wbits=-15)
        raw = compressor.compress(json.dumps(response).encode()) + compressor.flush()
        args = {"response_text": "GOTOQUILL1Z." + base64.urlsafe_b64encode(raw).decode().rstrip("=")}
    out = await call(server, "apply_signature_response", request_id=result["request_id"], **args)
    assert out.get("status") == "completed", out
    assert image_count(out["output_path"]) >= 1
    audit = json.loads(Path(out["audit_path"]).read_text())
    assert audit["method"] == "drawn" and audit["signer_name"] == "Dana Cohen"
    assert audit["delivery"] == "file via chat" and audit["consent_given"] is True
    assert audit["response_sha256"] == hashlib.sha256(json.dumps(response, sort_keys=True).encode()).hexdigest()
    assert audit["signed_sha256"] == hashlib.sha256(Path(out["output_path"]).read_bytes()).hexdigest()
    assert audit["initials_sha256"] is None and audit["browser_pdf_sha256"] is None
    replay = await call(server, "apply_signature_response", request_id=result["request_id"], **args)
    assert "only once" in replay["error"]
    assert (await call(server, "get_signature_status", request_id=result["request_id"]))["status"] == "completed"


@pytest.mark.parametrize("tool", ["request_signature", "sign_pdf"])
@pytest.mark.parametrize("delivery", ["link", "link-file"])
async def test_link_round_trip(server, contract_pdf, mailbox, tool, delivery):
    args = {"return_to": "whatsapp"} if tool == "request_signature" else {}
    result = await call(server, tool, pdf_path=str(contract_pdf), delivery=delivery, **args)
    assert result.get("status") == "pending", result
    if delivery == "link-file":
        html = Path(result["html_path"]).read_text()
        assert "GOTOQUILL_SEALED" in html and "crypto.subtle" in html
        assert '<script src=' not in html
    assert len(result["qr_ascii"]) < 20000
    fragment = parse_qs(result["sign_url"].split("#", 1)[1])
    key = base64.urlsafe_b64decode(fragment["k"][0] + "=")
    q, a = fragment["q"][0], fragment["a"][0]
    boxes = mailbox[1]
    blob = boxes["/v1/box/" + q]
    assert b"Dana" not in blob and b"%PDF" not in blob
    aad = lambda kind, topic: f"gotoquill/sealed/v1|{kind}|{topic}".encode()
    payload = json.loads(AESGCM(key).decrypt(blob[:12], blob[12:], aad("request", q)))
    assert base64.b64decode(payload["pdf_base64"]) == contract_pdf.read_bytes()
    if tool == "request_signature":
        assert payload["data"]["return_to"] == "https://wa.me/?text={text}"
        assert "wa.me" not in result["sign_url"]
    response = receipt(payload["data"])
    nonce = bytes(range(12))
    boxes["/v1/box/" + a] = nonce + AESGCM(key).encrypt(nonce, json.dumps(response).encode(), aad("reply", a))
    out = await call(server, "wait_for_signature", request_id=result["request_id"], wait_seconds=2)
    assert out.get("status") == "completed", out
    assert image_count(out["signed_pdf_path"]) >= 1
    assert json.loads(Path(out["audit_path"]).read_text())["proof"] == "hmac-sha256 verified"


async def test_lenient_arguments_and_cancel(server, contract_pdf):
    result = await call(server, "request_signature", pdf_path='"' + str(contract_pdf) + '"',
                        delivery="local", open_browser="false", expires_in_minutes="30",
                        add_date="true", placements=json.dumps([dict(page=1, x=115, y=140, width=200, height=40)]))
    assert result.get("status") == "pending", result
    status = await call(server, "wait_for_signature", request_id="$(result)", wait_seconds="0s")
    assert status["request_id"] == result["request_id"]
    assert result["request_id"] in status["note"]
    cancelled = await call(server, "cancel_request", request_id="request_id=" + result["request_id"])
    assert cancelled["status"] == "cancelled"


@pytest.mark.parametrize("value, expected", [("whatsapp", "https://wa.me/?text={text}"),
                                             ("sms:+15550102000", "sms:+15550102000?&body={text}"),
                                             ("javascript:alert(1)", None)])
async def test_return_to(server, contract_pdf, value, expected):
    result = await call(server, "request_signature", pdf_path=str(contract_pdf), delivery="file", return_to=value)
    if expected is None:
        assert "return_to" in result["error"]
    else:
        assert file_data(result)[1]["return_to"] == expected


@pytest.mark.parametrize("fmt, date", [("DD/MM/YYYY", "29/11/2026"), ("MM/DD/YYYY", "11/29/2026"), ("YYYY-MM-DD", "2026-11-29")])
async def test_dates_and_signed_by_line(server, contract_pdf, fmt, date):
    result = await create_file(server, contract_pdf, date_format=fmt, add_date=True)
    response = receipt(file_data(result)[1], date_format=fmt, date_text=date, signed_by_line=True)
    path = contract_pdf.with_suffix(".gotoquill")
    path.write_text(json.dumps(response))
    out = await call(server, "apply_signature_response", request_id=result["request_id"], response_path=str(path))
    assert out.get("status") == "completed", out
    signed_text = text(out["output_path"])
    assert date in signed_text and "Signed by Dana Cohen" in signed_text
    assert out["audit"]["signed_by_line"] is True
    assert out["audit"]["date_format"] == fmt


async def test_page_tools_and_vault_boundary(server, contract_pdf):
    result = await call(server, "request_signature", pdf_path=str(contract_pdf), delivery="page", open_browser=False)
    token = result["sign_token"]
    view = await call(server, "ui_load_document", sign_token=token)
    assert view["status"] == "pending" and view["page_count"] == 1
    assert "saved_signatures" not in view and "vault_nonce" not in view
    page = await call(server, "ui_load_page", sign_token=token, page=1)
    assert page.get("image_base64") or page.get("data"), page
    denied = await call(server, "ui_delete_saved_signature", sign_token=token, vault_nonce="invalid", name="signature")
    assert denied["code"] == 403
    denied = await call(server, "ui_submit_signature", sign_token=token, decision="sign", use_saved="signature", consent=True)
    assert denied["code"] == 403
    done = await call(server, "ui_submit_signature", sign_token=token, decision="decline", decline_reason="Dana declined")
    assert done["status"] == "declined"
    assert (await call(server, "get_signature_status", request_id=result["request_id"]))["status"] == "declined"


async def test_notification_status_dispatch(server):
    result = await call(server, "connect_notifications", action="status")
    assert "error" not in result, result


@pytest.mark.parametrize("wait_seconds", [0, "0", "0s"])
async def test_sign_pdf_zero_wait_returns_browser_page(server, contract_pdf, wait_seconds):
    result = await asyncio.wait_for(call(server, "sign_pdf", pdf_path=str(contract_pdf),
                                         wait_seconds=wait_seconds), timeout=5)
    assert result["status"] == "pending", result
    assert result["sign_url"].startswith("http://127.0.0.1:")
    await call(server, "cancel_request", request_id=result["request_id"])


async def test_parallel_create_wait(server, contract_pdf):
    create = asyncio.create_task(create_file(server, contract_pdf))
    wait = asyncio.create_task(call(server, "wait_for_signature", request_id="<request_id>", wait_seconds=0))
    result, status = await asyncio.gather(create, wait)
    assert status.get("request_id") == result["request_id"], status
    assert status["status"] == "pending"


@pytest.mark.parametrize("tool", ["request_signature", "sign_pdf"])
@pytest.mark.parametrize("explicit", [False, True])
async def test_card_returns_before_wait_and_submits(ui_server, contract_pdf, tool, explicit):
    args = {"delivery": "page", "wait_seconds": 15} if explicit else {}
    result = await asyncio.wait_for(call(ui_server, tool, pdf_path=str(contract_pdf), **args), 5)
    assert result["shown_in_chat"] is True and result["browser_opened"] is False
    assert "final_status" not in result
    assert result["next_call"]["arguments"]["request_id"] == result["request_id"]
    out = await call(ui_server, "ui_submit_signature", sign_token=result["sign_token"], decision="sign",
                     signature_png_base64=base64.b64encode(sig_png()).decode(), consent=True, signer_name="Dana Cohen")
    assert out["status"] == "signed"
    status = await call(ui_server, "get_signature_status", request_id=result["request_id"])
    assert status["status"] == "completed" and image_count(status["signed_pdf_path"]) == 1
