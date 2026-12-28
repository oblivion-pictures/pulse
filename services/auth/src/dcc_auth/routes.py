"""HTTP routes for the auth service."""

from __future__ import annotations

import asyncio
import collections
import hashlib
import ipaddress
import uuid
from datetime import UTC, datetime
from time import monotonic, time

import jwt
import structlog
from fastapi import (
    APIRouter,
    Depends,
    Header,
    HTTPException,
    Request,
    Response,
    WebSocket,
    status,
)
from slowapi import Limiter
from slowapi.util import get_remote_address
from sqlalchemy import func, or_, select, text, update
from sqlalchemy.exc import IntegrityError

from dcc_shared.anmeldeketten import CLAIM as ANMELDEKETTE_CLAIM
from dcc_shared.snowflake import INT64_MAX, INT64_MIN

from dcc_auth import ketten_ende
from dcc_auth.agb import AGB_FASSUNG, agb_pflicht, zustimmung_noetig
from dcc_auth.browser_sessions import (
    COOKIE_NAME,
    REFRESH_COOKIE_NAME,
    clear_refresh_cookie,
    clear_session_cookie,
    create_session,
    set_refresh_cookie,
    set_session_cookie,
    user_and_session_from_cookie,
)
from dcc_auth.config import get_settings
from dcc_auth.db import SessionDep
from dcc_auth.email import issue_verification_email, resolve_smtp_config
from dcc_auth.models import (
    AuthSettings,
    RefreshToken,
    RegistrationInvite,
    User,
    UserSession,
    UsernameReservation,
    WebAuthnCredential,
)
from dcc_auth.refresh_kette import (
    protokolliere_abweisung,
    protokolliere_nachgereicht,
    pruefe_wiedervorlage,
    widerrufe_kette,
)
from dcc_auth.schemas import (
    LoginIn,
    LoginMfaPending,
    LogoutIn,
    MessageOut,
    RefreshIn,
    RegisterIn,
    TokensOut,
    UserPublic,
    UserSummary,
)
from dcc_auth.security import (
    JwtSigner,
    get_signer,
    hash_password,
    needs_rehash,
    verify_dummy_password,
    verify_password,
)
from dcc_auth.session_link import (
    as_sid,
    revoke_sessions_of_tokens,
)
from dcc_auth.session_renew import KOPF as RENEW_KOPF
from dcc_auth.session_renew import erneuere_cookie
from dcc_auth.snowflake import next_id
from dcc_auth.username_suggestions import suggest_usernames as _suggest_usernames
from dcc_auth.widerruf import bearer_kette, kette_lebt, konto_sperren, merke_bearer_kette

router = APIRouter()
log = structlog.get_logger(__name__)

limiter = Limiter(key_func=get_remote_address, default_limits=[])

# Hard cap on distinct IP entries tracked per rate-limit bucket. Bounds the
# in-process limiter's memory under unique-IP churn against long-window
# endpoints (see _check_rate). Eviction is least-recently-seen, so legitimate
# active IPs are never dropped under realistic traffic.
_RATE_BUCKET_MAX_IPS = 10_000


def _signer_dep() -> JwtSigner:
    """Re-exported FastAPI dependency for the JWT signer. Several sibling
    route modules (routes_webauthn*, routes_totp, routes_profile,
    routes_account_security) import this symbol, so it stays as a thin
    ``get_signer`` alias rather than calling ``get_signer`` everywhere."""
    return get_signer()


# ---------------------------------------------------------------------------
# SmtpConfig cache — avoids a DB round-trip on every login/me/register call.
# SmtpSettings changes only when an admin explicitly updates them (rare).
# A 60-second TTL means at most 60 s of stale reads after a config change,
# which is acceptable.  Call ``_invalidate_smtp_cache()`` from the admin
# SMTP update route to flush immediately on write.
# ---------------------------------------------------------------------------

_smtp_cache: tuple[float, object | None] | None = None  # (monotonic_ts, SmtpConfig|None)
_SMTP_CACHE_TTL = 60.0  # seconds


def _invalidate_smtp_cache() -> None:
    """Flush the SMTP config cache (call from the admin SMTP-update route)."""
    global _smtp_cache
    _smtp_cache = None


async def _get_smtp_config_cached(session) -> object | None:
    """Return the effective SmtpConfig, cached for up to _SMTP_CACHE_TTL seconds."""
    global _smtp_cache
    now = monotonic()
    if _smtp_cache is not None and now - _smtp_cache[0] < _SMTP_CACHE_TTL:
        return _smtp_cache[1]
    cfg = await resolve_smtp_config(session)
    _smtp_cache = (now, cfg)
    return cfg


async def _email_gate_blocked(session, user: User) -> bool:
    """True when the email-verification gate currently blocks this account.

    The gate is active only when SMTP can actually deliver mail — on a fresh
    self-host without SMTP configured it stays off, so the bootstrap admin can
    never lock themselves out. Once an admin saves an SMTP config, every
    still-unverified account flips to blocked. Verified accounts are never
    blocked regardless of SMTP state.
    """
    if user.email_verified_at is not None:
        return False
    return (await _get_smtp_config_cached(session)) is not None


async def _registration_invite_spendable(session, code: str) -> bool:
    """Read-only twin of the guarded consume in ``register`` (same three conditions)."""
    now = datetime.now(UTC)
    row = (
        await session.execute(
            select(RegistrationInvite.code).where(
                RegistrationInvite.code == code,
                RegistrationInvite.revoked.is_(False),
                or_(RegistrationInvite.expires_at.is_(None), RegistrationInvite.expires_at > now),
                or_(
                    RegistrationInvite.max_uses.is_(None),
                    RegistrationInvite.uses < RegistrationInvite.max_uses,
                ),
            )
        )
    ).first()
    return row is not None


async def _passkey_count(session, user_id: int) -> int:
    """Anzahl registrierter Passkeys des Kontos — dieselbe MFA-Frage an jeder
    Stelle (login, /me, TOTP-Disable, Login-TOTP, Passkey-Loeschung)."""
    return await session.scalar(
        select(func.count())
        .select_from(WebAuthnCredential)
        .where(WebAuthnCredential.user_id == user_id)
    )


async def _issue_tokens(
    session,
    user: User,
    *,
    signer: JwtSigner,
    user_agent: str | None,
    ip_hash: str | None = None,
    session_id: uuid.UUID | str | None = None,
    vorgaenger: RefreshToken | None = None,
    response: "Response | None" = None,
) -> TokensOut:
    """Zugriffs- + Refresh-Token ausstellen und die Refresh-Zeile schreiben.

    ``session_id`` verknuepft die Zeile mit dem Browser-Session-Cookie
    desselben Anmeldevorgangs (Migration 0049). Alle Anmeldewege reichen es
    durch, ``/refresh`` zieht es bei der Rotation mit — nur so beendet
    "Sitzung beenden" spaeter auch das Cookie und nicht bloss den Token
    (siehe ``session_link.py``). Deshalb legen die Aufrufer das Cookie VOR
    den Token an: der Fremdschluessel verlangt die Zeile.

    ``vorgaenger`` setzt nur ``/refresh``: die Zeile, aus der hier rotiert wird
    (Migration 0050). Sie vererbt ihre Anmelde-Kette an die neue Zeile und
    bekommt im Gegenzug den Rueckverweis auf sie. Beides gehoert zusammen und
    steht deshalb an EINER Stelle — eine Kette ohne Rueckverweis koennte einen
    abgerissenen Roundtrip nicht mehr von einem Diebstahl unterscheiden, ein
    Rueckverweis ohne Kette traefe beim Widerruf die falschen Zeilen.

    Jeder ANDERE Aufrufer ist ein frischer Anmeldevorgang und laesst den
    Vorgaenger weg: dann beginnt hier eine neue Kette. Genau das ist der Punkt,
    an dem die Geraete eines Nutzers voneinander getrennt werden.

    ``response`` gesetzt → der frische Refresh-Token wandert ZUSAETZLICH in den
    HttpOnly-Refresh-Cookie (Audit 2026-09-16). Der Token im Antwort-Koerper
    bleibt fuer Alt-Clients (Migration, Desktop) erhalten; der Klient hoert
    neu auf, ihn dauerhaft zu speichern.
    """
    blocked = await _email_gate_blocked(session, user)
    refresh, jti, exp_ts = signer.issue_refresh(user.id)
    kette = (vorgaenger.family_id if vorgaenger is not None else None) or jti
    access = signer.issue_access(
        user.id,
        user.username,
        is_admin=user.is_admin,
        is_owner=user.is_owner,
        email_blocked=blocked,
        kette=kette,
    )
    # ``last_used_at`` starts at issue time so the sessions list can sort
    # consistently by liveness; ``/refresh`` keeps it fresh on every rotation.
    now = datetime.now(tz=UTC)
    rt = RefreshToken(
        jti=jti,
        user_id=user.id,
        expires_at=datetime.fromtimestamp(exp_ts, tz=UTC),
        user_agent=(user_agent[:1000] if user_agent else None),
        ip_hash=ip_hash,
        last_used_at=now,
        session_id=as_sid(session_id),  # type: ignore[arg-type]
        family_id=kette,
        nachgereicht=(vorgaenger.nachgereicht if vorgaenger is not None else 0),
    )
    session.add(rt)
    if vorgaenger is not None:
        vorgaenger.replaced_by = jti
    await session.flush()
    if response is not None:
        ttl = int(exp_ts - time())
        set_refresh_cookie(response, refresh, ttl)
    return TokensOut(access_token=access, refresh_token=refresh)


async def _login_abschliessen(
    session,
    user: User,
    *,
    signer: JwtSigner,
    request: Request,
    response: Response,
    amr: list[str],
    acr: str,
    user_agent: str | None,
) -> TokensOut:
    """Gemeinsames Ende aller Anmeldewege (Passwort-, TOTP-, Passkey-Login,
    Passwortwechsel): Browser-Session-Cookie anlegen, Token-Zweile daran
    hängen, committieren, Cookie setzen.

    Die Session-Zeile muss VOR den Token existieren — die Refresh-Zeile
    verweist per Fremdschlüssel darauf, damit ein späteres „Sitzung beenden“
    beide Hälften trifft (s. ``_issue_tokens`` / ``session_link.py``).
    """
    sid = await create_session(
        session,
        user_id=user.id,
        amr=amr,
        acr=acr,
        user_agent=user_agent,
        ip=_client_ip(request),
    )
    tokens = await _issue_tokens(
        session,
        user,
        signer=signer,
        user_agent=user_agent,
        ip_hash=_hash_ip(request),
        session_id=sid,
        response=response,
    )
    await session.commit()
    set_session_cookie(response, sid)
    return tokens


def _hash_ip(request: Request) -> str:
    """SHA-256 hex of the effective client IP (XFF-aware, see ``_client_ip``).

    The raw IP is never persisted — only this hash. Comparing the hash with
    the current request's hash on subsequent calls lets the ``/sessions``
    list flag a session as "the one you're using right now" without ever
    exposing the address itself.
    """
    return hashlib.sha256(_client_ip(request).encode("utf-8")).hexdigest()


async def _get_current_user(
    request: Request,
    session: SessionDep,
    authorization: str | None = Header(default=None),
    signer: JwtSigner = Depends(get_signer),
) -> User:
    """Authenticate via Bearer token OR browser-session cookie.

    JWT Bearer takes precedence; if absent, the ``pulse_session`` cookie is
    tried.  Both paths are cloud-internal.
    """
    # --- JWT path ---
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization.split(" ", 1)[1].strip()
        try:
            payload = signer.decode(token, expected_type="access")
        except jwt.PyJWTError as exc:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="invalid token") from exc
        try:
            user_id = int(payload["sub"])
        except (KeyError, ValueError) as exc:
            raise HTTPException(
                status.HTTP_401_UNAUTHORIZED, detail="invalid token payload"
            ) from exc
        user = await session.get(User, user_id)
        if user is None:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="user not found")
        if user.disabled or user.is_suspended:
            # Existing access tokens of disabled/suspended users remain technically
            # valid (other services check JWKS only), but every protected route here
            # must reject them — otherwise a disabled/suspended admin keeps full
            # access until the ≤15 min TTL.
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="account disabled")
        # Widerrufen (abgemeldet, Sitzung beendet, Passwort geändert): die Kette
        # des Tokens hat keine lebende Zeile mehr (``widerruf.py``).
        kette = payload.get(ANMELDEKETTE_CLAIM)
        if not await kette_lebt(session, user_id=user.id, kette=kette):
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="token revoked")
        merke_bearer_kette(request, kette)
        return user

    # --- Cookie path ---
    user, _row = await user_and_session_from_cookie(request, session)
    return user


@router.post("/register", response_model=TokensOut, status_code=status.HTTP_201_CREATED)
async def register(
    payload: RegisterIn,
    request: Request,
    response: Response,
    session: SessionDep,
    signer: JwtSigner = Depends(get_signer),
    user_agent: str | None = Header(default=None, alias="User-Agent"),
):
    settings = get_settings()
    # Rate limit (per-IP) — applied via decorator-less manual call to avoid
    # forcing slowapi state into every test.
    await _check_rate(request, "register", settings.rate_limit_register)

    # Mandatory-SSO: a self-host instance has no local registration by default —
    # identity comes from howispulse.com (cert-login). The escape hatch
    # ALLOW_LOCAL_ACCOUNTS re-opens it for sealed-island deployments. The Cloud
    # (instance_mode == "cloud") is the identity source and is never gated here.
    if settings.pulse_instance_mode != "cloud" and not settings.allow_local_accounts:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail="local registration disabled — sign in with your howispulse.com account",
        )

    # Registration gate set by the server admin.
    #   open        → anyone may register
    #   closed      → nobody may register
    #   invite_only → a valid, unspent, non-expired invite code is required.
    # Here the code is checked for VALIDITY (cheap 403 before the Argon2 hash,
    # and before the duplicate check — otherwise any string got a 409
    # ``email_taken`` and revealed registered addresses without an invite;
    # security scan 2026-11-04). The atomic consume still happens after the
    # user row flushes, so a duplicate-username 409 doesn't burn a code, and
    # it re-checks under the guarded UPDATE.
    row = await session.get(AuthSettings, 1)
    mode = row.registration_mode if row else "open"
    if mode == "closed":
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="registration is closed")
    if mode == "invite_only" and not payload.invite_code:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, detail="invite code required"
        )
    if mode == "invite_only" and not await _registration_invite_spendable(
        session, payload.invite_code
    ):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, detail="invalid or expired invite code"
        )
    # Nutzungsbedingungen: in der Cloud ohne Häkchen kein Konto (``agb.py``).
    # Der Server prüft selbst, damit weder ein alter Client noch ein direkter
    # Aufruf die Zustimmung überspringt.
    if agb_pflicht(settings) and not payload.agb_akzeptiert:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail={"error": "agb_required"}
        )

    # Username-Vorab-Checks — billig, und zwar VOR dem Argon2-Hash (dieselbe
    # Logik wie der Mode-Check oben). Groß-/klein gemischt vergleichen: die
    # Resolver (Nutzername-Einladungen, Mention-Kandidaten, Profilsuche)
    # matchen alle über lower(username), zwei Konten, die sich nur in der
    # Schreibweise unterscheiden, würden dort beliebig vermengt. Dasselbe
    # Gate wie in ``change_username`` (routes_profile.py).
    # ponytail: kein unique lower()-Index dahinter — zwei parallel
    # registrierte Schreibvarianten können die Lücke noch reißen; Upgrade-
    # Pfad wäre eine Migration mit eindeutigem Funktions-Index.
    lower_name = payload.username.lower()
    if await session.scalar(
        select(User.id).where(func.lower(User.username) == lower_name)
    ) is not None:
        suggestions = await _suggest_usernames(session, payload.username)
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail={"error": "username_taken", "suggestions": suggestions},
        )
    now = datetime.now(UTC)
    reservation = await session.scalar(
        select(UsernameReservation).where(
            func.lower(UsernameReservation.old_username) == lower_name,
            UsernameReservation.released_at > now,
        )
    )
    if reservation is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail={"error": "username_reserved"}
        )

    # Argon2 is CPU-bound (~50-150ms at t=3/m=64MiB/p=4); run it off the event
    # loop so it doesn't block other requests on this worker.
    password_hash = await asyncio.to_thread(hash_password, payload.password)
    user = User(
        id=next_id(),
        username=payload.username,
        email=payload.email.lower(),
        password_hash=password_hash,
        display_name=(payload.display_name or "").strip() or None,
    )
    if agb_pflicht(settings):
        user.agb_fassung = AGB_FASSUNG
        user.agb_akzeptiert_am = now
    session.add(user)
    try:
        await session.flush()
    except IntegrityError as exc:
        await session.rollback()
        # Disambiguate: was the conflict the username, the email, or both?
        # We re-query so the 409 body can carry concrete suggestions when
        # the username is taken (the common case for popular handles).
        # Single round-trip: check both username and email in one query.
        conflict_row = (
            await session.execute(
                select(
                    # LOWER-Vergleich: Migration 0053 (uq_users_username_lower)
                    # erzwingt Fall-Varianten auf DB-Ebene — die Re-Abfrage
                    # muss denselben Vergleich fahren, sonst lief ein
                    # Fallkollisions-Race in das generische „conflict“ statt
                    # in die hilfreiche username_taken-Antwort mit Vorschlägen.
                    (func.lower(User.username) == payload.username.lower()).label("u_taken"),
                    (User.email == payload.email.lower()).label("e_taken"),
                ).where(
                    or_(
                        func.lower(User.username) == payload.username.lower(),
                        User.email == payload.email.lower(),
                    )
                )
            )
        ).first()
        u_taken = conflict_row is not None and conflict_row.u_taken
        e_taken = conflict_row is not None and conflict_row.e_taken
        if u_taken:
            suggestions = await _suggest_usernames(session, payload.username)
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                detail={"error": "username_taken", "suggestions": suggestions},
            ) from exc
        if e_taken:
            raise HTTPException(
                status.HTTP_409_CONFLICT, detail={"error": "email_taken"}
            ) from exc
        # Shouldn't happen — another unique constraint we don't know about.
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="conflict"
        ) from exc

    # Invite-only: consume the code atomically now that the user exists. The
    # guarded UPDATE (not revoked, not expired, uses < max_uses) returns
    # rowcount 1 only if the code was still spendable — this also closes the
    # race where two registrations share a single-use code. A failure here
    # raises 403; since we haven't committed, the new user row is rolled back.
    if mode == "invite_only":
        now = datetime.now(UTC)
        consume = (
            update(RegistrationInvite)
            .where(
                RegistrationInvite.code == payload.invite_code,
                RegistrationInvite.revoked.is_(False),
                or_(
                    RegistrationInvite.expires_at.is_(None),
                    RegistrationInvite.expires_at > now,
                ),
                or_(
                    RegistrationInvite.max_uses.is_(None),
                    RegistrationInvite.uses < RegistrationInvite.max_uses,
                ),
            )
            .values(uses=RegistrationInvite.uses + 1)
        )
        result = await session.execute(consume)
        if result.rowcount != 1:
            await session.rollback()
            raise HTTPException(
                status.HTTP_403_FORBIDDEN, detail="invalid or expired invite code"
            )

    # Bootstrap: the first user on a fresh deploy becomes a global admin
    # so the server operator has a path into ``/app/admin`` without
    # needing to SQL-promote themselves. Counts include the row we just
    # flushed; ==1 means we are the only user in the database.
    # Security-Audit 2026-09-16: der Race zweier gleichzeitiger Erst-
    # Registrierungen (beide sehen count==1 → zwei Admins) ist kein
    # akzeptierter Trade-off mehr. Ein transaktions-lokaler Advisory-Lock
    # serialisiert die Zählung atomar (Postgres; migrationsfrei). Auf dem
    # SQLite-Test-Backend ist der Lock ein No-Op — dort ist alles Single-
    # Writer, der Advisory-Lock-Kanal existiert schlicht nicht.
    try:
        await session.execute(text("SELECT pg_advisory_xact_lock(724011)"))
    except Exception:  # noqa: BLE001 — SQLite u. a.: kein Advisory-Lock-Kanal
        pass
    user_count = await session.scalar(select(func.count()).select_from(User))
    if user_count == 1:
        user.is_admin = True
        # Erster User = Owner (Betreiber). Pendant zum Migrations-Backfill für
        # bestehende Clouds; auf einer frischen DB greift dieser Pfad.
        user.is_owner = True

    # Browser-Session-Cookie analog zum Login: Register schließt den Sign-In
    # in einem Schritt ab — Client erwartet ab hier den Session-Cookie, weil
    # die Cert-Issue + Profile-Endpoints (browser_sessions.get_current_user_
    # from_cookie) ausschließlich Cookie-authentifiziert sind.
    tokens = await _login_abschliessen(
        session,
        user,
        signer=signer,
        request=request,
        response=response,
        amr=["pwd"],
        acr="0",
        user_agent=user_agent,
    )

    # Auto-fire the verify-email so the new user finds a fresh link in their
    # inbox right after the redirect to /app. Wrapped in try/except: a flaky
    # mail relay must NOT abort registration — the token row is committed
    # alongside the user either way, and the in-app banner has a manual resend.
    # Bughunt Runde 24: der Versand lief INNERHALB des globalen Advisory-Locks
    # UND vor dem Commit — ein träges Relay blockierte jede parallele
    # Registrierung für die volle SMTP-Laufzeit (bis 15 s je Versuch), und
    # ein Crash vor dem Commit schickte einen toten Link raus. Jetzt: Commit
    # zuerst (User + Token durable), Versand danach ohne Lock.
    try:
        await issue_verification_email(session, user)
        # issue_verification_email committet bewusst nicht selbst — nach dem
        # Umzug hinter den User-Commit braucht der Token-Zweile einen
        # eigenen Commit, sonst rollt der Request-Teardown ihn zurück.
        await session.commit()
    except Exception as exc:  # noqa: BLE001
        # Die DB-Seite (Token-Zeile invalidieren + anlegen) ist vor dem
        # SMTP-Versand fertig und bleibt gültig — committieren, damit der
        # User über den Banner neu senden kann (das erwartet
        # test_register_succeeds_when_verify_mail_fails).
        try:
            await session.commit()
        except Exception:  # noqa: BLE001
            pass
        log.warning("register_verify_email_failed", user_id=user.id, error=str(exc))

    return tokens


@router.post("/login", response_model=TokensOut | LoginMfaPending)
async def login(
    payload: LoginIn,
    request: Request,
    response: Response,
    session: SessionDep,
    signer: JwtSigner = Depends(get_signer),
    user_agent: str | None = Header(default=None, alias="User-Agent"),
):
    settings = get_settings()
    await _check_rate(
        request,
        "login",
        settings.rate_limit_login,
        account=payload.email_or_username.strip().lower(),
    )

    # Mandatory-SSO: a self-host instance has no local login — identity comes
    # from howispulse.com (cert-login). Mirror the /register gate so credentials
    # can't be exchanged for a token here either. The escape hatch
    # ALLOW_LOCAL_ACCOUNTS re-opens both for sealed-island deployments; the Cloud
    # (instance_mode == "cloud") is the identity source and is never gated.
    if settings.pulse_instance_mode != "cloud" and not settings.allow_local_accounts:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail="local login disabled — sign in with your howispulse.com account",
        )

    needle = payload.email_or_username.strip()
    # Bughunt-Entscheidung 4.11a (2026-09-21): Username-Fall insensitive —
    # die Registrierung reserviert case-insensitiv (LOWER-Index, Migration
    # 0053), der Login war aber exakt: "Michael" konnte sich nicht einloggen,
    # nachdem er "michael" getippt hatte. Der lower()-Vergleich bedient
    # sich des eindeutigen lower()-Index (0053) und des text_pattern-Index
    # (0024); DB-kollidierende Fall-Varianten kann es seit 0053 nicht mehr
    # geben, scalar_one ist damit sicher.
    stmt = select(User).where(
        or_(
            User.email == needle.lower(),
            func.lower(User.username) == needle.lower(),
        )
    )
    user = (await session.execute(stmt)).scalar_one_or_none()
    # Run argon2 verification off the event loop (same reasoning as register).
    # For a non-existent user, run a dummy verify of equal cost so the response
    # time does not reveal whether the account exists (timing-oracle defense).
    if user is not None:
        pw_ok = await asyncio.to_thread(verify_password, payload.password, user.password_hash)
    else:
        await asyncio.to_thread(verify_dummy_password, payload.password)
        pw_ok = False
    if user is None or not pw_ok or user.disabled or user.is_suspended:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="invalid credentials")

    # Transparent rehash when Argon2 parameters have been bumped since this
    # hash was written. We still have the plaintext password right here, so
    # this is the one moment we can upgrade without forcing a reset.
    if needs_rehash(user.password_hash):
        user.password_hash = await asyncio.to_thread(hash_password, payload.password)

    # 2FA branch: short-circuit BEFORE issuing tokens. An account is MFA-gated
    # if it has TOTP enabled and/or at least one registered passkey. The
    # frontend completes step 2 via ``/login/totp`` or ``/login/webauthn/*``
    # depending on which methods are advertised. ``issue_mfa_ticket`` is
    # imported lazily to avoid a routes.py ↔ recovery.py circular import.
    methods: list[str] = []
    if user.totp_enabled:
        methods.append("totp")
    if await _passkey_count(session, user.id):
        methods.append("webauthn")
    if methods:
        from dcc_auth.recovery import issue_mfa_ticket

        # Commit the rehash above (if any) so it isn't lost when the user
        # bails between steps; tokens are issued only on step 2.
        await session.commit()
        ticket = issue_mfa_ticket(signer, user.id, settings.mfa_ticket_ttl_seconds)
        return LoginMfaPending(mfa_ticket=ticket, methods=methods)

    # amr=["pwd"] + acr="0": password-only, no MFA at this step.
    return await _login_abschliessen(
        session,
        user,
        signer=signer,
        request=request,
        response=response,
        amr=["pwd"],
        acr="0",
        user_agent=user_agent,
    )


@router.post("/session/renew", status_code=status.HTTP_204_NO_CONTENT)
async def renew_session(
    request: Request,
    response: Response,
    session: SessionDep,
    current: User = Depends(_get_current_user),
    user_agent: str | None = Header(default=None, alias="User-Agent"),
) -> None:
    """Re-establish the ``pulse_session`` browser cookie from a valid auth.

    The desktop shell keeps a long-lived JWT in localStorage and auto-refreshes
    it, but the short-lived ``pulse_session`` cookie (30 min, minted only at
    login) is never re-established on app restart — so every cookie-authenticated
    endpoint (profile, credentials, backups) breaks even though the user is fully
    signed in. ``_get_current_user`` accepts the Bearer token (or a still-valid
    cookie); on success the browser gets a working cookie back, so the client
    can transparently recover without a full re-login.

    Welches Cookie das ist — abgelöst, nachgereicht oder neu —, wie der
    Anmeldekontext (acr/amr) vererbt wird und warum zwei gleichzeitige Aufrufe
    keine zweite Sitzung anlegen: ``session_renew.py``. Jede 204 setzt ein
    Cookie; der Kopf ``X-Pulse-Sitzung`` sagt, ob es neu oder nachgereicht ist.
    Die Refresh-Token des Geräts hängen danach am neuen Cookie
    (``session_link.relink_to_new_session``), sonst liefe „Sitzung beenden“
    für genau die Geräte ins Leere, die am häufigsten erneuern.
    """
    ergebnis = await erneuere_cookie(
        session,
        user_id=current.id,
        cookie=request.cookies.get(COOKIE_NAME),
        bearer_kette=bearer_kette(request),
        user_agent=user_agent,
        ip=_client_ip(request),
    )
    if ergebnis is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="session revoked")
    set_session_cookie(response, uuid.UUID(ergebnis.sid))
    response.headers[RENEW_KOPF] = ergebnis.art
    return None


def _refresh_cookie_loeschen_401(detail: str) -> HTTPException:
    """401, die den Refresh-Cookie im gleichen Zug löscht.

    FastAPI verwirft bei ``HTTPException`` die Header des injizierten
    ``Response``-Objekts — das ``Set-Cookie`` muss deshalb in der Exception
    selbst reisen, sonst bliebe ein toter ``pulse_rt`` im Browser stehen.
    """
    toeter = Response()
    clear_refresh_cookie(toeter)
    cookie_header = toeter.headers.get("set-cookie", "")
    headers = {"Set-Cookie": cookie_header} if cookie_header else None
    return HTTPException(status.HTTP_401_UNAUTHORIZED, detail=detail, headers=headers)


@router.post("/refresh", response_model=TokensOut)
async def refresh(
    payload: RefreshIn,
    request: Request,
    response: Response,
    session: SessionDep,
    signer: JwtSigner = Depends(get_signer),
    user_agent: str | None = Header(default=None, alias="User-Agent"),
):
    # Zwei Wege zum selben Ausweis (Audit 2026-09-16): der Refresh-Token im
    # Anfrage-Koerper (Alt-Klienten, Desktop) oder im HttpOnly-Cookie
    # ``pulse_rt`` (Browser speichert ihn nicht mehr in JS-lesbarem Speicher).
    # Der Cookie-Weg ist der bestmoegliche: JS kann den Token nicht lesen und
    # ihn deshalb auch nicht exfiltrieren.
    body_token = (payload.refresh_token or "").strip()
    credential = body_token or request.cookies.get(REFRESH_COOKIE_NAME, "")
    via_cookie = not body_token
    if not credential:
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED, detail="missing refresh credential"
        )
    # Drossel (Sicherheits-Scan 2026-12-28, Niedrig): der Aufruf ist anonym und
    # liest je Anfrage eine Zeile — ohne Bremse eine Lastquelle gegen die
    # Datenbank. Weit bemessen: ein Klient erneuert stündlich, ein Büro hinter
    # NAT teilt sich eine Adresse.
    await _check_rate(request, "refresh", get_settings().rate_limit_refresh)
    try:
        decoded = signer.decode(credential, expected_type="refresh")
    except jwt.PyJWTError as exc:
        # Abgelaufener/ungueltiger Cookie: auch den Cookie selbst toeten,
        # sonst reitet der Browser mit einem toten Ausweis jeden Request hier
        # gegen die Wand. Bei HTTPException verwirft FastAPI die Header des
        # injizierten Response-Objekts — das Loeschen reist deshalb IN der
        # Exception.
        if via_cookie:
            raise _refresh_cookie_loeschen_401("invalid token") from exc
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="invalid token") from exc

    try:
        jti = uuid.UUID(decoded["jti"])
        user_id = int(decoded["sub"])
    except (KeyError, ValueError) as exc:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="invalid token payload") from exc

    # Erst das Konto, dann die Zeile: sonst überlebt eine Rotation, die mit
    # einem Passwortwechsel oder Widerruf zusammenfällt, als neue Zeile, die
    # dessen DELETE/UPDATE nie gesehen hat (``widerruf.py``, „Das Rennen“).
    await konto_sperren(session, user_id)
    # Lock the row so two concurrent refreshes with the same token can't both
    # pass the checks and fork the token tree. On Postgres this is a real row
    # lock; on the SQLite test backend it's a no-op (single-writer anyway).
    rt = await session.get(RefreshToken, jti, with_for_update=True)
    if rt is None or rt.user_id != user_id:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="refresh token not active")
    now = datetime.now(tz=UTC)
    # SQLite returns naive datetimes; coerce to UTC for the comparison.
    expires_at = (
        rt.expires_at if rt.expires_at.tzinfo is not None else rt.expires_at.replace(tzinfo=UTC)
    )
    if expires_at <= now:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="refresh token expired")

    user = await session.get(User, user_id)
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="user not found")
    if user.disabled or user.is_suspended:
        # Disabled/suspended accounts can't extend their session — also revoke this rt so
        # repeated attempts don't repeatedly hit the password verification path.
        #
        # Nur eine noch lebende Zeile: seit die Kontopruefung VOR der Weiche
        # steht, kommen hier auch bereits rotierte Zeilen an, und deren
        # ``revoked_at`` gehoert zu ihrer Rotation. Es ist die Spur, aus der
        # ``widerrufen_vor`` gerechnet wird — ueberschrieben zeigte sie auf den
        # Sperr-Zeitpunkt statt auf den Vorfall.
        if rt.revoked_at is None:
            rt.revoked_at = now
            await session.commit()
            await ketten_ende.melden(request, user_id=user.id, ketten=[rt.family_id])
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="account disabled")

    # Ablauf und Kontostand werden VOR dieser Weiche geprueft, damit sie fuer
    # beide Ausgaenge gleich gelten: ein abgelaufener oder gesperrter Ausweis
    # wird auch dann nicht nachgereicht, wenn der Roundtrip nur abgerissen war.
    if rt.revoked_at is not None:
        befund = await pruefe_wiedervorlage(session, rt, jetzt=now)
        if (nachfolger := befund.nachfolger) is not None:
            # Der Klient hat seinen Nachfolger nie bekommen. Genau den reichen
            # wir nach — nichts wird widerrufen, nichts neu angelegt. Das
            # Zugriffs-Token ist frisch, weil es nur 15 Minuten lebt und
            # ohnehin neu gebraucht wird; die Kette bleibt unveraendert.
            # Das Kontingent der Kette schrumpft mit jeder Nachreichung, und
            # es haengt am Nachfolger — der ist die lebende Spitze und vererbt
            # den Stand bei der naechsten Rotation weiter.
            nachfolger.nachgereicht += 1
            # Die Kette lebt weiter, also muss die Sitzungsliste das auch
            # zeigen: ohne diese Zeile stuende dort das Datum der letzten
            # gelungenen Rotation, und wer nach einer Uebernahme sucht, laese
            # eine Sitzung als eingeschlafen, die gerade benutzt wird.
            nachfolger.last_used_at = now
            protokolliere_nachgereicht(
                rt, jetzt=now, nachgereicht=nachfolger.nachgereicht, ua_jetzt=user_agent
            )
            await session.commit()
            # SQLite liefert zeitzonenlose Ablaufzeiten; Epoch und Cookie-TTL
            # brauchen dieselbe Normierung — einmal gehoben, zweimal benutzt.
            nachfolger_laufzeit = int(
                (
                    nachfolger.expires_at
                    if nachfolger.expires_at.tzinfo is not None
                    else nachfolger.expires_at.replace(tzinfo=UTC)
                ).timestamp()
            )
            nachfolger_token = signer.reissue_refresh(
                user.id, nachfolger.jti, nachfolger_laufzeit
            )
            # Cookie-Weg: der Token reist NUR im HttpOnly-Cookie — ein XSS im
            # Ursprung kann Anfragen stellen, solange es laeuft, aber keinen
            # dauerhaft nutzbaren Ausweis aus der Antwort exfiltrieren.
            set_refresh_cookie(
                response,
                nachfolger_token,
                ttl_s=max(1, nachfolger_laufzeit - int(time())),
            )
            return TokensOut(
                access_token=signer.issue_access(
                    user.id,
                    user.username,
                    is_admin=user.is_admin,
                    is_owner=user.is_owner,
                    email_blocked=await _email_gate_blocked(session, user),
                    kette=nachfolger.family_id,
                ),
                refresh_token="" if via_cookie else nachfolger_token,
            )
        # Nichts nachzureichen: entweder ist der Nachfolger im Umlauf und zwei
        # Parteien haben denselben Ausweis, oder diese Zeile wurde nie rotiert
        # (Abmeldung, Sitzungs-Widerruf, Kontosperre). Beide enden hier gleich —
        # die Anmelde-Kette stirbt, und mit ihr die zugehoerigen Cookies, denn
        # ein ``pulse_session`` ueberlebte den Widerruf sonst, mitsamt dem Recht,
        # sich damit ein Geraete-Zertifikat auszustellen. Auseinanderhalten muss
        # die beiden nur das Protokoll (s. ``protokolliere_abweisung``).
        betroffen = await widerrufe_kette(session, rt, jetzt=now)
        await revoke_sessions_of_tokens(session, betroffen, now=now)
        protokolliere_abweisung(
            rt,
            jetzt=now,
            widerrufen=len(betroffen),
            ua_jetzt=user_agent,
            ereignis=befund.ereignis,
        )
        await session.commit()
        # Mit der Kette enden die Gerätetoken, die unter ihr angemeldet wurden
        # (iOS-Bughunt 2, C2) — sonst zeigte ein gestohlenes Telefon weiter
        # Banner und klingelte.
        await ketten_ende.melden(
            request, user_id=rt.user_id, ketten=[z.family_id for z in betroffen]
        )
        # Die Kette ist tot — ein Refresh-Cookie, der auf sie zeigt, muss mit
        # sterben, sonst haemmert der Browser bei jedem Request gegen 401.
        # (Header-IN-der-Exception, s. oben — das injizierte Response-Objekt
        # ueberlebt eine HTTPException nicht.)
        raise _refresh_cookie_loeschen_401("refresh token not active")

    # Rotate: revoke old, issue new — only now that the row is locked. The
    # rotated-out row keeps its original ``last_used_at`` (audit trail); the
    # newly-issued row gets a fresh stamp inside ``_issue_tokens``.
    rt.revoked_at = now
    # Die Verknüpfung zum Browser-Cookie wandert mit: die Rotation wechselt den
    # Token, nicht das Gerät. Ohne das Mitziehen verlöre die Sitzungsliste nach
    # der ersten Rotation ihren Zugriff auf die zweite Hälfte der Sitzung.
    # Dasselbe gilt für die Anmelde-Kette: sie beschreibt das Gerät, nicht den
    # einzelnen Ausweis, und muss die Rotation deshalb überleben.
    tokens = await _issue_tokens(
        session,
        user,
        signer=signer,
        user_agent=user_agent,
        ip_hash=_hash_ip(request),
        session_id=rt.session_id,
        vorgaenger=rt,
        response=response,
    )
    await session.commit()
    if via_cookie:
        # Der frische Token steht im HttpOnly-Cookie (setzt _issue_tokens);
        # im Koerper bleibt er weg — gleiche Begruendung wie beim Nachreichen.
        tokens.refresh_token = ""
    return tokens


@router.post("/logout", response_model=MessageOut)
async def logout(
    request: Request,
    response: Response,
    payload: LogoutIn,
    session: SessionDep,
    signer: JwtSigner = Depends(get_signer),
):
    # --- Revoke refresh token (JWT path, optional) ---
    # Ohne Body-Token (Browser im Cookie-Modus, Audit 2026-09-16) gilt der
    # Ausweis aus dem Refresh-Cookie als der abzumeldende.
    refresh_credential = (payload.refresh_token or "").strip() or request.cookies.get(
        REFRESH_COOKIE_NAME, ""
    )
    decoded = None
    if refresh_credential:
        try:
            decoded = signer.decode(refresh_credential, expected_type="refresh")
        except jwt.PyJWTError:
            decoded = None

    committed = False
    beendet: RefreshToken | None = None
    if decoded is not None:
        try:
            jti = uuid.UUID(decoded["jti"])
            user_id = int(decoded["sub"])
        except (KeyError, ValueError):
            jti = None
            user_id = None
        if jti is not None:
            await konto_sperren(session, user_id)  # vor jedem Widerruf, ``widerruf.py``
            rt = await session.get(RefreshToken, jti)
            if rt is not None and rt.user_id == user_id and rt.revoked_at is None:
                rt.revoked_at = datetime.now(tz=UTC)
                # Das Cookie derselben Anmeldung mit beenden. Der Desktop meldet
                # sich nur mit dem Refresh-Token ab (der Cookie-Zweig unten
                # greift dort nicht) — ohne diese Zeile bliebe sein Cookie
                # gültig und könnte weiter Geräte-Zertifikate ausstellen.
                await revoke_sessions_of_tokens(session, [rt], now=rt.revoked_at)
                committed = True
                beendet = rt

    # --- Revoke browser session cookie (if present) ---
    raw_cookie = request.cookies.get(COOKIE_NAME)
    if raw_cookie:
        try:
            sid = uuid.UUID(raw_cookie)
            row = await session.get(UserSession, str(sid))
            if row is not None:
                now = datetime.now(tz=UTC)
                # Mark as revoked, not just expired, so /session/renew won't
                # inherit this session's acr/amr afterwards (a logged-out cookie
                # + a still-valid bearer must not resurrect the MFA step-up).
                row.expires_at = now
                row.revoked_at = now
                committed = True
        except ValueError:
            pass

    if committed:
        await session.commit()
    if beendet is not None:
        await ketten_ende.melden(request, user_id=beendet.user_id, ketten=[beendet.family_id])

    clear_session_cookie(response)
    clear_refresh_cookie(response)
    return MessageOut(detail="ok")


@router.get("/me", response_model=UserPublic)
async def me(session: SessionDep, current: User = Depends(_get_current_user)):
    out = UserPublic.model_validate(current)
    # Computed (not a column): drives the frontend's hard verification gate.
    out.email_verification_pending = await _email_gate_blocked(session, current)
    # Ebenso computed: der Konto-Lösch-Dialog leitet daraus, ob ein zweiter
    # Faktor fällig ist — bei Passkey-only-Konten ohne TOTP sonst unsichtbar
    # (Bughunt Runde 4).
    out.has_passkey = bool(await _passkey_count(session, current.id))
    settings = get_settings()
    out.agb_zustimmung_noetig = zustimmung_noetig(settings, current.agb_fassung)
    out.agb_fassung_aktuell = AGB_FASSUNG if agb_pflicht(settings) else None
    return out


async def _require_admin(current: User = Depends(_get_current_user)) -> User:
    """Same as ``_get_current_user`` but 403s non-admins.

    Used to gate admin-only routes both inside auth-svc and (mirrored)
    in chat-gateway. Re-checks the DB column rather than trusting the JWT
    claim alone — the token might be from before the admin flag was set
    or revoked, and we'd rather pay one row-lookup than honour stale state.
    """
    if not current.is_admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="admin only")
    return current


async def _require_owner(current: User = Depends(_get_current_user)) -> User:
    """Wie ``_require_admin``, aber 403 für Nicht-Owner.

    Gated die „wer darf self-hosten"-Entscheidung (Self-Host-/App-Host-Anträge
    genehmigen/ablehnen): die soll allein der Betreiber (Owner) treffen, nicht
    jeder Cloud-Admin. Re-checkt die DB-Spalte (nicht den JWT-Claim).
    """
    if not current.is_owner:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="owner only")
    return current


@router.get("/.well-known/jwks.json")
async def jwks(signer: JwtSigner = Depends(get_signer)) -> dict:
    return signer.jwks()


@router.get("/users", response_model=list[UserSummary])
async def batch_users(
    ids: str,
    request: Request,
    session: SessionDep,
    current: User = Depends(_get_current_user),
):
    """Batch-lookup users by Snowflake IDs (comma-separated, max 100).

    Returns only id/username/display_name/avatar_url — no email exposed.
    Unknown IDs are silently omitted. Rate-limited wie ``/users/search``
    (Security-Scan 2026-09-18): ohne Drossel wäre das komplette
    Nutzerverzeichnis per Snowflake-Walking harvestbar. Kein
    ``discoverable``-Filter — siehe config.rate_limit_user_batch.
    """
    settings = get_settings()
    await _check_rate(
        request, "user_batch", settings.rate_limit_user_batch, account=str(current.id)
    )
    raw_ids = [s.strip() for s in ids.split(",") if s.strip()]
    if len(raw_ids) > 100:
        raise HTTPException(400, detail="too many ids (max 100)")
    int_ids: list[int] = []
    for s in raw_ids:
        try:
            kennung = int(s)
        except ValueError:
            continue  # skip non-numeric ids silently
        # Ausserhalb von BIGINT wird die Kennung nicht bloss nichts finden:
        # asyncpg kann den Wert an die Spalte gar nicht erst binden und wirft,
        # die Route antwortet dann 500 statt einer leeren Liste. Eine zu grosse
        # Zahl ist derselbe Fall wie eine nicht-numerische — sie kann kein
        # Konto bezeichnen, also wird sie genauso still uebergangen.
        if INT64_MIN <= kennung <= INT64_MAX:
            int_ids.append(kennung)
    if not int_ids:
        return []
    stmt = select(User).where(User.id.in_(int_ids))
    rows = (await session.execute(stmt)).scalars().all()
    return list(rows)


# ---- internal helpers ---------------------------------------------------


def _client_aus_hops(peer: str, xff: str | None) -> str:
    """Client-IP aus Socket-Adresse und ``X-Forwarded-For`` — gemeinsam für
    HTTP (``_client_ip``) und WebSocket (``_client_ip_ws``).

    Kommt die Anfrage nicht von einem vertrauenswürdigen Proxy, gilt die
    Socket-Adresse — sonst könnte jeder seinen Bucket per Kopfzeile wählen.

    Sonst wird **von rechts** der erste Eintrag genommen, der selbst kein
    vertrauenswürdiger Proxy ist (Sicherheits-Scan 2026-12-28): Jeder Proxy
    hängt die Adresse SEINES Gegenübers rechts an, also steht rechts, was
    vertrauenswürdig bezeugt ist — links, was der Client selbst mitbringt.
    Der bisherige erste Eintrag war damit klientenwählbar, wo zwei Proxies
    voreinander hängen (eigener nginx mit ``$proxy_add_x_forwarded_for`` vor
    Caddy, CDN davor). Ein Eintrag, der keine Adresse ist, beendet die Kette
    auf die sichere Seite: Socket-Adresse (ein Eimer für alle) statt einem
    Wert, den jemand erfinden konnte.
    """
    if not _peer_is_trusted(peer) or not xff:
        return peer
    hops = [h.strip() for h in xff.split(",") if h.strip()]
    netze = _trusted_netze()
    for hop in reversed(hops):
        try:
            addr = ipaddress.ip_address(hop)
        except ValueError:
            return peer
        if not any(addr in n for n in netze):
            return hop
    # Nur vertrauenswürdige Zwischenstationen: die linkeste ist der Ursprung,
    # so weit er sich bezeugen lässt.
    return hops[0] if hops else peer


def _client_ip(request: Request) -> str:
    """Best-effort client IP (siehe ``_client_aus_hops``).

    The trust list comes from ``Settings.trusted_proxies`` (CSV of IPs / CIDRs).
    """
    return _client_aus_hops(
        get_remote_address(request), request.headers.get("x-forwarded-for")
    )


def _client_ip_ws(ws: WebSocket) -> str:
    """Wie ``_client_ip``, für den Klingeldraht ohne ``Request``-Objekt."""
    peer = ws.client.host if ws.client else "unknown"
    return _client_aus_hops(peer, ws.headers.get("x-forwarded-for"))


_trusted_networks_cache: tuple[str, list] | None = None


def _trusted_netze() -> list[ipaddress._BaseNetwork]:
    """Die geparsten Netze aus ``Settings.trusted_proxies``; neu geparst, wenn
    die Einstellung wechselt (Tests tauschen sie, Prod nie)."""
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
    return _trusted_networks_cache[1]


def _peer_is_trusted(peer: str) -> bool:
    """Whether ``peer`` matches any entry in ``Settings.trusted_proxies``."""
    try:
        addr = ipaddress.ip_address(peer)
    except ValueError:
        return False
    return any(addr in n for n in _trusted_netze())


def _parse_rule(rule: str) -> tuple[int, float]:
    """'N/period' → (N, seconds). period in {second, minute, hour}."""
    n_str, period = rule.split("/")
    seconds = {"second": 1, "minute": 60, "hour": 3600}[period.rstrip("s")]
    return int(n_str), seconds


def _consume_token(
    app,
    namespace: str,
    identifier: str,
    n: int,
    seconds: float,
    now: float,
    rule: str,
) -> None:
    """Sliding-window check for ONE (namespace, identifier) bucket.

    Raises 429 if ``identifier`` already has ``n`` requests within ``seconds``
    under ``namespace``. Sweeps stale identifiers and LRU-evicts at
    ``_RATE_BUCKET_MAX_IPS`` so memory stays bounded regardless of window
    length. Shared by the per-IP and per-account buckets — the ``namespace``
    is what keeps them apart (``key`` vs ``key:account``).
    """
    bucket = app.state.rate_buckets.setdefault(namespace, {})
    cutoff = now - seconds

    # Sweep all stale entries to prevent unbounded memory growth.
    stale = [k for k, ts in bucket.items() if not ts or ts[-1] <= cutoff]
    for k in stale:
        del bucket[k]

    # The stale-sweep above only prunes identifiers whose last request fell
    # outside the window. For long-window endpoints (e.g. 3/hour) a stream of
    # unique identifiers (NAT/VPN churn) each keeps one in-window timestamp and
    # is never swept, so the bucket can still grow without bound. Cap the number
    # of tracked identifiers per endpoint and evict the least-recently-seen
    # entries when exceeded — bounds memory regardless of window length without
    # affecting active identifiers.
    if len(bucket) >= _RATE_BUCKET_MAX_IPS and identifier not in bucket:
        overflow = len(bucket) - _RATE_BUCKET_MAX_IPS + 1

        def last_seen(entry: str) -> float:
            ts = bucket[entry]
            return ts[-1] if ts else 0.0

        for stale_id in sorted(bucket, key=last_seen)[:overflow]:
            del bucket[stale_id]

    timestamps = bucket.setdefault(identifier, collections.deque())
    while timestamps and timestamps[0] <= cutoff:
        timestamps.popleft()

    if len(timestamps) >= n:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"rate limit exceeded ({rule})",
        )
    timestamps.append(now)


async def _check_rate(
    request: Request, key: str, rule: str, account: str | None = None
) -> None:
    """Lightweight rate-limit using a process-local sliding-window counter.

    `slowapi` is a fine library, but its Starlette middleware ties tightly
    to the global limiter state and makes test isolation awkward. We keep
    an in-process sliding window here keyed on (client, key). Production
    deployments should swap to a Redis-backed limiter.

    NOTE: this limiter is in-process only. With multiple uvicorn workers each
    process maintains an independent counter; effective limits multiply by the
    number of workers. Use a single-worker deployment or a Redis-backed limiter
    if brute-force protection is critical.

    Uses a per-IP deque of request timestamps to implement a true sliding
    window, avoiding the fixed-window burst-at-boundary vulnerability where a
    caller could send 2×N requests at a window edge. Expired entries are
    pruned on every access, bounding memory growth to active IPs only.

    ``account``: if given, an ADDITIONAL per-account bucket (``key:account``)
    is checked — this is what stops distributed brute-force / credential
    stuffing where every attempt rides a fresh IP (the per-IP bucket never
    fills). Uses the generic ``rate_limit_per_account``. Pass the normalised
    account identifier (lower-cased needle / str(user_id)).
    """
    n, seconds = _parse_rule(rule)
    now = monotonic()
    _consume_token(request.app, key, _client_ip(request), n, seconds, now, rule)
    if account:
        a_rule = get_settings().rate_limit_per_account
        a_n, a_seconds = _parse_rule(a_rule)
        _consume_token(
            request.app, f"{key}:account", account, a_n, a_seconds, now, a_rule
        )


async def _check_ws_rate(
    ws: WebSocket, key: str, rule: str, account: str | None = None
) -> None:
    """``_check_rate`` für den Klingeldraht: dieselben Buckets und dieselbe
    Client-IP-Auflösung (``_client_ip_ws``) — nur gibt es kein ``Request``.
    Wirft dieselbe 429-Ausnahme; der Aufrufer schließt den Socket."""
    n, seconds = _parse_rule(rule)
    now = monotonic()
    _consume_token(ws.app, key, _client_ip_ws(ws), n, seconds, now, rule)
    if account:
        a_rule = get_settings().rate_limit_per_account
        a_n, a_seconds = _parse_rule(a_rule)
        _consume_token(ws.app, f"{key}:account", account, a_n, a_seconds, now, a_rule)


async def _check_account_rate(request: Request, key: str, account: str) -> None:
    """Per-account-only check, for endpoints whose account identifier is known
    only AFTER an initial per-IP ``_check_rate`` (``login_totp`` decodes user_id
    from the mfa ticket; ``password_reset`` consumes the reset token first).
    Uses the generic ``rate_limit_per_account``.
    """
    rule = get_settings().rate_limit_per_account
    n, seconds = _parse_rule(rule)
    now = monotonic()
    _consume_token(request.app, f"{key}:account", account, n, seconds, now, rule)


# Re-export rate limiter accessor used by tests to flush state.
def _reset_rate(app) -> None:
    app.state.rate_buckets = {}
