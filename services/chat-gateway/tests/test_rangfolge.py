"""Rangfolge-Vorprüfung für die Sprach-Routen (Sicherheits-Scan 2026-12-28).

Endpoint: GET /guilds/{gid}/members/{uid}/rangfolge

voice-signaling fragt sie, bevor es Zwangsstummschalten oder Rauswurf
ausführt. Erwartet wird dieselbe Rangfolge wie beim Kick: streng über dem
Ziel, der Eigentümer bleibt geschützt — und für Außenstehende gibt es keine
unterscheidbare Antwort.
"""

from __future__ import annotations

import random

import pytest

from .conftest import beitreten_per_einladung


def auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def _register_user(_auth_signer) -> tuple[str, int]:
    uid = random.randint(1, 1_000_000)
    return _auth_signer.issue_access(uid, f"user{uid}"), uid


async def _setup(client, _auth_signer) -> dict:
    """Eigentümer, zwei Mitglieder und einen Außenstehenden."""
    t_owner, uid_owner = await _register_user(_auth_signer)
    t_a, uid_a = await _register_user(_auth_signer)
    t_b, uid_b = await _register_user(_auth_signer)
    t_x, uid_x = await _register_user(_auth_signer)
    g = (
        await client.post("/guilds", json={"name": "rangstadt"}, headers=auth(t_owner))
    ).json()
    for uid in (uid_a, uid_b):
        await beitreten_per_einladung(client, g["id"], str(uid), t_owner)
    return {
        "t_owner": t_owner,
        "uid_owner": uid_owner,
        "t_a": t_a,
        "uid_a": uid_a,
        "t_b": t_b,
        "uid_b": uid_b,
        "t_x": t_x,
        "uid_x": uid_x,
        "g": g,
    }


async def _grant_role(client, s, name: str, permissions: int, *uids) -> dict:
    """Rolle anlegen (später angelegt = höher positioniert) und zuweisen."""
    role = (
        await client.post(
            f"/guilds/{s['g']['id']}/roles",
            json={"name": name, "permissions": str(permissions)},
            headers=auth(s["t_owner"]),
        )
    ).json()
    for uid in uids:
        await client.put(
            f"/guilds/{s['g']['id']}/members/{uid}/roles/{role['id']}",
            headers=auth(s["t_owner"]),
        )
    return role


async def _rangfolge(client, s, token: str, uid: int):
    return await client.get(
        f"/guilds/{s['g']['id']}/members/{uid}/rangfolge", headers=auth(token)
    )


@pytest.mark.asyncio
async def test_owner_steht_ueber_jedem(client, _auth_signer):
    s = await _setup(client, _auth_signer)
    await _grant_role(client, s, "mod", 0, s["uid_a"])
    r = await _rangfolge(client, s, s["t_owner"], s["uid_a"])
    assert r.status_code == 204


@pytest.mark.asyncio
async def test_hoeher_steht_ueber_tiefer(client, _auth_signer):
    """Ein Ziel ohne Rolle steht auf der @everyone-Basis (Position 0)."""
    s = await _setup(client, _auth_signer)
    await _grant_role(client, s, "mod", 0, s["uid_a"])
    r = await _rangfolge(client, s, s["t_a"], s["uid_b"])
    assert r.status_code == 204


@pytest.mark.asyncio
async def test_gleiche_rolle_ist_verboten(client, _auth_signer):
    s = await _setup(client, _auth_signer)
    await _grant_role(client, s, "mod", 0, s["uid_a"], s["uid_b"])
    r = await _rangfolge(client, s, s["t_a"], s["uid_b"])
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_hoeher_gestelltes_ziel_ist_verboten(client, _auth_signer):
    s = await _setup(client, _auth_signer)
    await _grant_role(client, s, "mod", 0, s["uid_a"])
    await _grant_role(client, s, "leitung", 0, s["uid_b"])
    r = await _rangfolge(client, s, s["t_a"], s["uid_b"])
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_eigentuemer_ist_geschuetzt(client, _auth_signer):
    """``assert_actor_outranks`` allein reichte nicht: Ein Eigentümer ohne
    eigene Rolle stünde auf 0, ein Mod auf 1 — der ausdrückliche Schutz
    vor der Rangfolge fängt ihn."""
    s = await _setup(client, _auth_signer)
    await _grant_role(client, s, "mod", 0, s["uid_a"])
    r = await _rangfolge(client, s, s["t_a"], s["uid_owner"])
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_aussenstehender_erkennt_den_eigentuemer_nicht(client, _auth_signer):
    s = await _setup(client, _auth_signer)
    r_owner = await _rangfolge(client, s, s["t_x"], s["uid_owner"])
    r_mitglied = await _rangfolge(client, s, s["t_x"], s["uid_a"])
    assert (r_owner.status_code, r_mitglied.status_code) == (403, 403)
    assert r_owner.json() == r_mitglied.json()


@pytest.mark.asyncio
async def test_ziel_ohne_mitgliedschaft_ist_404(client, _auth_signer):
    s = await _setup(client, _auth_signer)
    await _grant_role(client, s, "mod", 0, s["uid_a"])
    r = await _rangfolge(client, s, s["t_a"], s["uid_x"])
    assert r.status_code == 404
