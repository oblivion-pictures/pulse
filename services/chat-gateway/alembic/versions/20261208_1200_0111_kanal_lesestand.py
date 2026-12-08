"""kanal_lesestand — serverseitiger Lesefortschritt je Mitglied und Server-Kanal.

Spiegel zu ``dm_lesestand`` (0094) und ``gruppen_lesestand`` (0099) für
Community-Kanäle: hält je ``(channel_id, user_id)`` die höchste gelesene
Nachrichten-ID, damit PC und Handy auch über Offline-Phasen und Neustarts
hinweg denselben Lesestand haben. ``ON DELETE CASCADE`` auf ``chat.channels.id``
räumt beim Löschen eines Kanals oder einer Community automatisch auf.

Revision ID: 0111_kanal_lesestand
Revises: 0110_pulse_urheber
Create Date: 2026-12-08 12:00:00.000000+00:00
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# Siehe 0088: die Tabellen dieses Dienstes leben im Schema ``chat``.
SCHEMA = "chat"

revision: str = "0111_kanal_lesestand"
down_revision: str | Sequence[str] | None = "0110_pulse_urheber"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "kanal_lesestand",
        sa.Column("channel_id", sa.BigInteger(), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("last_read_message_id", sa.BigInteger(), nullable=False),
        sa.Column(
            "gelesen_am",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("channel_id", "user_id", name="pk_kanal_lesestand"),
        sa.ForeignKeyConstraint(
            ["channel_id"],
            ["chat.channels.id"],
            name="fk_kanal_lesestand_channel",
            ondelete="CASCADE",
        ),
        schema=SCHEMA,
    )
    op.create_index(
        "ix_kanal_lesestand_user",
        "kanal_lesestand",
        ["user_id"],
        schema=SCHEMA,
    )


def downgrade() -> None:
    op.drop_index("ix_kanal_lesestand_user", table_name="kanal_lesestand", schema=SCHEMA)
    op.drop_table("kanal_lesestand", schema=SCHEMA)
