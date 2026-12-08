"""Server-Kanal-Lesestand: ``PUT /channels/{channel_id}/lesestand``.

Aus ``routes/channels.py`` ausgelagert (Größen-Policy, PLAN.md §12.1 — wie
``routes/private_gruppen_lesestand.py``). Speichert den eigenen Lesefortschritt
dauerhaft in ``chat.kanal_lesestand`` (Monotonie-Guard wie ``dm_lesestand``)
und spiegelt ihn live an alle verbundenen Geräte desselben Kontos (PC ↔ Handy).
"""

from __future__ import annotations

import logging

from dcc_shared.events import DmLesestandEvent
from fastapi import APIRouter, HTTPException, Request, status
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert

from dcc_chat_gateway.db import SessionDep
from dcc_chat_gateway.models import Channel, KanalLesestand
from dcc_chat_gateway.permissions import (
    Permissions,
    has_permission,
    resolve_permissions,
)
from dcc_chat_gateway.routes._deps import require_member
from dcc_chat_gateway.schemas import DmLesestandIn
from dcc_chat_gateway.security import CurrentUser
from dcc_chat_gateway.stand_ordnung import ist_neuer, plausibel

log = logging.getLogger(__name__)

router = APIRouter()


@router.put("/channels/{channel_id}/lesestand", status_code=status.HTTP_204_NO_CONTENT)
async def set_channel_lesestand(
    channel_id: int,
    payload: DmLesestandIn,
    session: SessionDep,
    current: CurrentUser,
    request: Request,
) -> None:
    """Serverseitiger Lesefortschritt des Aufrufers in einem Server-Kanal.

    Prüft Mitgliedschaft und ``VIEW_CHANNEL`` (404 bei fehlendem Zugriff,
    damit private Kanäle nicht über die ID erratbar sind — Muster wie
    ``get_channel``), speichert monoton in ``kanal_lesestand`` und verteilt
    das Ergebnis live an die übrigen Geräte desselben Kontos.
    """
    channel = await session.get(Channel, channel_id)
    if channel is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="channel not found")
    await require_member(session, channel.guild_id, current.id)
    perms = await resolve_permissions(
        session, current, channel.guild_id, channel_id=channel_id
    )
    if not has_permission(perms, Permissions.VIEW_CHANNEL):
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="channel not found")

    if not plausibel(payload.last_read_message_id):
        return

    stmt = (
        pg_insert(KanalLesestand)
        .values(
            channel_id=channel.id,
            user_id=current.id,
            last_read_message_id=payload.last_read_message_id,
        )
        .on_conflict_do_update(
            index_elements=[KanalLesestand.channel_id, KanalLesestand.user_id],
            set_={
                "last_read_message_id": pg_insert(KanalLesestand).excluded.last_read_message_id,
                "gelesen_am": func.now(),
            },
            where=ist_neuer(
                pg_insert(KanalLesestand).excluded.last_read_message_id,
                KanalLesestand.last_read_message_id,
            ),
        )
        .returning(KanalLesestand.last_read_message_id)
    )
    gespeichert = (await session.execute(stmt)).scalar_one_or_none()
    if gespeichert is None:
        # Guard hat einen veralteten Stand abgewiesen — geltenden höheren
        # Stand lesen und als Wahrheit an das nachhinkende Gerät zurückspiegeln.
        gespeichert = (
            await session.execute(
                select(KanalLesestand.last_read_message_id).where(
                    KanalLesestand.channel_id == channel.id,
                    KanalLesestand.user_id == current.id,
                )
            )
        ).scalar_one()
    await session.commit()

    manager = getattr(request.app.state, "connection_manager", None)
    if manager is not None:
        ereignis = DmLesestandEvent(
            channel_id=str(channel.id),
            user_id=str(current.id),
            last_read_message_id=str(gespeichert),
        )
        try:
            await manager.publish_user_event(current.id, ereignis)
        except Exception:
            log.exception("kanal_lesestand publish failed for user %s", current.id)
