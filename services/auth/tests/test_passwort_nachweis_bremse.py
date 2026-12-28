"""Je-Konto-Bremse vor jedem Passwort-Nachweis im angemeldeten Bereich
(Sicherheits-Scan 2026-12-28).

``/me/password``, ``/totp/verify-setup`` und ``/webauthn/register/verify``
(den E-Mail-Wechsel prüft ``test_email_change.py``) prüften das aktuelle
Passwort bisher nur hinter einer per-IP-Bremse. Ein verteilter Rater — jede
Versuchsreihe von einer frischen IP — ließ den Bucket des Kontos nie voll
werden. Jetzt zählt das Konto (``rate_limit_per_account``, 10/Minute), wie es
``totp_disable`` und ``passwort_schranke.py`` schon taten.
"""

from __future__ import annotations

import pytest

import dcc_auth.routes_account_security as ras
import dcc_auth.routes_totp as r_totp
import dcc_auth.routes_webauthn as r_webauthn

_REG = {
    "username": "bremse_user",
    "email": "bremse@dcc-test.example.com",
    "password": "correct horse battery staple",
}
_FALSCH = "geraten"
_NEU = "a totally different passphrase 99"
_KONTO_LIMIT = 10  # rate_limit_per_account: 10/Minute


async def _angemeldet(client, **over):
    r = await client.post("/register", json={**_REG, **over})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


@pytest.fixture
def nur_konto_bremse(monkeypatch, _isolate_settings):
    """Die per-IP-Regeln weit öffnen, damit nur die Konto-Bremse zuschlägt —
    und zwar in den Modulen, die sie lesen: die Routen halten ``get_settings``
    als eigenen Namen (Muster wie ``test_relay_provisioning``)."""
    _isolate_settings.rate_limit_password_reset = "1000/minute"
    _isolate_settings.rate_limit_totp_verify_setup = "1000/minute"
    _isolate_settings.rate_limit_webauthn_register = "1000/minute"
    for mod in (ras, r_totp, r_webauthn):
        monkeypatch.setattr(mod, "get_settings", lambda: _isolate_settings)


@pytest.mark.asyncio
async def test_passwortwechsel_je_konto_gebremst(client, nur_konto_bremse):
    """/me/password: nach zehn Fehlversuchen 429 — auch mit dem richtigen Passwort."""
    bearer = await _angemeldet(client)

    for _ in range(_KONTO_LIMIT):
        r = await client.post(
            "/me/password",
            json={"current_password": _FALSCH, "new_password": _NEU},
            headers=bearer,
        )
        assert r.status_code == 400, r.text

    r = await client.post(
        "/me/password",
        json={"current_password": _REG["password"], "new_password": _NEU},
        headers=bearer,
    )
    assert r.status_code == 429, r.text


@pytest.mark.asyncio
async def test_totp_einrichtung_je_konto_gebremst(client, nur_konto_bremse):
    """/totp/verify-setup: nach zehn Fehlversuchen 429 — ein untergeschobenes
    Gerät bleibt damit auch bei verteiltem Raten außen vor."""
    bearer = await _angemeldet(client)
    r = await client.post("/totp/setup", headers=bearer)
    assert r.status_code == 200, r.text
    code = "000000"  # egal — das Passwort wird vor dem Code geprüft

    for _ in range(_KONTO_LIMIT):
        r = await client.post(
            "/totp/verify-setup", json={"code": code, "password": _FALSCH}, headers=bearer
        )
        assert r.status_code == 401, r.text

    r = await client.post(
        "/totp/verify-setup", json={"code": code, "password": _REG["password"]}, headers=bearer
    )
    assert r.status_code == 429, r.text


@pytest.mark.asyncio
async def test_passkey_anmeldung_je_konto_gebremst(client, nur_konto_bremse):
    """/webauthn/register/verify: der Passwort-Nachweis ist je Konto gebremst,
    in einem eigenen Fach — der Zweitfaktor weiter unten behält sein Budget."""
    bearer = await _angemeldet(client)

    async def versuch(passwort: str) -> int:
        ticket = (await client.post("/webauthn/register/options", headers=bearer)).json()[
            "challenge_ticket"
        ]
        r = await client.post(
            "/webauthn/register/verify",
            headers=bearer,
            json={
                "challenge_ticket": ticket,
                "credential": {"id": "AA", "rawId": "AA", "response": {}},
                "name": "x",
                "password": passwort,
            },
        )
        return r.status_code

    for _ in range(_KONTO_LIMIT):
        assert await versuch(_FALSCH) == 401

    assert await versuch(_REG["password"]) == 429


@pytest.mark.asyncio
async def test_konto_bremse_trifft_nicht_das_nachbarkonto(client, nur_konto_bremse):
    """Die Bremse hängt am Konto, nicht an der IP: bob wechselt sein Passwort
    normal, während alices Bucket voll ist."""
    alice = await _angemeldet(client)
    for _ in range(_KONTO_LIMIT):
        r = await client.post(
            "/me/password",
            json={"current_password": _FALSCH, "new_password": _NEU},
            headers=alice,
        )
        assert r.status_code == 400, r.text

    bob = await _angemeldet(
        client,
        username="bob_nachbar",
        email="bob-nachbar@dcc-test.example.com",
    )
    r = await client.post(
        "/me/password",
        json={"current_password": _REG["password"], "new_password": _NEU},
        headers=bob,
    )
    assert r.status_code == 200, r.text
