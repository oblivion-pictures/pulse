"""Best-effort Client-IP für per-IP-Rate-Limiting hinter Reverse-Proxies.

Spiegel des auth-svc-Patterns (``dcc_auth/routes.py::_client_ip``): hinter
Caddy/nginx ist ``request.client.host`` immer die Proxy-Adresse — alle echten
Clients teilen sich dann EINEN Rate-Limit-Bucket (ein Angreifer kann alle
anderen aussperren, ist selbst aber faktisch ungedrosselt). Deshalb wird
``X-Forwarded-For`` ausgewertet, aber NUR wenn der direkte Peer in
``Settings.trusted_proxies`` (CSV aus IPs/CIDRs) steht — von beliebigen Peers
wäre der Header trivial spoofbar und der per-IP-Schutz komplett umgehbar.
"""

from __future__ import annotations

import ipaddress

from fastapi import Request, WebSocket

from dcc_chat_gateway.config import get_settings

# (raw trusted_proxies string, parsed networks) — re-parsed when the raw
# setting changes (tests swap settings; prod never does).
_trusted_networks_cache: tuple[str, list] | None = None


def _peer_is_trusted(peer: str) -> bool:
    """Whether ``peer`` matches any entry in ``Settings.trusted_proxies``."""
    global _trusted_networks_cache
    raw = get_settings().trusted_proxies or ""
    if _trusted_networks_cache is None or _trusted_networks_cache[0] != raw:
        nets: list[ipaddress._BaseNetwork] = []
        for entry in (e.strip() for e in raw.split(",") if e.strip()):
            try:
                # Accept both single IPs ("127.0.0.1") and CIDRs ("10.0.0.0/8").
                nets.append(ipaddress.ip_network(entry, strict=False))
            except ValueError:
                continue
        _trusted_networks_cache = (raw, nets)
    try:
        addr = ipaddress.ip_address(peer)
    except ValueError:
        return False
    return any(addr in n for n in _trusted_networks_cache[1])


def _resolve_client_ip(peer: str, xff: str | None) -> str:
    """Geteilte XFF-Logik für HTTP und WS — Spiegel von auth-svc
    ``routes._client_aus_hops``.

    Kommt die Anfrage nicht von einem vertrauenswürdigen Proxy, gilt die
    Socket-Adresse — ein Direkt-Caller kann seinen Bucket nicht per Header
    wählen.

    Sonst wird **von rechts** der erste Eintrag genommen, der selbst kein
    vertrauenswürdiger Proxy ist (Sicherheits-Scan 2026-12-28): Jeder Proxy
    hängt die Adresse SEINES Gegenübers rechts an, also steht rechts, was
    vertrauenswürdig bezeugt ist — links, was der Client selbst mitbringt
    (``$proxy_add_x_forwarded_for`` im nginx hängt an, überschreibt nicht).
    Der bisherige erste Eintrag war damit klientenwählbar, wo zwei Proxies
    voreinander hängen. Wo nur einer steht (Cloud-Caddy mit
    ``header_up X-Forwarded-For {remote_host}``, Self-Host-Caddy), bleibt das
    Ergebnis dasselbe. Ein Eintrag, der keine Adresse ist, beendet die Kette
    auf die sichere Seite: Socket-Adresse statt einem erfundenen Wert.
    """
    if not _peer_is_trusted(peer) or not xff:
        return peer
    hops = [h.strip() for h in xff.split(",") if h.strip()]
    if not hops:
        return peer
    for hop in reversed(hops):
        try:
            ipaddress.ip_address(hop)
        except ValueError:
            return peer
        if not _peer_is_trusted(hop):
            return hop
    return hops[0]


def _peer_host(addr: object | None) -> str:
    """Best-effort ``.host`` extraction from a Starlette client tuple."""
    return getattr(addr, "host", None) or "unknown"


def client_ip(request: Request) -> str:
    """Client-IP für HTTP-Rate-Limit-Keying (siehe Modul-Docstring)."""
    return _resolve_client_ip(
        _peer_host(request.client), request.headers.get("x-forwarded-for")
    )


def bremsen_schluessel(ip: str) -> str:
    """Zählschlüssel für anonyme IP-Bremsen: IPv6 wird auf sein /64-Netz gefaltet.

    Ein /64 ist die kleinste übliche Zuteilung an einen Anschluss. Würde je
    Adresse gezählt, bekäme jeder Anschluss Milliarden Eimer und die Bremse
    ließe sich durch Adresswechsel innerhalb des eigenen Netzes umgehen.
    IPv4 und Unparsbares bleiben unverändert.
    """
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return ip
    if addr.version == 6:
        # IPv4-mapped (::ffff:a.b.c.d) ist in Wahrheit ein IPv4-Client; im /64
        # fielen sonst alle solchen Clients in einen einzigen Eimer.
        if addr.ipv4_mapped is not None:
            return str(addr.ipv4_mapped)
        return str(ipaddress.ip_network(f"{ip}/64", strict=False))
    return ip


def ws_client_ip(websocket: WebSocket) -> str:
    """Client-IP für WebSocket per-IP-Limits.

    Selbe trusted-proxy/XFF-Logik wie :func:`client_ip`, angewandt auf die
    WS-Handshake-Header — in prod ist der direkte WS-Peer für jede Verbindung
    Caddy, weshalb ohne XFF-Auswertung alle Clients in EINEM IP-Bucket
    zusammenfielen und das per-IP-Limit wirkungslos wäre.
    """
    return _resolve_client_ip(
        _peer_host(websocket.client), websocket.headers.get("x-forwarded-for")
    )
