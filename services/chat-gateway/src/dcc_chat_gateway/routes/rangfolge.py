"""``GET /guilds/{guild_id}/members/{user_id}/rangfolge`` — die Rangfolge-
Vorprüfung für die Sprach-Routen von voice-signaling.

Zwangsstummschalten (``MUTE_MEMBERS``) und Rauswurf aus dem Sprachkanal
(``MOVE_MEMBERS``) prüften nur das Bit: Ein Moderator kam damit an Träger
gleich- oder höher positionierter Rollen, bis hinauf zum Eigentümer. Kick,
Bann und Spitzname laufen längst über ``assert_actor_outranks``. Diese
Route zieht nach — als eigener Aufruf, weil voice-signaling die Rollen
nicht kennt und den Aufrufer nur mit dessen Durchreich-Token vertritt.

``204`` heißt: der Aufrufer steht über dem Ziel.
"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, status

from dcc_chat_gateway.db import SessionDep
from dcc_chat_gateway.models import GuildMember
from dcc_chat_gateway.role_hierarchy import assert_actor_outranks
from dcc_chat_gateway.routes._deps import guild_or_404, require_member
from dcc_chat_gateway.security import CurrentUser

router = APIRouter()


@router.get(
    "/guilds/{guild_id}/members/{user_id}/rangfolge",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def rangfolge_pruefen(
    guild_id: int,
    user_id: int,
    session: SessionDep,
    current: CurrentUser,
) -> None:
    """204, wenn ``current`` das Ziel nach Rangfolge maßregeln darf, sonst 403.

    Die Reihenfolge ist tragend, wie bei ``get_member``: Community laden,
    Mitgliedschaft des Aufrufers, erst dann das Ziel. Ein Außenstehender
    bekäme sonst eine Antwort, die Eigentümer von Mitglied unterscheidet.
    Das Bit (``MUTE_MEMBERS`` / ``MOVE_MEMBERS``) prüft der Aufrufer — die
    Route hier kennt nur die Rangfolge.
    """
    guild = await guild_or_404(session, guild_id)
    await require_member(session, guild_id, current.id)
    if guild.owner_id == user_id:
        raise HTTPException(403, detail="cannot moderate the guild owner")
    if await session.get(GuildMember, (guild_id, user_id)) is None:
        raise HTTPException(404, detail="member not found")
    await assert_actor_outranks(
        session,
        current,
        guild,
        user_id,
        detail="cannot moderate a user with an equal or higher role",
    )
