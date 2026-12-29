"""Smoke the exported React Native Web cabinet against an entirely synthetic API."""
import functools
import json
import os
import pathlib
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

root = pathlib.Path(__file__).resolve().parents[1]
assert json.loads((root / "dist/build-info.json").read_text())["apiBaseUrl"] == "https://preview.invalid"
event = dict(id=42, name="Synthetic pair tournament", type="AMERICANO", status="REGISTRO_ABIERTO",
             modality="DOBLES", gender="MIXTO", level="TODOS", startsAt="2030-01-20T13:00:00-03:00", clubName="Synthetic club")
entry = dict(event=event, registrationId=175, version=1, registrationStatus="CONFIRMED", mode="PAIR",
             partnerName="Synthetic partner", queuedAt=None, queuePosition=None, participationStatus="PENDING",
             participation=[dict(requestId="aaaa0000-aaaa-4aaa-aaaa-aaaaaaaaaaaa", playerName="Synthetic partner",
                                 status="PENDING", delegated=True, availableActions=["CONFIRM", "DECLINE"])],
             replacementNeeded=True, replacementSearch=True, shareContacts=True, paymentStatus="PAID",
             availableActions=["WITHDRAW", "CANCEL_PAIR", "SEARCH_REPLACEMENT"], cancellations=[], cancellationDeadlinePassed=False)
past = dict(entry, registrationStatus="CANCELLED", mode=None, partnerName=None, participationStatus="NOT_REQUIRED",
            participation=[], replacementNeeded=False, replacementSearch=False, shareContacts=False, paymentStatus=None,
            availableActions=[], cancellations=[dict(eventId="13579aaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", tournamentId=42,
               registrationId=175, version=0, cancelledAt="2029-12-01T12:30:00", initiator="PLAYER",
               scope="PARTICIPANT", reasonCode="PARTICIPANT_WITHDRAWAL", organizerComment=None)])
server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(SimpleHTTPRequestHandler, directory=str(root / "dist")))
threading.Thread(target=server.serve_forever, daemon=True).start()
origin = f"http://127.0.0.1:{server.server_port}"
seen = []
writes = []
errors = []

def mock(route):
    request = route.request
    parsed = urlparse(request.url)
    if request.url.startswith(origin + "/"):
        return route.continue_()
    if (parsed.scheme, parsed.netloc) != ("https", "preview.invalid"):
        return route.abort()
    headers = {"access-control-allow-origin": "*", "access-control-allow-headers": "*",
               "access-control-allow-methods": "GET,POST,OPTIONS"}
    if request.method == "OPTIONS":
        return route.fulfill(status=204, headers=headers)
    path = parsed.path
    if request.method not in ("GET", "HEAD"):
        writes.append(path)
    if path == "/api/auth/login":
        data = {"accessToken": "synthetic-access", "refreshToken": "synthetic-refresh", "expiresIn": 60000}
    elif path == "/api/auth/me":
        data = {"id": 9, "email": "fixture@example.test", "nombreCompleto": "Synthetic player"}
    elif path == "/api/players/me/events":
        assert request.headers.get("authorization") == "Bearer synthetic-access"
        seen.append(path)
        data = {"upcoming": [entry], "history": [past]}
    else:
        data = []
    route.fulfill(status=200, headers=headers, json=data)

try:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, executable_path=os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE") or None)
        context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, device_scale_factor=1, has_touch=True, timezone_id="Europe/Madrid")
        context.route("**/*", mock)
        page = context.new_page()
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.goto(origin + "/?screen=login")
        page.get_by_label("Почта", exact=True).fill("fixture@example.test")
        page.get_by_label("Пароль", exact=True).fill("synthetic-password")
        page.get_by_label("Пароль", exact=True).press("Enter")
        expect(page.get_by_role("heading", name="Мои мероприятия")).to_be_visible(timeout=20000)
        expect(page.get_by_text("Synthetic pair tournament", exact=True)).to_be_visible()
        expect(page.get_by_text("Synthetic partner", exact=True)).to_be_visible()
        expect(page.get_by_text("Оплачено", exact=True)).to_be_visible()
        expect(page.get_by_text("Нужна замена партнёра", exact=True)).to_be_visible()
        expect(page.get_by_text("Требуется ответ", exact=True)).to_be_visible()
        expect(page.get_by_text("Доступные действия на сайте", exact=True)).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
        out = root / "cabinet-preview"
        out.mkdir(exist_ok=True)
        page.screenshot(path=str(out / "upcoming.png"), full_page=True)
        page.get_by_role("tab", name="История").click()
        expect(page.get_by_text("История отмен", exact=True)).to_be_visible()
        expect(page.get_by_text("Отмена участия", exact=True)).to_be_visible()
        expect(page.get_by_text("Оплачено", exact=True)).to_have_count(0)
        expect(page.get_by_text("Доступные действия на сайте", exact=True)).to_have_count(0)
        page.screenshot(path=str(out / "history.png"), full_page=True)
        page.get_by_role("tab", name="Предстоящие").click()
        expect(page.get_by_text("Оплачено", exact=True)).to_be_visible()
        page.get_by_role("button", name="ES", exact=True).click()
        expect(page.get_by_role("heading", name="Mis eventos")).to_be_visible()
        assert seen and writes == ["/api/auth/login"], (seen, writes)
        assert not errors, errors
        browser.close()
        print("PASS: mobile viewport, real exported interface, history/action isolation, localization, no booking writes")
finally:
    server.shutdown()
