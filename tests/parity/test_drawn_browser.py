"""Public PR 10 core journey: actual pointer ink, consent, receipt and PDF download."""
import hashlib
import json
import os
import shutil
from pathlib import Path

import pytest
from pdfmake import image_count, min_pixel

from tests.parity.test_core import call

pytestmark = pytest.mark.anyio


@pytest.mark.parametrize("delivery", ["file", "page"])
async def test_drawn_signature_browser_round_trip(server, contract_pdf, tmp_path, delivery):
    playwright = pytest.importorskip("playwright.async_api")
    chrome = os.environ.get("GOTOQUILL_TEST_CHROME") or shutil.which("google-chrome") or shutil.which("chromium")
    if not chrome:
        if os.environ.get("GOTOQUILL_REQUIRE_BROWSER"):
            pytest.fail("Required Chrome/Chromium executable is missing")
        pytest.skip("Chrome or Chromium is required for drawn-signature browser parity")
    placement = dict(page=1, x=115, y=140, width=200, height=40)
    result = await call(server, "request_signature", pdf_path=str(contract_pdf), delivery=delivery,
                        placements=[placement], open_browser=False)
    assert result.get("status") == "pending", result
    url = Path(result["html_path"]).as_uri() if delivery == "file" else result["sign_url"]
    async with playwright.async_playwright() as p:
        browser = await p.chromium.launch(executable_path=chrome, args=["--no-sandbox"])
        context = await browser.new_context(viewport={"width": 1100, "height": 844}, locale="en-GB")
        if delivery == "file":
            await context.set_offline(True)
        page = await context.new_page()
        page.set_default_timeout(10000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        await page.goto(url)
        await page.wait_for_selector("#pages button.box")
        await page.click("#heroOpen")
        await page.check("#consent")
        assert await page.locator("#submit").is_disabled()
        await page.keyboard.press("Escape")
        await page.click("#heroOpen")
        await page.wait_for_selector("#heroSheet #pad", state="visible")
        await page.wait_for_timeout(400)  # Allow the capture sheet's animation to finish.
        box = await page.locator("#pad").bounding_box()
        points = [(box["x"] + box["width"] * x, box["y"] + box["height"] * y)
                  for x, y in [(.15, .6), (.25, .3), (.35, .65), (.45, .35), (.6, .55), (.8, .4)]]
        await page.mouse.move(*points[0])
        await page.mouse.down()
        for point in points[1:]:
            await page.mouse.move(*point, steps=5)
        await page.mouse.up()
        await page.check("#consent")
        await page.click("#submit")
        if delivery == "file":
            await page.wait_for_selector("#done:not(.hidden)")
            async with page.expect_download() as download:
                await page.click("#download")
            response_path = tmp_path / "Dana browser receipt.gotoquill"
            await (await download.value).save_as(response_path)
            response = json.loads(response_path.read_text())
            assert response["method"] == "drawn" and response["consent"] is True
            async with page.expect_download() as download:
                await page.click("#downloadPdf")
            browser_path = tmp_path / "Dana browser signed.pdf"
            await (await download.value).save_as(browser_path)
            assert response["browser_pdf_sha256"] == hashlib.sha256(browser_path.read_bytes()).hexdigest()
            assert image_count(browser_path) == 1
            assert min_pixel(browser_path, (115, 140, 315, 178)) < 100
            out = await call(server, "apply_signature_response", request_id=result["request_id"], response_path=str(response_path))
            assert out.get("status") == "completed", out
            audit = json.loads(Path(out["audit_path"]).read_text())
            assert audit["browser_pdf_sha256"] == response["browser_pdf_sha256"]
        else:
            await page.wait_for_selector("#closed.signed")
            out = await call(server, "get_signature_status", request_id=result["request_id"])
            assert out["status"] == "completed"
        assert image_count(out["signed_pdf_path"]) == 1
        assert min_pixel(out["signed_pdf_path"], (115, 140, 315, 178)) < 100
        assert not errors
        await context.close()
        await browser.close()
