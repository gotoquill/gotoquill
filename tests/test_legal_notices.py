from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PAGES = ["web/index.html", "gotoquill/static/sign.html", "gotoquill/static/offline.html"]


LOCAL_NOTICE_EN = 'Gotoquill Local is open-source software you run yourself, provided as is under the Apache 2.0 license, with no warranty. You are responsible for how you use it and for the documents you sign. To the extent the law allows, the developer is not liable for any loss or damage. This is not legal advice.'
LOCAL_NOTICE_HE = 'Gotoquill Local היא תוכנת קוד פתוח שאתם מפעילים בעצמכם, המסופקת כפי שהיא במסגרת רישיון Apache 2.0, ללא אחריות. אתם אחראים לאופן השימוש בה ולמסמכים שאתם חותמים עליהם. ככל שהדין מאפשר זאת, המפתח אינו אחראי לכל אובדן או נזק. אין באמור ייעוץ משפטי.'


def test_signing_pages_show_local_notice_before_signing():
    from html import unescape
    import re

    for p in PAGES:
        text = (ROOT / p).read_text()
        notice = re.search(r'<p id="localSigningNotice"[^>]*>(.*?)</p>', text, re.S)
        assert notice, p
        assert LOCAL_NOTICE_EN in unescape(notice[1]), p
        assert LOCAL_NOTICE_HE in unescape(notice[1]), p
        assert 'lang="he" dir="rtl"' in notice[1], p
        assert notice.start() < text.index('<button id="submit"'), p
        assert "provided as is; it is not legal advice" not in text, p
        assert "\u2014" not in notice[1] and "\u2013" not in notice[1], p


def test_disclaimer_files_present():
    d = (ROOT / "DISCLAIMER.md").read_text().lower()
    for s in ("as is", "not legal advice", "eidas", "esign", "ueta", "ntfy.sh", "solely responsible"):
        assert s in d
    assert "## Disclaimer" in (ROOT / "README.md").read_text()
    lic = (ROOT / "LICENSE").read_text()
    assert "Disclaimer of Warranty" in lic and "Limitation of Liability" in lic


def test_default_consent_mentions_electronic_signing():
    from gotoquill.config import Settings
    assert "electronically" in Settings().consent_text


def test_signing_pages_link_privacy():
    for p in PAGES[:2]:
        assert 'href="https://gotoquill.com/privacy/#local"' in (ROOT / p).read_text(), p
    # The offline file has no network dependency, but people may deliberately open the notice.
    assert 'href="https://gotoquill.com/privacy/"' in (ROOT / PAGES[2]).read_text()


def test_local_signer_notice_precedes_signing_action_on_every_route():
    for p in PAGES:
        text = (ROOT / p).read_text()
        notice = text.index('id="signerPrivacyNotice"')
        assert notice < text.index('<button id="submit"'), p
        assert "Shay Levi, the developer, does not receive them through Local" in text, p
        assert 'lang="he" dir="rtl"' in text, p
        assert 'href="https://gotoquill.com/privacy/he/"' in text, p
        assert "cannot sign here without them" in text, p


def test_local_in_chat_privacy_clarification_is_bilingual():
    for name in ('README.md', 'docs/LOCAL-MCP-APPS.md'):
        text = (ROOT / name).read_text()
        assert "In the in-chat signing panel, page images, your name, signature and signing details pass through the MCP host. The PDF is stamped on the computer running Gotoquill Local. Choose an encrypted signing link to keep the document out of the host's signing panel." in text, name
        assert "בלוח החתימה בתוך הצ'אט, תמונות דפי המסמך, שמכם, חתימתכם ופרטי החתימה עוברים דרך מארח ה-MCP. החתימה מוטבעת בקובץ ה-PDF במחשב שמריץ את Gotoquill Local. בחרו בקישור חתימה מוצפן כדי להשאיר את המסמך מחוץ ללוח החתימה של המארח." in text, name
