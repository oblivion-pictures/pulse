"""Tests für den serverseitigen Kanal-Lesestand (Migration 0111):
PUT /channels/{id}/lesestand + Ready-Auslieferung (channel_read_states).

Prüft Mitglieds- und VIEW_CHANNEL-Gate, Monotonie-Guard, Zukunftsschutz,
Live-Event (DmLesestandEvent mit String-ID), Konto-Purge und Kaskade.
"""

from __future__ import annotations

import asyncio
import random

import pytest
from sqlalchemy import select
from starlette.testclient import TestClient

from dcc_chat_gateway.haekchen import konto_loeschen
from dcc_chat_gateway.models import KanalLesestand
from dcc_chat_gateway.permissions import OVERWRITE_TARGET_USER, Permissions

from .conftest import make_auth_header, receive_skipping


async def _register_user(_auth_signer) -> tuple[str, int]:
    uid = random.randint(10_000, 1_000_000)
    token = _auth_signer.issue_access(uid, f"user{uid}")
    return token, uid


async def _guild_mit_kanal(client, token: str) -> tuple[str, str]:
    heads = make_auth_header(token)
    g = await client.post("/guilds", json={"name": "Lesestand-Gilde"}, headers=heads)
    assert g.status_code == 201
    guild_id = g.json()["id"]
    ch = await client.post(
        f"/guilds/{guild_id}/channels",
        json={"name": "allgemein", "type": 0},
        headers=heads,
    )
    assert ch.status_code == 201
    return guild_id, ch.json()["id"]


async def _holen(session_factory, channel_id: int, user_id: int) -> int | None:
    async with session_factory() as s:
        row = (
            await s.execute(
                select(KanalLesestand.last_read_message_id).where(
                    KanalLesestand.channel_id == channel_id,
                    KanalLesestand.user_id == user_id,
                )
            )
        ).scalar_one_or_none()
        return row


@pytest.mark.asyncio
async def test_kanal_lesestand_speichert_und_sendet_string_event(
    client, _auth_signer, app, session_factory, monkeypatch
):
    tok, uid = await _register_user(_auth_signer)
    _, cid = await _guild_mit_kanal(client, tok)

    gesehen: list[tuple[int, dict]] = []

    async def _cap(target_user_id, envelope):
        gesehen.append((target_user_id, envelope.model_dump()))

    monkeypatch.setattr(app.state.connection_manager, "publish_user_event", _cap)

    r = await client.put(
        f"/channels/{cid}/lesestand",
        json={"last_read_message_id": "1790000000000000001"},
        headers=make_auth_header(tok),
    )
    assert r.status_code == 204
    assert await _holen(session_factory, int(cid), uid) == 1790000000000000001

    assert len(gesehen) == 1
    target_uid, ev = gesehen[0]
    assert target_uid == uid
    assert ev["op"] == "dm_lesestand"
    assert ev["channel_id"] == cid
    assert ev["user_id"] == str(uid)
    assert ev["last_read_message_id"] == "1790000000000000001"


@pytest.mark.asyncio
async def test_kanal_lesestand_monotonie_guard(
    client, _auth_signer, app, session_factory, monkeypatch
):
    tok, uid = await _register_user(_auth_signer)
    _, cid = await _guild_mit_kanal(client, tok)
    heads = make_auth_header(tok)

    events: list[dict] = []

    async def _cap(_target_user_id, envelope):
        events.append(envelope.model_dump())

    monkeypatch.setattr(app.state.connection_manager, "publish_user_event", _cap)

    r1 = await client.put(
        f"/channels/{cid}/lesestand",
        json={"last_read_message_id": "1790000000000000005"},
        headers=heads,
    )
    assert r1.status_code == 204
    r2 = await client.put(
        f"/channels/{cid}/lesestand",
        json={"last_read_message_id": "1790000000000000002"},
        headers=heads,
    )
    assert r2.status_code == 204

    assert await _holen(session_factory, int(cid), uid) == 1790000000000000005
    assert [e["last_read_message_id"] for e in events] == [
        "1790000000000000005",
        "1790000000000000005",
    ]


@pytest.mark.asyncio
async def test_kanal_lesestand_zukunft_wird_uebergangen(
    client, _auth_signer, session_factory
):
    tok, uid = await _register_user(_auth_signer)
    _, cid = await _guild_mit_kanal(client, tok)
    heads = make_auth_header(tok)

    for stand in ("9223372036854775807", "1790000000000000003"):
        r = await client.put(
            f"/channels/{cid}/lesestand",
            json={"last_read_message_id": stand},
            headers=heads,
        )
        assert r.status_code == 204

    assert await _holen(session_factory, int(cid), uid) == 1790000000000000003


@pytest.mark.asyncio
async def test_kanal_lesestand_rechte_und_privater_kanal(client, _auth_signer):
    t_owner, _ = await _register_user(_auth_signer)
    t_fremd, _ = await _register_user(_auth_signer)
    t_member, uid_member = await _register_user(_auth_signer)

    guild_id, cid = await _guild_mit_kanal(client, t_owner)

    # Unbekannter Kanal → 404
    r = await client.put(
        "/channels/999999999/lesestand",
        json={"last_read_message_id": "1790000000000000001"},
        headers=make_auth_header(t_owner),
    )
    assert r.status_code == 404

    # Nicht-Mitglied → 403
    r = await client.put(
        f"/channels/{cid}/lesestand",
        json={"last_read_message_id": "1790000000000000001"},
        headers=make_auth_header(t_fremd),
    )
    assert r.status_code == 403

    # Mitglied beitreten lassen, dann VIEW_CHANNEL am Kanal sperren → 404
    inv = await client.post(
        f"/guilds/{guild_id}/invites", json={}, headers=make_auth_header(t_owner)
    )
    assert inv.status_code == 201
    join = await client.post(
        f"/invites/{inv.json()['code']}/accept", headers=make_auth_header(t_member)
    )
    assert join.status_code in (200, 201)

    ow = await client.put(
        f"/channels/{cid}/permissions/{OVERWRITE_TARGET_USER}/{uid_member}",
        json={"allow": "0", "deny": str(int(Permissions.VIEW_CHANNEL))},
        headers=make_auth_header(t_owner),
    )
    assert ow.status_code == 200

    r = await client.put(
        f"/channels/{cid}/lesestand",
        json={"last_read_message_id": "1790000000000000001"},
        headers=make_auth_header(t_member),
    )
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_kanal_lesestand_im_ready_frame(ws_app, _auth_signer):
    tok, _ = await _register_user(_auth_signer)

    def _run():
        with TestClient(ws_app) as tc:
            heads = make_auth_header(tok)
            g = tc.post("/guilds", json={"name": "Ready-Gilde"}, headers=heads)
            assert g.status_code == 201
            gid = g.json()["id"]
            ch = tc.post(
                f"/guilds/{gid}/channels",
                json={"name": "chat", "type": 0},
                headers=heads,
            )
            assert ch.status_code == 201
            cid = ch.json()["id"]

            r = tc.put(
                f"/channels/{cid}/lesestand",
                json={"last_read_message_id": "1790000000000000009"},
                headers=heads,
            )
            assert r.status_code == 204

            with tc.websocket_connect(f"/ws?token={tok}") as ws:
                ready = receive_skipping(ws)
                assert ready["op"] == "ready"
                assert ready["channel_read_states"].get(cid) == "1790000000000000009"

    await asyncio.to_thread(_run)


@pytest.mark.asyncio
async def test_kanal_lesestand_konto_purge_und_kanal_kaskade(
    client, _auth_signer, session_factory
):
    tok, uid = await _register_user(_auth_signer)
    gid, cid1 = await _guild_mit_kanal(client, tok)
    heads = make_auth_header(tok)

    ch2 = await client.post(
        f"/guilds/{gid}/channels",
        json={"name": "zweiter", "type": 0},
        headers=heads,
    )
    assert ch2.status_code == 201
    cid2 = ch2.json()["id"]

    for cid in (cid1, cid2):
        r = await client.put(
            f"/channels/{cid}/lesestand",
            json={"last_read_message_id": "1790000000000000009"},
            headers=heads,
        )
        assert r.status_code == 204

    # Kanal löschen räumt kanal_lesestand per ON DELETE CASCADE.
    d = await client.delete(f"/channels/{cid1}", headers=heads)
    assert d.status_code == 204
    assert await _holen(session_factory, int(cid1), uid) is None
    assert await _holen(session_factory, int(cid2), uid) == 1790000000000000009

    # Konto-Purge räumt verbleibende kanal_lesestand-Zeilen auf.
    async with session_factory() as s:
        await konto_loeschen(s, uid)
        await s.commit()
    assert await _holen(session_factory, int(cid2), uid) is None
