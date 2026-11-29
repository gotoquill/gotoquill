"""Concurrent clients and long waits, using the same wire behavior on both servers."""
import asyncio
import json
from pathlib import Path
from urllib.parse import parse_qs

import pytest

from tests.parity.test_core import call, create_file, file_data, receipt

pytestmark = pytest.mark.anyio


async def test_wait_progress_and_request_cancel(server, contract_pdf):
    result = await create_file(server, contract_pdf)
    progress = []
    updated = asyncio.Event()

    async def on_progress(value, total, message=None):
        progress.append((value, total, message))
        updated.set()

    task = asyncio.create_task(server.call_tool("wait_for_signature", {
        "request_id": result["request_id"], "wait_seconds": 30}, progress_callback=on_progress))
    try:
        await asyncio.wait_for(updated.wait(), 15)
        assert 0 < progress[0][0] <= 30 and progress[0][1] == 30
        assert "waiting" in progress[0][2]
        await call(server, "cancel_request", request_id=result["request_id"])
        response = await asyncio.wait_for(task, 3)
        assert json.loads(response.content[0].text)["status"] == "cancelled"
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def test_mcp_wait_cancellation_keeps_request_pending(server, contract_pdf):
    result = await create_file(server, contract_pdf)
    task = asyncio.create_task(call(server, "wait_for_signature", request_id=result["request_id"], wait_seconds=600))
    await asyncio.sleep(0.2)
    task.cancel()  # SDK sends notifications/cancelled for the in-flight request.
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, 2)
    status = await asyncio.wait_for(call(server, "get_signature_status", request_id=result["request_id"]), 2)
    assert status["status"] == "pending"
    assert (await call(server, "cancel_request", request_id=result["request_id"]))["status"] == "cancelled"


async def test_response_application_is_one_time_under_concurrency(server, contract_pdf):
    result = await create_file(server, contract_pdf)
    response = contract_pdf.with_suffix(".gotoquill")
    response.write_text(json.dumps(receipt(file_data(result)[1])))
    outputs = [contract_pdf.with_name(f"Dana signed {i}.pdf") for i in range(2)]
    results = await asyncio.gather(*[
        call(server, "apply_signature_response", request_id=result["request_id"],
             response_path=str(response), output_path=str(output)) for output in outputs])
    assert sum(r.get("status") == "completed" for r in results) == 1, results
    errors = [r for r in results if "error" in r]
    assert len(errors) == 1 and errors[0]["code"] == 409
    assert "only once" in errors[0]["error"]
    assert sum(path.exists() for path in outputs) == 1
    final = await call(server, "get_signature_status", request_id=result["request_id"])
    assert Path(final["signed_pdf_path"]).exists()


async def test_unknown_id_has_recovery_guidance(server, contract_pdf):
    result = await call(server, "request_signature", pdf_path=str(contract_pdf), delivery="page", open_browser=False)
    wrong = await call(server, "wait_for_signature", request_id="req_0000000000000000", wait_seconds=0)
    assert wrong["code"] == 404
    assert result["request_id"] in wrong["recent_request_ids"]
    assert wrong["next_call"]["arguments"]["request_id"] == result["request_id"]


async def test_slow_relay_does_not_block_other_completion_notifications(server, contract_pdf, mailbox):
    slow = await call(server, "request_signature", pdf_path=str(contract_pdf), delivery="link")
    fragment = parse_qs(slow["sign_url"].split("#", 1)[1])
    boxes = mailbox[1]
    boxes.stalled.add("/v1/box/" + fragment["a"][0])
    try:
        assert await asyncio.to_thread(boxes.entered.wait, 8), "watcher never polled the slow mailbox"
        fast = await call(server, "request_signature", pdf_path=str(contract_pdf), delivery="page", open_browser=False)
        done = await call(server, "ui_submit_signature", sign_token=fast["sign_token"], decision="decline")
        assert done["status"] == "declined"
        uri = "gotoquill://requests/" + fast["request_id"]
        for _ in range(30):
            if any(e.get("method") == "notifications/resources/updated" and
                   e.get("params", {}).get("uri") == uri for e in server.parity_notifications):
                break
            await asyncio.sleep(0.1)
        else:
            pytest.fail("fast request completion was held behind an unrelated mailbox")
    finally:
        boxes.release.set()
        await call(server, "cancel_request", request_id=slow["request_id"])
