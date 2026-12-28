"""Tests für client_ip.py — XFF nur von trusted Proxies (cert-login-Rate-Limit)."""

from __future__ import annotations

import dcc_chat_gateway.client_ip as client_ip_mod
import pytest
from dcc_chat_gateway.config import Settings
from starlette.requests import Request


def _request(peer: str, xff: str | None = None) -> Request:
    headers = []
    if xff is not None:
        headers.append((b"x-forwarded-for", xff.encode()))
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/",
        "headers": headers,
        "client": (peer, 12345),
    }
    return Request(scope)


@pytest.fixture
def _trusted(monkeypatch):
    def _set(trusted_proxies: str) -> None:
        settings = Settings(trusted_proxies=trusted_proxies)
        monkeypatch.setattr(client_ip_mod, "get_settings", lambda: settings)
        client_ip_mod._trusted_networks_cache = None

    yield _set
    client_ip_mod._trusted_networks_cache = None


def test_untrusted_peer_ignores_xff(_trusted):
    """Direkt-Caller können ihren Bucket nicht per Header wählen."""
    _trusted("127.0.0.1,::1")
    req = _request("203.0.113.7", xff="1.2.3.4")
    assert client_ip_mod.client_ip(req) == "203.0.113.7"


def test_trusted_loopback_peer_takes_rightmost_untrusted_hop(_trusted):
    """Self-Host: Caddy im selben Container verbindet via loopback. Gewertet
    wird von rechts der erste Eintrag, der kein vertrauenswürdiger Proxy ist
    (Sicherheits-Scan 2026-12-28) — hier der rechte, denn das /24 ist nicht
    vertraut."""
    _trusted("127.0.0.1,::1")
    req = _request("127.0.0.1", xff="198.51.100.9, 10.0.6.2")
    assert client_ip_mod.client_ip(req) == "10.0.6.2"


def test_client_supplied_left_hop_cannot_choose_the_bucket(_trusted):
    """Ein zweiter Proxy hängt an (nginx ``$proxy_add_x_forwarded_for``): links
    steht, was der Client mitbringt, rechts die bezeugte Adresse. Der linke
    Eintrag darf den Bucket nicht mehr wählen — vorher tat er es."""
    _trusted("127.0.0.1,::1,10.0.6.0/24")
    for spoof in ("1.2.3.4", "5.6.7.8"):
        req = _request("10.0.6.3", xff=f"{spoof}, 198.51.100.9")
        assert client_ip_mod.client_ip(req) == "198.51.100.9", spoof


def test_chain_of_trusted_proxies_walks_to_the_client(_trusted):
    """Cloud: Caddy (Bridge-IP, vertraut) → nginx → Gateway. Bezeugt ist der
    Client links vom Caddy."""
    _trusted("10.0.6.0/24,172.18.0.0/16")
    req = _request("10.0.6.3", xff="198.51.100.9, 172.18.0.5")
    assert client_ip_mod.client_ip(req) == "198.51.100.9"


def test_only_trusted_hops_take_leftmost_origin(_trusted):
    """Nur vertrauenswürdige Stationen: die linkeste ist der Ursprung, so weit
    er sich bezeugen lässt."""
    _trusted("10.0.6.0/24")
    req = _request("10.0.6.3", xff="10.0.6.9, 10.0.6.7")
    assert client_ip_mod.client_ip(req) == "10.0.6.9"


def test_hop_that_is_no_address_ends_the_chain_fail_closed(_trusted):
    """Rechts steht keine Adresse: die Kette ist zu Ende, und es gilt die
    Socket-Adresse — nicht ein Wert, den jemand erfinden konnte."""
    _trusted("127.0.0.1")
    req = _request("127.0.0.1", xff="198.51.100.9, quatsch")
    assert client_ip_mod.client_ip(req) == "127.0.0.1"


def test_trusted_cidr_matches_bridge_subnet(_trusted):
    """Cloud: pulse_web (nginx) auf dem pulse-net-Bridge-Subnetz."""
    _trusted("10.0.6.0/24")
    req = _request("10.0.6.3", xff="198.51.100.9")
    assert client_ip_mod.client_ip(req) == "198.51.100.9"


def test_trusted_peer_without_xff_falls_back_to_peer(_trusted):
    _trusted("127.0.0.1")
    req = _request("127.0.0.1")
    assert client_ip_mod.client_ip(req) == "127.0.0.1"


def test_garbage_trusted_proxies_entry_is_skipped(_trusted):
    """Ein kaputter CSV-Eintrag deaktiviert nicht die übrigen."""
    _trusted("not-an-ip, 127.0.0.1")
    req = _request("127.0.0.1", xff="198.51.100.9")
    assert client_ip_mod.client_ip(req) == "198.51.100.9"


def test_empty_xff_falls_back_to_peer(_trusted):
    _trusted("127.0.0.1")
    req = _request("127.0.0.1", xff="  ")
    assert client_ip_mod.client_ip(req) == "127.0.0.1"
