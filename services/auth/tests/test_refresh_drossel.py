"""Drossel der Token-Erneuerung (``POST /refresh``, Sicherheits-Scan 2026-12-28).

Der Aufruf ist anonym — ohne Bremse hämmern JWT-Prüfung und, bei gültigem
Token, Lookups mit Zeilen-Sperren ungebremst auf Auth-Dienst und Datenbank.
Jetzt gilt ``rate_limit_refresh`` je IP.
"""

from __future__ import annotations

import pytest

import dcc_auth.routes as routes_mod


@pytest.mark.asyncio
async def test_refresh_je_ip_gebremst(client, monkeypatch, _isolate_settings):
    _isolate_settings.rate_limit_refresh = "5/minute"
    monkeypatch.setattr(routes_mod, "get_settings", lambda: _isolate_settings)
    body = {"refresh_token": "kein-gueltiger-token"}

    for _ in range(5):
        r = await client.post("/refresh", json=body)
        assert r.status_code == 401, r.text

    r = await client.post("/refresh", json=body)
    assert r.status_code == 429, r.text
