"""Global administration. Family membership never grants these permissions."""

import logging
from datetime import UTC, datetime
from enum import StrEnum
from uuid import UUID, uuid4

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    HTTPException,
    Query,
    Request,
    Response,
    status,
)
from pydantic import BaseModel, ConfigDict, EmailStr, Field
from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.auth import (
    GenericEmailResponse,
    LoginIdentityOutput,
    _audit_auth_event,
    _consume_otp_rate,
    _create_email_token,
    _email_link,
    get_current_user,
    normalize_email,
)
from app.config import get_settings
from app.db import SessionLocal, get_db
from app.email import EmailDeliveryError, EmailProvider, get_email_provider, send_email_safely
from app.families import _audit
from app.models import (
    AdminBootstrap,
    AdminGrant,
    ArchivePerson,
    AuditLog,
    Biography,
    Family,
    FamilyClanLink,
    FamilyMember,
    FamilyPerson,
    FamilyTrashRecord,
    LifeEvent,
    LoginIdentity,
    Marriage,
    MemoryPersonTag,
    ParentChildRelationship,
    PasswordResetToken,
    Person,
    PersonGuardianship,
    PersonLineageAssignment,
    PersonLinkRequest,
    PhotoPersonTag,
    RootConnection,
    SharedAncestry,
    SharedAncestryPerson,
    SharedAncestryRelationship,
    SharedAncestryRequest,
    Story,
    StoryPerson,
    TreeJoinRequest,
    User,
    UserPersonLink,
    UserSession,
)
from app.privacy import person_is_minor, require_minor_scope
from app.profile_photos import (
    _object_key as _profile_photo_object_key,
)
from app.profile_photos import (
    _read_sanitized_profile_upload,
    _store_profile_photo,
)
from app.storage import ObjectStorage, get_storage


class AdminRole(StrEnum):
    SUPER_ADMIN = "SUPER_ADMIN"
    ADMIN = "ADMIN"
    MODERATOR = "MODERATOR"


router = APIRouter(prefix="/admin", tags=["admin"])
logger = logging.getLogger("guulingiinhan.admin")


class AdminIdentity(BaseModel):
    user_id: UUID
    email: str | None
    display_name: str
    role: AdminRole


class AdminOverview(BaseModel):
    users: int
    families: int
    admins: int


class AdminUser(BaseModel):
    id: UUID
    display_name: str
    email: str | None
    is_active: bool
    created_at: datetime


class AdminFamily(BaseModel):
    id: UUID
    name: str
    created_at: datetime


class AdminAccount(AdminUser):
    role: AdminRole


class AdminRoleInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    role: AdminRole


class AdminUserStatusInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    is_active: bool


class AdminUserProfileInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    display_name: str = Field(min_length=1, max_length=120)


class AdminAuditEvent(BaseModel):
    id: UUID
    action: str
    target_type: str
    target_id: UUID | None
    family_id: UUID | None
    actor_name: str
    created_at: datetime


class AdminAccountInviteInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    email: EmailStr


class AdminMembership(BaseModel):
    family_id: UUID
    family_name: str
    role: str


class AdminLinkedPerson(BaseModel):
    id: UUID
    family_id: UUID
    first_name: str
    last_name: str


class AdminUserDetail(AdminUser):
    email_verified: bool
    admin_role: AdminRole | None
    memberships: list[AdminMembership]
    linked_people: list[AdminLinkedPerson]
    identities: list[LoginIdentityOutput]
    has_profile_photo: bool


class AdminStory(BaseModel):
    id: UUID
    family_id: UUID
    title: str
    body: str
    visibility: str
    created_at: datetime


class AdminStoryEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=180)
    body: str = Field(min_length=1, max_length=100000)
    visibility: str | None = Field(default=None, pattern="^(private|family|public)$")


def _bootstrap_admin_roles_in_session(
    db: Session,
    roles: list[tuple[AdminRole, object]],
) -> bool:
    if db.get(AdminBootstrap, 1) or db.scalar(select(AdminGrant.user_id).limit(1)):
        return False
    accounts: list[tuple[AdminRole, User]] = []
    for role, email in roles:
        if not email:
            continue
        normalized = normalize_email(str(email))
        user = db.scalar(select(User).where(User.email == normalized))
        identity = db.scalar(
            select(LoginIdentity).where(
                LoginIdentity.user_id == user.id,
                LoginIdentity.verified_at.is_not(None),
                LoginIdentity.disabled_at.is_(None),
                or_(
                    and_(
                        LoginIdentity.provider == "email",
                        LoginIdentity.normalized_identifier == normalized,
                    ),
                    and_(
                        LoginIdentity.provider == "google",
                        func.lower(LoginIdentity.display_identifier) == normalized,
                    ),
                ),
            )
        ) if user else None
        if not user or not user.is_active or not user.email_verified_at or not identity:
            logger.warning(
                "Admin bootstrap deferred until the configured account is verified",
                extra={"event": "admin_bootstrap_deferred",
                       "error_code": "ADMIN_BOOTSTRAP_ACCOUNT_UNAVAILABLE"},
            )
            return False
        accounts.append((role, user))
    now = datetime.now(UTC)
    root_id = accounts[0][1].id
    db.add(AdminBootstrap(id=1, user_id=root_id, created_at=now))
    for role, user in accounts:
        db.add(AdminGrant(user_id=user.id, role=role, granted_by=root_id,
                          created_at=now, updated_at=now))
        db.add(AuditLog(
            id=uuid4(), family_id=None, actor_id=root_id, action="admin.bootstrapped",
            target_type="user", target_id=user.id, created_at=now,
        ))
    try:
        db.flush()
        return True
    except IntegrityError:
        # A concurrent process completed the one-time bootstrap first.
        db.rollback()
        return False


def bootstrap_admin_roles(db: Session | None = None) -> None:
    """Grant initial roles once, from verified accounts named by runtime secrets.

    The durable marker prevents re-granting after a later revocation or env reuse.
    Nothing happens unless the operator configures ADMIN_BOOTSTRAP_EMAIL.
    """
    settings = get_settings()
    roles: list[tuple[AdminRole, object]] = [
        (AdminRole.SUPER_ADMIN, settings.admin_bootstrap_email),
        (AdminRole.ADMIN, settings.admin_bootstrap_admin_email),
        (AdminRole.MODERATOR, settings.admin_bootstrap_moderator_email),
    ]
    if not roles[0][1]:
        if any(email for _, email in roles[1:]):
            raise RuntimeError("Admin bootstrap requires ADMIN_BOOTSTRAP_EMAIL")
        return
    supplied = [normalize_email(str(email)) for _, email in roles if email]
    if len(supplied) != len(set(supplied)):
        raise RuntimeError("Admin bootstrap accounts must be distinct")
    if db is None:
        with SessionLocal.begin() as session:
            _bootstrap_admin_roles_in_session(session, roles)
        return
    if _bootstrap_admin_roles_in_session(db, roles):
        try:
            db.commit()
        except IntegrityError:
            db.rollback()


def require_admin(
    user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> tuple[User, AdminRole]:
    grant = db.get(AdminGrant, user.id)
    if grant is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Админ эрх шаардлагатай.")
    return user, AdminRole(grant.role)


def require_super_admin(
    current: tuple[User, AdminRole] = Depends(require_admin),
) -> tuple[User, AdminRole]:
    if current[1] != AdminRole.SUPER_ADMIN:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Энэ үйлдэлд эрх хүрэхгүй.")
    return current


def require_operator(
    current: tuple[User, AdminRole] = Depends(require_admin),
) -> tuple[User, AdminRole]:
    if current[1] == AdminRole.MODERATOR:
        raise HTTPException(status_code=403, detail="Энэ үйлдэлд эрх хүрэхгүй.")
    return current


def _admin_photo_person(db: Session, family_id: UUID, person_id: UUID) -> Person:
    family = db.get(Family, family_id)
    if family is None or family.archived_at is not None:
        raise HTTPException(status_code=404, detail="Гэр бүл олдсонгүй.")
    person = db.scalar(
        select(Person).join(FamilyPerson, FamilyPerson.person_id == Person.id)
        .where(FamilyPerson.family_id == family_id, Person.id == person_id)
    )
    if person is None:
        raise HTTPException(status_code=404, detail="Энэ гэр бүлд хүн олдсонгүй.")
    return person


def _admin_photo_version(person: Person, requested_version: str | None = None) -> tuple[str, str]:
    key = person.profile_photo_key
    prefix = f"profile-photos/{person.id}/"
    if not key or not key.startswith(prefix) or not key.endswith(".jpg"):
        raise HTTPException(status_code=404, detail="Зураг олдсонгүй.")
    stored_version = key[len(prefix):-4]
    try:
        normalized_version = str(UUID(stored_version))
    except ValueError:
        raise HTTPException(status_code=404, detail="Зураг олдсонгүй.") from None
    if _profile_photo_object_key(person.id, normalized_version) != key:
        raise HTTPException(status_code=404, detail="Зураг олдсонгүй.")
    if requested_version is not None and requested_version.lower() != normalized_version:
        raise HTTPException(status_code=404, detail="Зураг олдсонгүй.")
    return key, normalized_version


@router.post("/families/{family_id}/people/{person_id}/profile-photo", status_code=201)
async def admin_upload_person_profile_photo(
    family_id: UUID,
    person_id: UUID,
    request: Request,
    current: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
    storage: ObjectStorage = Depends(get_storage),
):
    actor = current[0]
    person = _admin_photo_person(db, family_id, person_id)
    if person_is_minor(person):
        require_minor_scope(db, actor.id, family_id, person, "edit_profile")
    sanitized_jpeg = await _read_sanitized_profile_upload(request, actor, family_id, db)
    version = _store_profile_photo(db, actor, family_id, person, storage, sanitized_jpeg,
                                   operation="admin_profile_upload")
    return {"profile_photo_url": f"/admin/families/{family_id}/people/{person.id}/profile-photo?v={version}"}


@router.get("/families/{family_id}/people/{person_id}/profile-photo")
def admin_get_person_profile_photo(
    family_id: UUID,
    person_id: UUID,
    version: str | None = Query(default=None, alias="v", min_length=36, max_length=36,
                                pattern=r"^[0-9a-fA-F-]{36}$"),
    current: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
    storage: ObjectStorage = Depends(get_storage),
):
    actor = current[0]
    person = _admin_photo_person(db, family_id, person_id)
    if person_is_minor(person):
        require_minor_scope(db, actor.id, family_id, person, "view_profile")
    key, _ = _admin_photo_version(person, version)
    try:
        data = storage.get(key)
    except Exception as error:
        raise HTTPException(status_code=503, detail="Зургийг уншиж чадсангүй.") from error
    return Response(
        content=data,
        media_type="image/jpeg",
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.delete("/families/{family_id}/people/{person_id}/profile-photo", status_code=204)
def admin_delete_person_profile_photo(
    family_id: UUID,
    person_id: UUID,
    current: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
    storage: ObjectStorage = Depends(get_storage),
):
    actor = current[0]
    person = _admin_photo_person(db, family_id, person_id)
    if person_is_minor(person):
        require_minor_scope(db, actor.id, family_id, person, "edit_profile")
    old_key = person.profile_photo_key
    if old_key is None and person.profile_photo_url is None:
        return Response(status_code=204)
    person.profile_photo_key = None
    person.profile_photo_url = None
    _audit(db, actor, family_id, "person.profile_photo_deleted", "person", person.id)
    try:
        db.commit()
    except Exception as error:
        db.rollback()
        raise HTTPException(status_code=503, detail="Профайл зургийг шинэчилж чадсангүй.") from error
    if old_key:
        try:
            storage.delete(old_key)
        except Exception as error:  # noqa: BLE001 - DB reference is already removed; cleanup is best effort.
            logger.warning(
                "Admin profile photo cleanup failed",
                extra={"event": "photo_cleanup_failed", "operation": "admin_profile_delete",
                       "error_code": "STORAGE_UNAVAILABLE", "error_type": type(error).__name__,
                       "family_id": str(family_id), "provider": get_settings().storage_provider},
            )
    return Response(status_code=204)


@router.get("/me", response_model=AdminIdentity)
def admin_me(current: tuple[User, AdminRole] = Depends(require_admin)):
    user, role = current
    return AdminIdentity(user_id=user.id, email=user.email, display_name=user.display_name, role=role)


@router.get("/overview", response_model=AdminOverview)
def overview(
    _: tuple[User, AdminRole] = Depends(require_admin), db: Session = Depends(get_db)
):
    return AdminOverview(
        users=db.scalar(select(func.count()).select_from(User)) or 0,
        families=db.scalar(select(func.count()).select_from(Family).where(Family.archived_at.is_(None))) or 0,
        admins=db.scalar(select(func.count()).select_from(AdminGrant)) or 0,
    )


@router.get("/users", response_model=list[AdminUser])
def users(
    limit: int = Query(default=25, ge=1, le=50),
    offset: int = Query(default=0, ge=0),
    _: tuple[User, AdminRole] = Depends(require_admin),
    db: Session = Depends(get_db),
):
    rows = db.scalars(select(User).order_by(User.created_at, User.id).offset(offset).limit(limit)).all()
    return [AdminUser(id=u.id, display_name=u.display_name, email=u.email,
                      is_active=u.is_active, created_at=u.created_at) for u in rows]


@router.get("/families", response_model=list[AdminFamily])
def families(
    limit: int = Query(default=25, ge=1, le=50),
    offset: int = Query(default=0, ge=0),
    _: tuple[User, AdminRole] = Depends(require_admin),
    db: Session = Depends(get_db),
):
    rows = db.scalars(
        select(Family).where(Family.archived_at.is_(None))
        .order_by(Family.created_at, Family.id).offset(offset).limit(limit)
    ).all()
    return [AdminFamily(id=f.id, name=f.name, created_at=f.created_at) for f in rows]


@router.get("/users/lookup", response_model=AdminUser)
def lookup_user(
    email: EmailStr,
    _: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    user = db.scalar(select(User).where(User.email == normalize_email(str(email))))
    if not user:
        raise HTTPException(status_code=404, detail="Хэрэглэгч олдсонгүй.")
    return AdminUser(id=user.id, display_name=user.display_name, email=user.email,
                     is_active=user.is_active, created_at=user.created_at)


@router.post("/users/invite", status_code=202)
def invite_new_account(
    body: AdminAccountInviteInput,
    current: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
    provider: EmailProvider = Depends(get_email_provider),
):
    email = normalize_email(str(body.email))
    if db.scalar(select(User.id).where(User.email == email)):
        raise HTTPException(status_code=409, detail="Энэ имэйлээр бүртгэл бий.")
    if not _consume_otp_rate(db, "admin-account-invite", email, 2):
        raise HTTPException(status_code=429, detail="Урилга хэт олон илгээгдсэн.")
    link = get_settings().email_public_base_url.rstrip("/") + "/register"
    try:
        provider.send_account_invitation_email(email, link)
    except EmailDeliveryError as exc:
        raise HTTPException(status_code=503, detail="Урилгын имэйл илгээж чадсангүй.") from exc
    db.add(AuditLog(id=uuid4(), family_id=None, actor_id=current[0].id,
                    action="admin.account_invitation_sent", target_type="user", target_id=current[0].id))
    db.commit()
    return {"message": "Бүртгүүлэх холбоос илгээлээ. Аккаунт хэрэглэгч баталгаажуулсны дараа үүснэ."}


@router.get("/users/{user_id}", response_model=AdminUserDetail)
def user_detail(
    user_id: UUID,
    _: tuple[User, AdminRole] = Depends(require_admin),
    db: Session = Depends(get_db),
):
    user = db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="Хэрэглэгч олдсонгүй.")
    memberships = db.execute(
        select(FamilyMember, Family).join(Family, Family.id == FamilyMember.family_id)
        .where(FamilyMember.user_id == user_id, Family.archived_at.is_(None))
        .order_by(Family.name, Family.id)
    ).all()
    linked = db.execute(
        select(Person, FamilyPerson.family_id)
        .join(UserPersonLink, UserPersonLink.person_id == Person.id)
        .join(FamilyPerson, FamilyPerson.person_id == Person.id)
        .join(FamilyMember, FamilyMember.family_id == FamilyPerson.family_id)
        .where(UserPersonLink.user_id == user_id, FamilyMember.user_id == user_id)
    ).all()
    grant = db.get(AdminGrant, user_id)
    return AdminUserDetail(
        id=user.id, display_name=user.display_name, email=user.email,
        is_active=user.is_active, created_at=user.created_at,
        email_verified=user.email_verified_at is not None,
        admin_role=AdminRole(grant.role) if grant else None,
        memberships=[AdminMembership(family_id=f.id, family_name=f.name, role=m.role)
                     for m, f in memberships],
        linked_people=[AdminLinkedPerson(id=p.id, family_id=family_id,
                                         first_name=p.first_name, last_name=p.last_name)
                       for p, family_id in linked],
        identities=[LoginIdentityOutput(id=item.id, provider=item.provider,
            display_identifier=item.display_identifier, verified=item.verified_at is not None,
            verified_at=item.verified_at, created_at=item.created_at)
            for item in db.scalars(select(LoginIdentity).where(
                LoginIdentity.user_id == user_id, LoginIdentity.disabled_at.is_(None))).all()],
        has_profile_photo=bool(user.profile_photo_key),
    )


@router.put("/users/{user_id}/profile", response_model=AdminUser)
def edit_user_profile(
    user_id: UUID,
    body: AdminUserProfileInput,
    current: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    target = db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=404, detail="Хэрэглэгч олдсонгүй.")
    name = body.display_name.strip()
    if not name:
        raise HTTPException(status_code=422, detail="Нэр хоосон байж болохгүй.")
    if target.display_name != name:
        target.display_name = name
        db.add(AuditLog(id=uuid4(), family_id=None, actor_id=current[0].id,
                        action="admin.user_profile_edited", target_type="user", target_id=user_id))
        db.commit()
    return AdminUser(id=target.id, display_name=target.display_name, email=target.email,
                     is_active=target.is_active, created_at=target.created_at)


@router.post("/users/{user_id}/recovery", response_model=GenericEmailResponse, status_code=202)
def initiate_recovery(user_id: UUID, request: Request, background: BackgroundTasks,
                      actor: tuple[User, AdminRole] = Depends(require_operator),
                      db: Session = Depends(get_db), provider: EmailProvider = Depends(get_email_provider)):
    target = db.get(User, user_id)
    grant = db.get(AdminGrant, user_id)
    if not target:
        raise HTTPException(404, "Хэрэглэгч олдсонгүй.")
    if grant and actor[1] != AdminRole.SUPER_ADMIN:
        raise HTTPException(403, "Энэ аккаунтыг удирдах эрхгүй байна.")
    if not target.is_active or not target.email or not target.email_verified_at:
        raise HTTPException(409, "Баталгаажсан имэйлээр сэргээх боломжгүй байна.")
    if not _consume_otp_rate(db, "admin-recovery-user", str(user_id), 1):
        raise HTTPException(429, "Түр хүлээгээд дахин оролдоно уу.")
    token = _create_email_token(db, target, model=PasswordResetToken, kind="password_reset_token",
        ttl_seconds=get_settings().email_password_reset_ttl_seconds, audit_action="password_reset_requested")
    _audit_auth_event(db, actor[0].id, "admin.recovery_requested", "user", target.id)
    db.commit()
    background.add_task(send_email_safely, provider, "send_password_reset_email",
        (target.email, _email_link("password-reset", token)), getattr(request.state, "request_id", None))
    return GenericEmailResponse(message="Баталгаажсан имэйлд сэргээх холбоос илгээнэ.")


class AdminPhoneVerificationInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    verified: bool


@router.put("/users/{user_id}/phone-verification", status_code=204)
def revoke_phone_verification(user_id: UUID, body: AdminPhoneVerificationInput,
                              actor: tuple[User, AdminRole] = Depends(require_super_admin),
                              db: Session = Depends(get_db)):
    if body.verified:
        raise HTTPException(422, "Утасны эзэмшлийг Verify.MN-ээр баталгаажуулна уу.")
    target = db.get(User, user_id)
    if not target:
        raise HTTPException(404, "Хэрэглэгч олдсонгүй.")
    for identity in db.scalars(select(LoginIdentity).where(
        LoginIdentity.user_id == user_id, LoginIdentity.provider == "phone",
    )).all():
        identity.verified_at = None
    db.execute(delete(UserSession).where(UserSession.user_id == user_id))
    _audit_auth_event(db, actor[0].id, "admin.phone_verification_revoked", "user", user_id)
    db.commit()


@router.get("/audit", response_model=list[AdminAuditEvent])
def audit_events(
    limit: int = Query(default=40, ge=1, le=100),
    _: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    rows = db.execute(
        select(AuditLog, User.display_name)
        .join(User, User.id == AuditLog.actor_id)
        .order_by(AuditLog.created_at.desc(), AuditLog.id.desc()).limit(limit)
    ).all()
    return [
        AdminAuditEvent(id=log.id, action=log.action, target_type=log.target_type,
                        target_id=log.target_id, family_id=log.family_id,
                        actor_name=name, created_at=log.created_at)
        for log, name in rows
    ]


@router.put("/users/{user_id}/status", response_model=AdminUser)
def set_user_status(
    user_id: UUID,
    body: AdminUserStatusInput,
    current: tuple[User, AdminRole] = Depends(require_operator),
    db: Session = Depends(get_db),
):
    actor, role = current
    target = db.get(User, user_id)
    if target is None:
        raise HTTPException(status_code=404, detail="Хэрэглэгч олдсонгүй.")
    target_grant = db.get(AdminGrant, user_id)
    if target.id == actor.id or (target_grant and (
        target_grant.role == AdminRole.SUPER_ADMIN or role != AdminRole.SUPER_ADMIN
    )):
        raise HTTPException(status_code=403, detail="Энэ аккаунтын төлөвийг өөрчлөх эрхгүй.")
    if target.is_active != body.is_active:
        target.is_active = body.is_active
        if not body.is_active:
            db.execute(delete(UserSession).where(UserSession.user_id == user_id))
        db.add(AuditLog(id=uuid4(), family_id=None, actor_id=actor.id,
                        action="admin.user_activated" if body.is_active else "admin.user_blocked",
                        target_type="user", target_id=user_id))
        db.commit()
    return AdminUser(id=target.id, display_name=target.display_name, email=target.email,
                     is_active=target.is_active, created_at=target.created_at)


@router.get("/users/{user_id}/stories", response_model=list[AdminStory])
def user_stories(
    user_id: UUID,
    limit: int = Query(default=20, ge=1, le=50),
    offset: int = Query(default=0, ge=0),
    current: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    if db.get(User, user_id) is None:
        raise HTTPException(status_code=404, detail="Хэрэглэгч олдсонгүй.")
    rows = db.scalars(select(Story).where(Story.created_by == user_id)
                      .order_by(Story.created_at.desc(), Story.id).offset(offset).limit(limit)).all()
    db.add(AuditLog(id=uuid4(), family_id=None, actor_id=current[0].id,
                    action="admin.user_stories_viewed", target_type="user", target_id=user_id))
    db.commit()
    return [AdminStory(id=s.id, family_id=s.family_id, title=s.title, body=s.body,
                       visibility=s.visibility, created_at=s.created_at) for s in rows]


@router.put("/stories/{story_id}", response_model=AdminStory)
def edit_story(
    story_id: UUID, body: AdminStoryEdit,
    current: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    story = db.get(Story, story_id)
    if story is None:
        raise HTTPException(status_code=404, detail="Түүх олдсонгүй.")
    next_visibility = body.visibility or story.visibility
    visibility_rank = {"private": 0, "family": 1, "public": 2}
    if (visibility_rank[next_visibility] > visibility_rank[story.visibility]
            and story.created_by != current[0].id):
        raise HTTPException(status_code=409, detail="Бусдын түүхийн харагдах хүрээг зөвшөөрөлгүй өргөжүүлэхгүй.")
    from app.families import _validate_story_photos

    _validate_story_photos(db, story.family_id, current[0], body.body, next_visibility)
    story.title = body.title.strip()
    story.body = body.body.strip()
    story.visibility = next_visibility
    if not story.title or not story.body:
        raise HTTPException(status_code=422, detail="Гарчиг болон түүхийн агуулга шаардлагатай.")
    db.add(AuditLog(id=uuid4(), family_id=story.family_id, actor_id=current[0].id,
                    action="admin.story_edited", target_type="story", target_id=story.id))
    db.commit()
    return AdminStory(id=story.id, family_id=story.family_id, title=story.title,
                      body=story.body, visibility=story.visibility, created_at=story.created_at)


@router.get("/admins", response_model=list[AdminAccount])
def admins(
    _: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    rows = db.execute(
        select(User, AdminGrant.role).join(AdminGrant, AdminGrant.user_id == User.id)
        .order_by(User.created_at, User.id)
    ).all()
    return [AdminAccount(id=u.id, display_name=u.display_name, email=u.email,
                         is_active=u.is_active, created_at=u.created_at, role=role)
            for u, role in rows]


@router.put("/admins/{user_id}", response_model=AdminAccount)
def grant_admin_role(
    user_id: UUID,
    body: AdminRoleInput,
    current: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    actor = current[0]
    if user_id == actor.id or body.role == AdminRole.SUPER_ADMIN:
        raise HTTPException(status_code=403, detail="Энэ эрхийг өөрчлөх боломжгүй.")
    target = db.get(User, user_id)
    if not target or not target.is_active or not target.email_verified_at:
        raise HTTPException(status_code=404, detail="Баталгаажсан идэвхтэй хэрэглэгч олдсонгүй.")
    grant = db.get(AdminGrant, user_id)
    if grant and grant.role == AdminRole.SUPER_ADMIN:
        raise HTTPException(status_code=403, detail="Super Admin эрхийг энд өөрчлөх боломжгүй.")
    if not grant:
        grant = AdminGrant(user_id=user_id, role=body.role, granted_by=actor.id)
        db.add(grant)
    else:
        grant.role = body.role
        grant.granted_by = actor.id
        grant.updated_at = datetime.now(UTC)
    db.add(AuditLog(id=uuid4(), family_id=None, actor_id=actor.id,
                    action="admin.role_assigned", target_type="user", target_id=user_id))
    db.commit()
    return AdminAccount(id=target.id, display_name=target.display_name, email=target.email,
                        is_active=target.is_active, created_at=target.created_at, role=body.role)


@router.delete("/admins/{user_id}", status_code=204)
def revoke_admin_role(
    user_id: UUID,
    current: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    actor = current[0]
    if user_id == actor.id:
        raise HTTPException(status_code=403, detail="Өөрийн эрхийг энд цуцлах боломжгүй.")
    grant = db.get(AdminGrant, user_id)
    if not grant:
        raise HTTPException(status_code=404, detail="Админ эрх олдсонгүй.")
    if grant.role == AdminRole.SUPER_ADMIN:
        raise HTTPException(status_code=403, detail="Super Admin эрхийг энд цуцлах боломжгүй.")
    db.delete(grant)
    db.add(AuditLog(id=uuid4(), family_id=None, actor_id=actor.id,
                    action="admin.role_revoked", target_type="user", target_id=user_id))
    db.commit()


@router.delete("/users/{user_id}", status_code=204)
def delete_user_account(
    user_id: UUID,
    current: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Delete or fully detach a user account so its email can be re-registered fresh."""
    actor = current[0]
    if user_id == actor.id:
        raise HTTPException(status_code=403, detail="Өөрийн аккаунтыг устгах боломжгүй.")
    target = db.get(User, user_id)
    if not target:
        raise HTTPException(status_code=404, detail="Хэрэглэгч олдсонгүй.")
    grant = db.get(AdminGrant, user_id)
    if grant and grant.role == AdminRole.SUPER_ADMIN:
        raise HTTPException(status_code=403, detail="Super Admin аккаунтыг устгах боломжгүй.")

    from app.models import EmailVerificationToken, TreeJoinRequest, UserSession

    db.execute(delete(UserSession).where(UserSession.user_id == user_id))
    db.execute(delete(LoginIdentity).where(LoginIdentity.user_id == user_id))
    db.execute(delete(AdminGrant).where(AdminGrant.user_id == user_id))
    db.execute(delete(UserPersonLink).where(UserPersonLink.user_id == user_id))
    db.execute(delete(FamilyMember).where(FamilyMember.user_id == user_id))
    db.execute(delete(PasswordResetToken).where(PasswordResetToken.user_id == user_id))
    db.execute(delete(EmailVerificationToken).where(EmailVerificationToken.user_id == user_id))
    db.execute(delete(TreeJoinRequest).where(TreeJoinRequest.user_id == user_id))
    db.flush()

    try:
        with db.begin_nested():
            db.delete(target)
            db.flush()
    except IntegrityError:
        # User has historical FK references (e.g. created persons/audit logs):
        # detach identifiers and deactivate so the exact email can re-register fresh.
        target.email = None
        target.email_verified_at = None
        if hasattr(target, "phone"):
            target.phone = None
        if hasattr(target, "phone_verified_at"):
            target.phone_verified_at = None
        target.is_active = False
        target.display_name = "Устгасан аккаунт"

    db.add(AuditLog(id=uuid4(), family_id=None, actor_id=actor.id,
                    action="admin.user_deleted", target_type="user", target_id=user_id))
    db.commit()
    return Response(status_code=204)


@router.delete("/families/{family_id}", status_code=204)
def archive_test_family(
    family_id: UUID,
    current: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Archive a test/duplicate family workspace so it no longer appears active."""
    actor = current[0]
    family = db.get(Family, family_id)
    if not family:
        raise HTTPException(status_code=404, detail="Гэр бүл олдсонгүй.")
    family.archived_at = datetime.now(UTC)
    db.add(AuditLog(id=uuid4(), family_id=family.id, actor_id=actor.id,
                    action="admin.family_archived", target_type="family", target_id=family.id))
    db.commit()
    return Response(status_code=204)


class MergePersonsIn(BaseModel):
    primary_person_id: UUID
    duplicate_person_id: UUID


class MergePersonsOut(BaseModel):
    merged: bool = True
    primary_person_id: UUID
    duplicate_person_id: UUID
    moved_relationships: int = 0
    moved_marriages: int = 0
    moved_events: int = 0
    moved_tags: int = 0


@router.post("/families/{family_id}/persons/merge", response_model=MergePersonsOut)
def merge_duplicate_persons(
    family_id: UUID,
    body: MergePersonsIn,
    current: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Merge duplicate_person_id into primary_person_id without losing relationships or memories."""
    actor = current[0]
    if body.primary_person_id == body.duplicate_person_id:
        raise HTTPException(status_code=422, detail="Ижил хүнийг өөртэй нь нэгтгэх боломжгүй.")

    family = db.get(Family, family_id)
    if not family:
        raise HTTPException(status_code=404, detail="Гэр бүл олдсонгүй.")

    primary = db.get(Person, body.primary_person_id)
    dup = db.get(Person, body.duplicate_person_id)
    if not primary or not dup:
        raise HTTPException(status_code=404, detail="Нэгтгэх хүн олдсонгүй.")

    p_in_fam = db.scalar(
        select(FamilyPerson.id).where(FamilyPerson.family_id == family_id, FamilyPerson.person_id == primary.id)
    )
    d_in_fam = db.scalar(
        select(FamilyPerson.id).where(FamilyPerson.family_id == family_id, FamilyPerson.person_id == dup.id)
    )
    if not p_in_fam or not d_in_fam:
        raise HTTPException(status_code=404, detail="Хоёр хүн хоёулаа тухайн гэр бүлд бүртгэлтэй байх ёстой.")

    # 1. Fill missing profile fields on primary from duplicate
    for field in (
        "last_name",
        "middle_name",
        "nickname",
        "birth_date",
        "birth_date_note",
        "birth_place",
        "death_date",
        "death_place",
        "death_cause",
        "profile_photo_key",
        "profile_photo_url",
        "short_description",
    ):
        if not getattr(primary, field) and getattr(dup, field):
            setattr(primary, field, getattr(dup, field))
    if primary.gender == "unknown" and dup.gender != "unknown":
        primary.gender = dup.gender
    if primary.is_alive and not dup.is_alive and dup.death_date:
        primary.is_alive = False

    # 2. Re-point ParentChildRelationship (deduplicating & skipping self-loops)
    moved_relationships = 0
    existing_pc: set[tuple[UUID, UUID]] = {
        (p_id, c_id)
        for p_id, c_id in db.execute(select(ParentChildRelationship.parent_id, ParentChildRelationship.child_id)).all()
    }
    dup_pc_rows = db.scalars(
        select(ParentChildRelationship).where(
            or_(ParentChildRelationship.parent_id == dup.id, ParentChildRelationship.child_id == dup.id)
        )
    ).all()
    for rel in dup_pc_rows:
        new_parent = primary.id if rel.parent_id == dup.id else rel.parent_id
        new_child = primary.id if rel.child_id == dup.id else rel.child_id
        if new_parent == new_child or (new_parent, new_child) in existing_pc:
            db.delete(rel)
        else:
            rel.parent_id = new_parent
            rel.child_id = new_child
            existing_pc.add((new_parent, new_child))
            moved_relationships += 1

    # 2b. If primary now has both a real parent and an auto-generated 'Тодорхойгүй' placeholder parent,
    # detach the placeholder parent and clean it up if unused.
    db.flush()
    primary_parent_edges = db.scalars(
        select(ParentChildRelationship).where(ParentChildRelationship.child_id == primary.id)
    ).all()
    if len(primary_parent_edges) > 1:
        parent_objs = {
            p.id: p
            for p in db.scalars(
                select(Person).where(Person.id.in_([e.parent_id for e in primary_parent_edges]))
            ).all()
        }

        def _is_ph(p: Person | None) -> bool:
            return p is not None and p.first_name.strip() == "Тодорхойгүй" and not (p.last_name or "").strip()

        has_real_parent = any(not _is_ph(parent_objs.get(e.parent_id)) for e in primary_parent_edges)
        if has_real_parent:
            for edge in primary_parent_edges:
                ph = parent_objs.get(edge.parent_id)
                if _is_ph(ph) and ph is not None and family.root_person_id != ph.id:
                    db.delete(edge)
                    db.flush()
                    still_used = any((
                        db.scalar(select(ParentChildRelationship.id).where(
                            ParentChildRelationship.parent_id == ph.id
                        ).limit(1)),
                        db.scalar(select(Marriage.id).where(
                            or_(Marriage.person_1_id == ph.id, Marriage.person_2_id == ph.id),
                            Marriage.deleted_at.is_(None),
                        ).limit(1)),
                        db.scalar(select(UserPersonLink.id).where(UserPersonLink.person_id == ph.id).limit(1)),
                    ))
                    if not still_used:
                        db.execute(delete(ParentChildRelationship).where(ParentChildRelationship.child_id == ph.id))
                        db.execute(
                            delete(FamilyPerson).where(
                                FamilyPerson.family_id == family_id, FamilyPerson.person_id == ph.id
                            )
                        )

    # 3. Re-point Marriage (deduplicating & skipping self-marriage)
    moved_marriages = 0
    existing_marriages = {
        tuple(sorted((str(p1), str(p2))))
        for p1, p2 in db.execute(select(Marriage.person_1_id, Marriage.person_2_id)).all()
    }
    dup_marriages = db.scalars(
        select(Marriage).where(or_(Marriage.person_1_id == dup.id, Marriage.person_2_id == dup.id))
    ).all()
    for m in dup_marriages:
        p1 = primary.id if m.person_1_id == dup.id else m.person_1_id
        p2 = primary.id if m.person_2_id == dup.id else m.person_2_id
        pair_key = tuple(sorted((str(p1), str(p2))))
        if p1 == p2 or pair_key in existing_marriages:
            db.delete(m)
        else:
            ordered_p1, ordered_p2 = (p1, p2) if str(p1) < str(p2) else (p2, p1)
            m.person_1_id = ordered_p1
            m.person_2_id = ordered_p2
            existing_marriages.add(pair_key)
            moved_marriages += 1

    # 4. Biography merge
    primary_bio = db.scalar(select(Biography).where(Biography.person_id == primary.id))
    dup_bio = db.scalar(select(Biography).where(Biography.person_id == dup.id))
    if dup_bio:
        if primary_bio:
            if dup_bio.body and dup_bio.body.strip() and dup_bio.body.strip() not in (primary_bio.body or ""):
                primary_bio.body = ((primary_bio.body or "").strip() + "\n\n" + dup_bio.body.strip()).strip()
            db.delete(dup_bio)
        else:
            dup_bio.person_id = primary.id

    # 5. Life events
    dup_events = db.scalars(select(LifeEvent).where(LifeEvent.person_id == dup.id)).all()
    moved_events = len(dup_events)
    for ev in dup_events:
        ev.person_id = primary.id

    # 6. Tags (Memory, Photo, Story, Archive)
    def _merge_tag_rows(model_cls: object, parent_field: str) -> int:
        from typing import Any

        cls: Any = model_cls
        existing_ids = set(
            db.scalars(select(getattr(cls, parent_field)).where(cls.person_id == primary.id)).all()
        )
        moved = 0
        for row in db.scalars(select(cls).where(cls.person_id == dup.id)).all():
            pid = getattr(row, parent_field)
            if pid in existing_ids:
                db.delete(row)
            else:
                row.person_id = primary.id
                existing_ids.add(pid)
                moved += 1
        return moved

    moved_tags = (
        _merge_tag_rows(MemoryPersonTag, "memory_id")
        + _merge_tag_rows(PhotoPersonTag, "photo_id")
        + _merge_tag_rows(StoryPerson, "story_id")
        + _merge_tag_rows(ArchivePerson, "archive_id")
    )

    # 7. UserPersonLink (preserve primary's link if present; otherwise transfer dup's link)
    primary_upl = db.scalar(select(UserPersonLink).where(UserPersonLink.person_id == primary.id))
    dup_upl = db.scalar(select(UserPersonLink).where(UserPersonLink.person_id == dup.id))
    if dup_upl:
        if primary_upl:
            db.delete(dup_upl)
        else:
            dup_upl.person_id = primary.id

    # 8. Family root / featured / SharedAncestry / Lineage / ClanLinks / Requests / Guardianships
    for fam in db.scalars(select(Family).where(or_(Family.root_person_id == dup.id, Family.featured_person_id == dup.id))).all():
        if fam.root_person_id == dup.id:
            fam.root_person_id = primary.id
        if fam.featured_person_id == dup.id:
            fam.featured_person_id = primary.id

    for sa in db.scalars(select(SharedAncestry).where(SharedAncestry.root_person_id == dup.id)).all():
        sa.root_person_id = primary.id

    dup_sap = db.scalar(select(SharedAncestryPerson).where(SharedAncestryPerson.person_id == dup.id))
    if dup_sap:
        primary_sap = db.scalar(select(SharedAncestryPerson).where(SharedAncestryPerson.person_id == primary.id))
        if primary_sap:
            db.delete(dup_sap)
        else:
            dup_sap.person_id = primary.id

    existing_sar: set[tuple[UUID, UUID]] = {
        (p_id, c_id)
        for p_id, c_id in db.execute(select(SharedAncestryRelationship.parent_id, SharedAncestryRelationship.child_id)).all()
    }
    for sar in db.scalars(
        select(SharedAncestryRelationship).where(
            or_(SharedAncestryRelationship.parent_id == dup.id, SharedAncestryRelationship.child_id == dup.id)
        )
    ).all():
        np = primary.id if sar.parent_id == dup.id else sar.parent_id
        nc = primary.id if sar.child_id == dup.id else sar.child_id
        if np == nc or (np, nc) in existing_sar:
            db.delete(sar)
        else:
            sar.parent_id = np
            sar.child_id = nc
            existing_sar.add((np, nc))

    for rc in db.scalars(select(RootConnection).where(or_(RootConnection.person_id == dup.id, RootConnection.target_person_id == dup.id))).all():
        if rc.person_id == dup.id:
            rc.person_id = primary.id
        if rc.target_person_id == dup.id:
            rc.target_person_id = primary.id

    for req in db.scalars(select(SharedAncestryRequest).where(or_(SharedAncestryRequest.person_id == dup.id, SharedAncestryRequest.target_person_id == dup.id))).all():
        if req.person_id == dup.id:
            req.person_id = primary.id
        if req.target_person_id == dup.id:
            req.target_person_id = primary.id

    for fcl in db.scalars(select(FamilyClanLink).where(or_(FamilyClanLink.household_person_id == dup.id, FamilyClanLink.clan_anchor_person_id == dup.id))).all():
        if fcl.household_person_id == dup.id:
            fcl.household_person_id = primary.id
        if fcl.clan_anchor_person_id == dup.id:
            fcl.clan_anchor_person_id = primary.id

    for tjr in db.scalars(
        select(TreeJoinRequest).where(
            or_(
                TreeJoinRequest.father_person_id == dup.id,
                TreeJoinRequest.mother_person_id == dup.id,
                TreeJoinRequest.created_person_id == dup.id,
            )
        )
    ).all():
        if tjr.father_person_id == dup.id:
            tjr.father_person_id = primary.id
        if tjr.mother_person_id == dup.id:
            tjr.mother_person_id = primary.id
        if tjr.created_person_id == dup.id:
            tjr.created_person_id = primary.id

    # Clean up remaining duplicate-only association rows before deleting dup Person
    db.execute(delete(PersonLineageAssignment).where(PersonLineageAssignment.person_id == dup.id))
    db.execute(delete(PersonLinkRequest).where(PersonLinkRequest.person_id == dup.id))
    db.execute(delete(PersonGuardianship).where(PersonGuardianship.person_id == dup.id))
    db.execute(delete(FamilyTrashRecord).where(FamilyTrashRecord.person_id == dup.id))
    db.execute(delete(FamilyPerson).where(FamilyPerson.person_id == dup.id))
    db.flush()
    db.delete(dup)

    db.add(
        AuditLog(
            id=uuid4(),
            family_id=family_id,
            actor_id=actor.id,
            action="admin.person_merged",
            target_type="person",
            target_id=primary.id,
        )
    )
    db.commit()
    return MergePersonsOut(
        merged=True,
        primary_person_id=primary.id,
        duplicate_person_id=body.duplicate_person_id,
        moved_relationships=moved_relationships,
        moved_marriages=moved_marriages,
        moved_events=moved_events,
        moved_tags=moved_tags,
    )


@router.get("/families/{family_id}/export/json")
def export_family_backup_json(
    family_id: UUID,
    current: tuple[User, AdminRole] = Depends(require_super_admin),
    db: Session = Depends(get_db),
):
    """Export a complete JSON backup snapshot of a family workspace for SUPER_ADMIN."""
    actor = current[0]
    family = db.get(Family, family_id)
    if not family:
        raise HTTPException(status_code=404, detail="Гэр бүл олдсонгүй.")

    person_ids = list(
        db.scalars(select(FamilyPerson.person_id).where(FamilyPerson.family_id == family_id)).all()
    )
    persons = (
        db.scalars(select(Person).where(Person.id.in_(person_ids)).order_by(Person.created_at.asc())).all()
        if person_ids
        else []
    )
    relationships = (
        db.scalars(
            select(ParentChildRelationship).where(
                ParentChildRelationship.parent_id.in_(person_ids),
                ParentChildRelationship.child_id.in_(person_ids),
            )
        ).all()
        if person_ids
        else []
    )
    marriages = (
        db.scalars(
            select(Marriage).where(
                Marriage.person_1_id.in_(person_ids),
                Marriage.person_2_id.in_(person_ids),
            )
        ).all()
        if person_ids
        else []
    )
    biographies = (
        db.scalars(select(Biography).where(Biography.person_id.in_(person_ids))).all()
        if person_ids
        else []
    )
    life_events = (
        db.scalars(select(LifeEvent).where(LifeEvent.person_id.in_(person_ids))).all()
        if person_ids
        else []
    )
    members = db.execute(
        select(FamilyMember, User)
        .join(User, User.id == FamilyMember.user_id)
        .where(FamilyMember.family_id == family_id)
    ).all()

    db.add(
        AuditLog(
            id=uuid4(),
            family_id=family_id,
            actor_id=actor.id,
            action="admin.family_exported",
            target_type="family",
            target_id=family_id,
        )
    )
    db.commit()

    return {
        "schema_version": "1.0",
        "exported_at": datetime.now(UTC).isoformat(),
        "family": {
            "id": str(family.id),
            "name": family.name,
            "description": family.description,
            "root_person_id": str(family.root_person_id) if family.root_person_id else None,
            "created_at": family.created_at.isoformat() if family.created_at else None,
        },
        "persons": [
            {
                "id": str(p.id),
                "first_name": p.first_name,
                "last_name": p.last_name,
                "middle_name": p.middle_name,
                "nickname": p.nickname,
                "gender": p.gender,
                "birth_date": p.birth_date.isoformat() if p.birth_date else None,
                "birth_place": p.birth_place,
                "is_alive": p.is_alive,
                "death_date": p.death_date.isoformat() if p.death_date else None,
                "death_place": p.death_place,
                "short_description": p.short_description,
                "visibility": p.visibility,
                "created_at": p.created_at.isoformat() if p.created_at else None,
            }
            for p in persons
        ],
        "parent_child_relationships": [
            {
                "id": str(r.id),
                "parent_id": str(r.parent_id),
                "child_id": str(r.child_id),
                "relationship_type": r.relationship_type,
            }
            for r in relationships
        ],
        "marriages": [
            {
                "id": str(m.id),
                "person_1_id": str(m.person_1_id),
                "person_2_id": str(m.person_2_id),
                "status": m.status,
                "start_date": m.start_date.isoformat() if m.start_date else None,
                "end_date": m.end_date.isoformat() if m.end_date else None,
            }
            for m in marriages
        ],
        "biographies": [
            {"person_id": str(b.person_id), "body": b.body}
            for b in biographies
        ],
        "life_events": [
            {
                "id": str(ev.id),
                "person_id": str(ev.person_id),
                "title": ev.title,
                "description": ev.description,
                "event_date": ev.event_date.isoformat() if ev.event_date else None,
                "location": ev.location,
            }
            for ev in life_events
        ],
        "members": [
            {
                "user_id": str(u.id),
                "display_name": u.display_name,
                "email": u.email,
                "role": fm.role,
            }
            for fm, u in members
        ],
    }
