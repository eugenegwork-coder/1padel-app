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
             availableActions=["WITHDRAW", "CANCEL_PAIR", "SEARCH_REPLACEMENT", "CHANGE_CONTACT_VISIBILITY"], cancellations=[], cancellationDeadlinePassed=False)
past = dict(entry, registrationStatus="CANCELLED", mode=None, partnerName=None, participationStatus="NOT_REQUIRED",
            participation=[], replacementNeeded=False, replacementSearch=False, shareContacts=False, paymentStatus=None,
            availableActions=[], cancellations=[dict(eventId="13579aaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa", tournamentId=42,
               registrationId=175, version=1, cancelledAt="2029-12-01T12:30:00", initiator="PLAYER",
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
               "access-control-allow-methods": "GET,POST,PUT,OPTIONS"}
    if request.method == "OPTIONS":
        return route.fulfill(status=204, headers=headers)
    path = parsed.path
    if request.method not in ("GET", "HEAD"):
        writes.append(path)
    if path == "/api/auth/login":
        data = {"accessToken": "synthetic-access", "refreshToken": "synthetic-refresh", "expiresIn": 60000}
    elif path == "/api/auth/me":
        data = {"id": 9, "email": "fixture@example.test", "nombreCompleto": "Synthetic player"}
    elif path == "/api/public/player-name-policy":
        data = {"latinNamesEnabled": True}
    elif path == "/api/players/me/events":
        assert request.headers.get("authorization") == "Bearer synthetic-access"
        seen.append(path)
        data = {"upcoming": [entry], "history": [past]}
    elif path == "/players/tournaments/42/my-registration":
        data = dict(registered=True, registrationId=175, cancellationVersion=1, status="CONFIRMED",
                    partnerId=88, canReplacePartner=True, replacementNeeded=False, isDoubleRegistration=True)
    elif path == "/api/tournaments/double/42/pair-cancellation":
        data = dict(token="bbbb0000-bbbb-4bbb-bbbb-bbbbbbbbbbbb", legacy=False, late=True, canLeave=True,
                    canReplace=True, freeUntil="2030-01-20T10:00:00-03:00", currency="ARS",
                    obligation=35000, alreadyPaid=10000, remainingDue=25000, refundable=0,
                    paymentInstructions="Synthetic instructions", organizerContact=None)
    elif path == "/api/players/me/events/175/contact-visibility" and request.method == "PUT":
        assert request.post_data_json == {"version": 1, "shareContacts": False}
        entry["shareContacts"] = False
        return route.fulfill(status=204, headers=headers)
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
        expect(page.get_by_role("button", name="Управлять регистрацией")).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
        out = root / "cabinet-preview"
        out.mkdir(exist_ok=True)
        page.screenshot(path=str(out / "upcoming.png"), full_page=True)
        page.get_by_role("tab", name="История").click()
        expect(page.get_by_text("История отмен", exact=True)).to_be_visible()
        expect(page.get_by_text("Отмена участия", exact=True)).to_be_visible()
        expect(page.get_by_text("Оплачено", exact=True)).to_have_count(0)
        expect(page.get_by_role("button", name="Управлять регистрацией")).to_have_count(0)
        page.screenshot(path=str(out / "history.png"), full_page=True)
        page.get_by_role("tab", name="Предстоящие").click()
        expect(page.get_by_text("Оплачено", exact=True)).to_be_visible()
        page.get_by_role("button", name="Управлять регистрацией").click()
        expect(page.get_by_role("button", name="Заменить партнёра")).to_be_visible()
        page.get_by_role("button", name="Заменить партнёра").click()
        page.get_by_role("button", name="Новый игрок").click()
        expect(page.get_by_text("Введите имя и фамилию латиницей.", exact=False)).to_be_visible()
        page.get_by_label("Имя", exact=True).fill("Кирилл")
        page.get_by_label("Фамилия", exact=True).fill("Peña")
        page.get_by_label("WhatsApp", exact=True).fill("+5491100001234")
        expect(page.get_by_role("alert").filter(has_text="Введите имя")).to_be_visible()
        expect(page.get_by_role("button", name="Проверить и продолжить", exact=True)).to_be_disabled()
        assert writes == ["/api/auth/login"]
        page.screenshot(path=str(out / "latin-name-validation.png"))
        page.get_by_label("Имя", exact=True).fill("José")
        expect(page.get_by_label("Фамилия", exact=True)).to_have_value("Peña")
        expect(page.get_by_role("button", name="Проверить и продолжить", exact=True)).to_be_enabled()
        page.get_by_role("button", name="Закрыть", exact=True).click()
        page.get_by_role("button", name="Отменить всю пару").click()
        expect(page.get_by_text("Итоговое обязательство пары", exact=True)).to_be_visible()
        expect(page.get_by_text("Остаток к оплате", exact=True)).to_be_visible()
        assert writes == ["/api/auth/login"]
        page.get_by_text("Итоговое обязательство пары", exact=True).scroll_into_view_if_needed()
        page.screenshot(path=str(out / "pair-cancellation.png"))
        page.get_by_role("button", name="Закрыть", exact=True).click()
        page.get_by_role("button", name="Видимость контактов: ✓").click()
        expect(page.get_by_text("Скрыть мои контакты из списка поиска партнёра?", exact=True)).to_be_visible()
        page.get_by_role("button", name="Подтвердить", exact=True).click()
        expect(page.get_by_text("Сервер подтвердил действие.", exact=True)).to_be_visible()
        page.get_by_role("button", name="Обновить кабинет", exact=True).click()
        expect(page.get_by_text("Synthetic pair tournament", exact=True)).to_be_visible()
        assert writes == ["/api/auth/login", "/api/players/me/events/175/contact-visibility"]
        page.get_by_role("button", name="ES", exact=True).click()
        expect(page.get_by_role("heading", name="Mis eventos")).to_be_visible()
        assert seen and writes == ["/api/auth/login", "/api/players/me/events/175/contact-visibility"], (seen, writes)
        assert not errors, errors
        browser.close()
        print("PASS: mobile viewport, real exported interface, history/action isolation, localization, quote without mutation, explicit versioned visibility")
finally:
    server.shutdown()
