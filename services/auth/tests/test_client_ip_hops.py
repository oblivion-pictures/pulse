"""Client-IP aus der Hop-Kette — von rechts der erste nicht vertrauenswürdige
Eintrag (Sicherheits-Scan 2026-12-28).

Bisher galt der ERSTE ``X-Forwarded-For``-Eintrag. Wo zwei Proxies
voreinander hängen (ein nginx mit ``$proxy_add_x_forwarded_for`` vor Caddy,
ein CDN davor), steht dort aber, was der Client selbst mitbringt — er wählte
seinen Rate-Limit-Bucket selbst. Jeder Proxy hängt die Adresse seines
Gegenübers RECHTS an; rechts steht also, was bezeugt ist.

Die HTTP-Stufe zeigt die Folge am ``/login``: 20 Fehlversuche mit wechselndem
linken Eintrag füllten vorher nie einen Bucket.
"""

from __future__ import annotations

import pytest
from starlette.websockets import WebSocketDisconnect

import dcc_auth.routes as routes_mod
import dcc_auth.routes_selfhost_signal as rss

_PEER = "10.0.6.3"  # pulse_web (nginx) auf dem Bridge-Subnetz


@pytest.fixture
def _trusted(monkeypatch, _isolate_settings):
    def _set(trusted_proxies: str) -> None:
        _isolate_settings.trusted_proxies = trusted_proxies
        monkeypatch.setattr(routes_mod, "get_settings", lambda: _isolate_settings)
        routes_mod._trusted_networks_cache = None

    yield _set
    routes_mod._trusted_networks_cache = None


def test_untrusted_peer_ignores_xff(_trusted):
    _trusted("127.0.0.1,::1")
    assert routes_mod._client_aus_hops("203.0.113.7", "1.2.3.4") == "203.0.113.7"


def test_trusted_peer_takes_rightmost_untrusted_hop(_trusted):
    _trusted("127.0.0.1,::1")
    assert (
        routes_mod._client_aus_hops("127.0.0.1", "198.51.100.9, 10.0.6.2") == "10.0.6.2"
    )


def test_client_supplied_left_hop_cannot_choose_the_bucket(_trusted):
    _trusted("127.0.0.1,::1,10.0.6.0/24")
    for spoof in ("1.2.3.4", "5.6.7.8"):
        assert (
            routes_mod._client_aus_hops(_PEER, f"{spoof}, 198.51.100.9") == "198.51.100.9"
        ), spoof


def test_chain_of_trusted_proxies_walks_to_the_client(_trusted):
    """Cloud: Caddy (Bridge-IP, vertraut) → nginx → Auth."""
    _trusted("10.0.6.0/24,172.18.0.0/16")
    assert (
        routes_mod._client_aus_hops(_PEER, "198.51.100.9, 172.18.0.5") == "198.51.100.9"
    )


def test_only_trusted_hops_take_leftmost_origin(_trusted):
    _trusted("10.0.6.0/24")
    assert routes_mod._client_aus_hops(_PEER, "10.0.6.9, 10.0.6.7") == "10.0.6.9"


def test_hop_that_is_no_address_ends_the_chain_fail_closed(_trusted):
    _trusted("127.0.0.1")
    assert routes_mod._client_aus_hops("127.0.0.1", "198.51.100.9, quatsch") == "127.0.0.1"


def test_trusted_peer_without_xff_is_the_peer(_trusted):
    _trusted("127.0.0.1")
    assert routes_mod._client_aus_hops("127.0.0.1", None) == "127.0.0.1"
    assert routes_mod._client_aus_hops("127.0.0.1", " , ") == "127.0.0.1"


@pytest.mark.asyncio
async def test_login_bremse_haelt_trotz_wechselndem_linken_hop(client, _trusted):
    """Der Testklient kommt von 127.0.0.1 (vertraut) und darf damit XFF setzen.
    20 Fehlversuche mit je anderem linken Eintrag, aber derselben bezeugten
    Adresse rechts: der 21. ist 429 — vorher lief jeder in einen frischen
    Bucket. Verschiedene Nutzernamen, damit nur der IP-Bucket zählt."""
    _trusted("127.0.0.1,::1")
    for i in range(20):
        r = await client.post(
            "/login",
            json={"email_or_username": f"niemand_{i}", "password": "falsch"},
            headers={"X-Forwarded-For": f"spoof-{i}, 203.0.113.7"},
        )
        assert r.status_code == 401, r.text

    r = await client.post(
        "/login",
        json={"email_or_username": "niemand_letzer", "password": "falsch"},
        headers={"X-Forwarded-For": "spoof-letzer, 203.0.113.7"},
    )
    assert r.status_code == 429, r.text
