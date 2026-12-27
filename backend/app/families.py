"""Authenticated family, person and relationship APIs."""

import hashlib
import re
import secrets
from collections.abc import Sequence
from datetime import UTC, date, datetime, timedelta
from typing import Literal, cast
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, EmailStr, Field, model_validator
from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.auth import _consume_otp_rate, _normalized_ip, get_current_user
from app.config import get_settings
from app.db import get_db
from app.email import EmailDeliveryError, EmailProvider, get_email_provider
from app.identity import normalize_email
from app.models import (
    AdminGrant,
    Archive,
    ArchivePerson,
    AuditLog,
    Biography,
    Branch,
    Family,
    FamilyAdminExtendedGrant,
    FamilyAdminGrant,
    FamilyAdminWorkGrant,
    FamilyMember,
    FamilyPerson,
    FamilyTrashRecord,
    Invitation,
    LifeEvent,
    Lineage,
    LoginIdentity,
    Marriage,
    Memory,
    MemoryPersonTag,
    ParentChildRelationship,
    Person,
    PersonGuardianship,
    PersonLineageAssignment,
    PersonLinkRequest,
    Photo,
    PhotoPersonTag,
    RootConnection,
    SharedAncestry,
    SharedAncestryPerson,
    Story,
    StoryPerson,
    User,
    UserPersonLink,
)
from app.observability import request_id_context
from app.person_search import normalize_search_name
from app.privacy import (
    GUARDIAN_SCOPES,
    active_guardian_scopes,
    has_guardian_scope,
    is_minor,
    person_is_minor,
    redact_minor_profile_fields,
    require_minor_scope,
)
from app.relationships import (
    RelationshipError,
    assert_date_order,
    assert_parent_child_is_acyclic,
    canonical_pair,
    lock_ancestry_writes,
)
from app.storage import ObjectStorage, get_storage

router = APIRouter(prefix="/families", tags=["families"])
invitations_router = APIRouter(prefix="/invitations", tags=["invitations"])
lineages_router = APIRouter(prefix="/lineages", tags=["lineages"])


class FamilyCreate(BaseModel):
    name: str = Field(min_length=1, max_length=180)
    description: str | None = Field(default=None, max_length=10000)

    @model_validator(mode="after")
    def check_name(self):
        if not self.name.strip():
            raise ValueError("Гэр бүлийн нэр хоосон байж болохгүй.")
        return self


class FamilyPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=180)
    description: str | None = Field(default=None, max_length=10000)

    @model_validator(mode="after")
    def check_name(self):
        if "name" in self.model_fields_set and self.name is None:
            raise ValueError("Гэр бүлийн нэр хоосон байж болохгүй.")
        if self.name is not None and not self.name.strip():
            raise ValueError("Гэр бүлийн нэр хоосон байж болохгүй.")
        return self


class FamilyOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    name: str
    description: str | None
    created_at: datetime
    role: str


class LineageCreate(BaseModel):
    name: str = Field(min_length=1, max_length=180)
    description: str | None = Field(default=None, max_length=10000)

    @model_validator(mode="after")
    def check_name(self):
        if not self.name.strip():
            raise ValueError("Удам угсааны нэр хоосон байж болохгүй.")
        return self


class LineageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    family_id: UUID
    name: str
    description: str | None
    created_at: datetime
    updated_at: datetime


class BranchCreate(BaseModel):
    name: str = Field(min_length=1, max_length=180)
    description: str | None = Field(default=None, max_length=10000)

    @model_validator(mode="after")
    def check_name(self):
        if not self.name.strip():
            raise ValueError("Салааны нэр хоосон байж болохгүй.")
        return self


class BranchOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    lineage_id: UUID
    name: str
    description: str | None
    created_at: datetime
    updated_at: datetime


class PersonLineageAssignmentInput(BaseModel):
    lineage_id: UUID
    branch_id: UUID | None = None


class PersonLineageAssignmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    person_id: UUID
    lineage_id: UUID
    branch_id: UUID | None


class PersonCreate(BaseModel):
    first_name: str = Field(min_length=1, max_length=120)
    last_name: str = Field(default="", max_length=120)
    middle_name: str | None = Field(default=None, max_length=120)
    nickname: str | None = Field(default=None, max_length=120)
    gender: str = Field(default="unknown", pattern="^(female|male|other|unknown)$")
    birth_date: date | None = None
    birth_place: str | None = Field(default=None, max_length=240)
    is_alive: bool = True
    death_date: date | None = None
    death_place: str | None = Field(default=None, max_length=240)
    short_description: str | None = Field(default=None, max_length=1000)
    visibility: str = Field(default="family", pattern="^(private|family|public)$")

    @model_validator(mode="after")
    def check_dates(self):
        if self.first_name is not None and not self.first_name.strip():
            raise ValueError("Нэр хоосон байж болохгүй.")
        if self.birth_date and self.birth_date > datetime.now(UTC).date():
            raise ValueError("Төрсөн огноо ирээдүйд байж болохгүй.")
        if self.death_date and self.birth_date and self.death_date < self.birth_date:
            raise ValueError("Нас барсан огноо төрсөн огнооноос өмнө байж болохгүй.")
        if self.is_alive and (self.death_date or self.death_place):
            raise ValueError("Амьд хүний нас барсны мэдээллийг бөглөж болохгүй.")
        return self


class PersonPatch(PersonCreate):
    first_name: str | None = Field(default=None, min_length=1, max_length=120)  # type: ignore[assignment]  # PATCH omission is intentional.
    last_name: str | None = Field(default=None, max_length=120)  # type: ignore[assignment]  # PATCH omission is intentional.
    gender: str | None = Field(default=None, pattern="^(female|male|other|unknown)$")  # type: ignore[assignment]  # PATCH omission is intentional.
    is_alive: bool | None = None  # type: ignore[assignment]  # PATCH omission is intentional.
    visibility: str | None = Field(default=None, pattern="^(private|family|public)$")  # type: ignore[assignment]  # PATCH omission is intentional.

    @model_validator(mode="after")
    def check_dates(self):
        if self.first_name is not None and not self.first_name.strip():
            raise ValueError("Нэр хоосон байж болохгүй.")
        if self.birth_date and self.birth_date > datetime.now(UTC).date():
            raise ValueError("Төрсөн огноо ирээдүйд байж болохгүй.")
        if self.death_date and self.birth_date and self.death_date < self.birth_date:
            raise ValueError("Нас барсан огноо төрсөн огнооноос өмнө байж болохгүй.")
        if self.is_alive and self.death_date:
            raise ValueError("Амьд хүний нас барсан огноог бөглөж болохгүй.")
        return self

    @model_validator(mode="after")
    def reject_null_required_fields(self):
        for field in ("first_name", "gender", "is_alive", "visibility"):
            if field in self.model_fields_set and getattr(self, field) is None:
                raise ValueError(f"{field} талбарыг хоосон болгох боломжгүй.")
        return self


class PersonOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    first_name: str
    last_name: str
    middle_name: str | None
    nickname: str | None
    gender: str
    birth_date: date | None
    birth_place: str | None
    is_alive: bool
    death_date: date | None
    death_place: str | None
    short_description: str | None
    visibility: str
    created_by: UUID | None = None
    created_at: datetime
    updated_at: datetime


class FeaturedPersonOut(PersonOut):
    profile_photo_url: str | None = None


class ProfileRelationPersonOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    first_name: str
    last_name: str
    middle_name: str | None
    nickname: str | None
    gender: str
    birth_date: date | None
    is_alive: bool
    death_date: date | None
    profile_photo_url: str | None


class PersonProfileOut(PersonOut):
    profile_photo_url: str | None = None
    can_edit_profile: bool = False
    lineage_id: UUID | None = None
    lineage_name: str | None = None
    branch_id: UUID | None = None
    branch_name: str | None = None
    parents: list[ProfileRelationPersonOut] = Field(default_factory=list)
    children: list[ProfileRelationPersonOut] = Field(default_factory=list)
    spouses: list[ProfileRelationPersonOut] = Field(default_factory=list)


class PersonSearchItem(BaseModel):
    id: UUID
    name: str
    birth_year: int | None
    family_name: str | None = None
    branch_name: str | None = None


class PersonSearchPage(BaseModel):
    items: list[PersonSearchItem]
    page: int
    page_size: int
    total: int
    has_next: bool


class PersonDirectoryItem(BaseModel):
    id: UUID
    first_name: str
    last_name: str
    middle_name: str | None
    nickname: str | None
    gender: str
    birth_date: date | None
    birth_place: str | None
    is_alive: bool
    death_date: date | None
    death_place: str | None
    profile_photo_url: str | None = None
    short_description: str | None
    visibility: str
    created_by: UUID | None = None
    created_at: datetime
    updated_at: datetime
    lineage_id: UUID | None
    lineage_name: str | None
    branch_id: UUID | None
    branch_name: str | None


class PersonDirectoryPage(BaseModel):
    items: list[PersonDirectoryItem]
    page: int
    page_size: int
    total: int
    has_next: bool


class TreePersonOut(BaseModel):
    id: UUID
    first_name: str
    last_name: str
    middle_name: str | None
    birth_date: date | None
    is_alive: bool
    death_date: date | None
    gender: str = "unknown"
    profile_photo_url: str | None = None
    lineage_id: UUID | None = None
    lineage_name: str | None = None
    branch_id: UUID | None = None
    branch_name: str | None = None


class TreeParentChildOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    parent_id: UUID
    child_id: UUID
    relationship_type: str


class TreeOut(BaseModel):
    root_person_id: UUID | None
    lineage_root_person_id: UUID | None = None
    linked_person_id: UUID | None = None
    persons: list[TreePersonOut]
    parent_child_relationships: list[TreeParentChildOut]
    marriages: list["MarriageOut"]
    meta: dict[str, int | bool]


class FamilyRootInput(BaseModel):
    person_id: UUID


class FamilyRootOut(BaseModel):
    person_id: UUID | None


class PersonLinkRequestOut(BaseModel):
    id: UUID
    person_id: UUID
    user_id: UUID
    user_name: str
    person_name: str
    status: str
    created_at: datetime


class GuardianshipCreate(BaseModel):
    guardian_user_id: UUID
    scopes: list[str] = Field(min_length=1, max_length=6)
    expires_at: datetime | None = None

    @model_validator(mode="after")
    def validate_grant(self):
        if len(set(self.scopes)) != len(self.scopes):
            raise ValueError("Ижил эрхийг давхар оруулах боломжгүй.")
        if not set(self.scopes).issubset(GUARDIAN_SCOPES):
            raise ValueError("Guardian эрхийн төрөл буруу байна.")
        if self.expires_at is not None:
            if self.expires_at.tzinfo is None:
                raise ValueError("Дуусах хугацаанд цагийн бүс шаардлагатай.")
            if self.expires_at <= datetime.now(UTC):
                raise ValueError("Дуусах хугацаа ирээдүйд байх ёстой.")
        return self


class GuardianshipOut(BaseModel):
    id: UUID
    guardian_user_id: UUID
    guardian_display_name: str
    scope: str
    status: str
    active: bool
    expires_at: datetime | None


class ParentChildCreate(BaseModel):
    parent_id: UUID
    child_id: UUID
    relationship_type: str = Field(default="biological", pattern="^(biological|adoptive|step)$")


class ParentChildPatch(BaseModel):
    relationship_type: str = Field(pattern="^(biological|adoptive|step)$")


class MarriageCreate(BaseModel):
    person_1_id: UUID
    person_2_id: UUID
    status: str = Field(default="married", pattern="^(married|divorced|widowed)$")
    start_date: date | None = None
    end_date: date | None = None
    location: str | None = Field(default=None, max_length=240)
    description: str | None = Field(default=None, max_length=10000)

    @model_validator(mode="after")
    def valid_dates(self):
        assert_date_order(self.start_date, self.end_date)
        if self.status == "married" and self.end_date is not None:
            raise ValueError("Идэвхтэй гэрлэлтийн дууссан огноо байх ёсгүй.")
        return self


class MarriagePatch(BaseModel):
    status: str | None = Field(default=None, pattern="^(married|divorced|widowed)$")
    start_date: date | None = None
    end_date: date | None = None
    location: str | None = Field(default=None, max_length=240)
    description: str | None = Field(default=None, max_length=10000)

    @model_validator(mode="after")
    def validate_update(self):
        if not self.model_fields_set:
            raise ValueError("Өөрчлөх мэдээллээ оруулна уу.")
        assert_date_order(self.start_date, self.end_date)
        return self


class MarriageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    person_1_id: UUID
    person_2_id: UUID
    status: str
    start_date: date | None
    end_date: date | None
    location: str | None
    description: str | None
    created_at: datetime


def _marriage_person_access(db: Session, family_id: UUID, marriage: Marriage, user: User):
    people = [
        _person_in_family(db, family_id, marriage.person_1_id),
        _person_in_family(db, family_id, marriage.person_2_id),
    ]
    for person in people:
        _assert_person_visible(db, person, user)
    minor_ids = [person.id for person in people if person_is_minor(person)]
    if minor_ids:
        scopes = active_guardian_scopes(db, user.id, family_id, minor_ids)
        if any("view_profile" not in scopes.get(person_id, set()) for person_id in minor_ids):
            raise HTTPException(status_code=404, detail="Гэрлэлтийн мэдээлэл олдсонгүй.")
    return people


def _marriage_order():
    # NULL dates sort last, followed by stable insertion order for ties.
    return (
        Marriage.start_date.is_(None),
        Marriage.start_date,
        Marriage.created_at,
        Marriage.id,
    )


def _escape_like_prefix(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


class MemberOut(BaseModel):
    user_id: UUID
    display_name: str
    role: str
    person_id: UUID | None = None


class InvitationCreate(BaseModel):
    email: EmailStr
    role: str = Field(pattern="^(editor|member)$")


class InvitationOut(BaseModel):
    id: UUID
    email: str
    role: str
    expires_at: datetime
    created_at: datetime
    status: str = "pending"


class InvitationAccept(BaseModel):
    token: str = Field(min_length=32, max_length=128)


class BiographyInput(BaseModel):
    content: str = Field(max_length=50000)


class LifeEventInput(BaseModel):
    event_type: str = Field(
        pattern="^(birth|school|work|marriage|divorce|move|child_birth|death|other)$"
    )
    title: str = Field(min_length=1, max_length=180)
    event_date: date | None = None
    date_note: str | None = Field(default=None, max_length=80)
    location: str | None = Field(default=None, max_length=240)
    description: str | None = Field(default=None, max_length=10000)

    @model_validator(mode="after")
    def check_title(self):
        if not self.title.strip():
            raise ValueError("Үйл явдлын гарчиг хоосон байж болохгүй.")
        return self


class MemoryInput(BaseModel):
    title: str = Field(min_length=1, max_length=180)
    description: str | None = Field(default=None, max_length=20000)
    memory_date: date | None = None
    visibility: str = Field(default="family", pattern="^(private|family|public)$")
    person_ids: list[UUID] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def check_title(self):
        if not self.title.strip():
            raise ValueError("Дурсамжийн гарчиг хоосон байж болохгүй.")
        return self


class ArchiveInput(BaseModel):
    title: str = Field(min_length=1, max_length=180)
    description: str | None = Field(default=None, max_length=20000)
    document_date: date | None = None
    place: str | None = Field(default=None, max_length=240)
    visibility: str = Field(default="family", pattern="^(private|family|public)$")
    person_ids: list[UUID] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def validate_content(self):
        if not self.title.strip():
            raise ValueError("Архивийн гарчиг хоосон байж болохгүй.")
        if len(set(self.person_ids)) != len(self.person_ids):
            raise ValueError("Холбоотой хүмүүс давхардаж болохгүй.")
        return self


class ArchivePersonOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    first_name: str
    last_name: str
    middle_name: str | None


class ArchiveListItem(BaseModel):
    media_type: str = "text"
    id: UUID
    title: str
    description: str | None
    document_date: date | None
    place: str | None
    visibility: str
    author_id: UUID
    author_name: str
    related_people_count: int
    created_at: datetime
    updated_at: datetime


class ArchiveListPage(BaseModel):
    items: list[ArchiveListItem]
    page: int
    page_size: int
    total: int
    has_next: bool


class ArchiveOut(ArchiveListItem):
    related_people: list[ArchivePersonOut] = Field(default_factory=list)


class StoryInput(BaseModel):
    title: str = Field(min_length=1, max_length=180)
    body: str = Field(min_length=1, max_length=100000)
    event_date: date | None = None
    place: str | None = Field(default=None, max_length=240)
    visibility: str = Field(default="family", pattern="^(private|family|public)$")
    person_ids: list[UUID] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def validate_content(self):
        if not self.title.strip():
            raise ValueError("Түүхийн гарчиг хоосон байж болохгүй.")
        if not self.body.strip():
            raise ValueError("Түүхийн агуулга хоосон байж болохгүй.")
        if len(set(self.person_ids)) != len(self.person_ids):
            raise ValueError("Холбоотой хүмүүс давхардаж болохгүй.")
        return self


class StoryPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=180)
    body: str | None = Field(default=None, min_length=1, max_length=100000)
    event_date: date | None = None
    place: str | None = Field(default=None, max_length=240)
    visibility: str | None = Field(default=None, pattern="^(private|family|public)$")
    person_ids: list[UUID] | None = Field(default=None, max_length=100)

    @model_validator(mode="after")
    def validate_content(self):
        if self.title is not None and not self.title.strip():
            raise ValueError("Түүхийн гарчиг хоосон байж болохгүй.")
        if self.body is not None and not self.body.strip():
            raise ValueError("Түүхийн агуулга хоосон байж болохгүй.")
        if self.person_ids is not None and len(set(self.person_ids)) != len(self.person_ids):
            raise ValueError("Холбоотой хүмүүс давхардаж болохгүй.")
        return self


class StoryPersonOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    first_name: str
    last_name: str
    middle_name: str | None


class StoryListItem(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    title: str
    excerpt: str
    event_date: date | None
    place: str | None
    visibility: str
    author_id: UUID
    author_name: str
    related_people_count: int
    created_at: datetime
    updated_at: datetime


class StoryListPage(BaseModel):
    items: list[StoryListItem]
    page: int
    page_size: int
    total: int
    has_next: bool


class StoryOut(StoryListItem):
    body: str
    related_people: list[StoryPersonOut] = Field(default_factory=list)


_STORY_PHOTO_TOKEN = re.compile(
    r"\[\[photo:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?:\|([^\]\n]{0,180}))?\]\]"
)


def _validate_story_photos(
    db: Session, family_id: UUID, user: User, content: str, visibility: str,
) -> None:
    """Story images reuse access-controlled Memory photos, never arbitrary URLs."""
    from app.heritage_links import validate_content_links
    validate_content_links(db, family_id, user, content)
    matches = list(_STORY_PHOTO_TOKEN.finditer(content))
    if len(matches) != content.count("[[photo:") or len(matches) > 24:
        raise HTTPException(status_code=422, detail="Түүхийн зургийн холбоос буруу эсвэл хэт олон байна.")
    if not matches:
        return
    # Imported here because the photo routes depend on family visibility helpers.
    from app.community import _public_photo
    from app.memory_photos import _require_photo_scope, _visible_memory

    for match in matches:
        try:
            photo_id = UUID(match.group(1))
        except ValueError as error:
            raise HTTPException(status_code=422, detail="Түүхийн зургийн холбоос буруу байна.") from error
        photo = db.scalar(select(Photo).where(
            Photo.id == photo_id, Photo.family_id == family_id,
            Photo.storage_status == "ready",
        ))
        if photo is None or photo.memory_id is None:
            raise HTTPException(status_code=422, detail="Түүхийн зураг олдсонгүй.")
        memory = db.get(Memory, photo.memory_id)
        if memory is None or memory.family_id != family_id:
            raise HTTPException(status_code=422, detail="Түүхийн зураг олдсонгүй.")
        if memory.visibility == "private" and (visibility != "private" or memory.created_by != user.id):
            raise HTTPException(status_code=422, detail="Хувийн дурсамжийн зургийг энэ түүхэд оруулах боломжгүй.")
        _visible_memory(db, family_id, memory.id, user)
        _require_photo_scope(db, family_id, user, photo, "manage_media")
        if visibility == "public" and _public_photo(db, photo.id) is None:
            raise HTTPException(status_code=422, detail="Нийтийн түүхэнд зөвхөн нийтэд зөвшөөрсөн насанд хүрсэн хүний зураг оруулна.")


def _member(db: Session, family_id: UUID, user: User, roles: set[str] | None = None):
    row = db.execute(
        select(FamilyMember, Family)
        .outerjoin(Family, Family.id == FamilyMember.family_id)
        .where(
            FamilyMember.family_id == family_id,
            FamilyMember.user_id == user.id,
        )
    ).first()
    if row is None:
        raise HTTPException(status_code=403, detail="Энэ гэр бүлийн мэдээллийг харах эрхгүй.")
    member, family = row
    if roles and member.role not in roles:
        raise HTTPException(status_code=403, detail="Энэ үйлдлийг хийх эрхгүй.")
    if family is None or family.archived_at is not None:
        raise HTTPException(status_code=404, detail="Гэр бүл олдсонгүй.")
    return member, family


WORK_ADMIN_SCOPES = frozenset({"manage_people", "manage_content"})
EXTENDED_ADMIN_SCOPES = frozenset({"manage_members"})
ADMIN_SCOPES = frozenset({"view_audit", "manage_trash", "manage_settings"}) | EXTENDED_ADMIN_SCOPES | WORK_ADMIN_SCOPES


def _safe_has_grant_scope(
    db: Session,
    grant_model: type[FamilyAdminGrant] | type[FamilyAdminExtendedGrant] | type[FamilyAdminWorkGrant],
    member_id: UUID,
    scope: str,
) -> bool:
    """Query a grant table inside a savepoint so unmigrated/unprivileged tables degrade safely."""
    try:
        with db.begin_nested():
            return db.scalar(select(grant_model.id).where(
                grant_model.member_id == member_id, grant_model.scope == scope
            )) is not None
    except SQLAlchemyError:
        return False


def _safe_list_member_scopes(db: Session, member_id: UUID) -> list[str]:
    """List all delegated admin scopes for a member without failing if a grant table is unavailable."""
    scopes: set[str] = set()
    for model in (FamilyAdminGrant, FamilyAdminExtendedGrant, FamilyAdminWorkGrant):
        try:
            with db.begin_nested():
                rows = db.scalars(select(model.scope).where(model.member_id == member_id)).all()
            scopes.update(rows)
        except SQLAlchemyError:
            continue
    return sorted(scopes)


def _require_admin_scope(db: Session, family_id: UUID, user: User, scope: str) -> FamilyMember:
    if scope not in ADMIN_SCOPES:
        raise ValueError("Unknown admin scope")
    member, _ = _member(db, family_id, user)
    grant_model = (FamilyAdminWorkGrant if scope in WORK_ADMIN_SCOPES else
                   FamilyAdminExtendedGrant if scope in EXTENDED_ADMIN_SCOPES else FamilyAdminGrant)
    if member.role != "owner" and not _safe_has_grant_scope(db, grant_model, member.id, scope):
        raise HTTPException(status_code=403, detail="Энэ үйлдлийг хийх эрхгүй.")
    return member


def _require_work_scope(db: Session, family_id: UUID, user: User, scope: str) -> FamilyMember:
    """Preserve existing editor rights; serialize delegated mutations with grant revocation."""
    if scope not in WORK_ADMIN_SCOPES:
        raise ValueError("Unknown work scope")
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    member, _ = _member(db, family_id, user)
    if member.role not in {"owner", "editor"}:
        _require_admin_scope(db, family_id, user, scope)
    return member


def _can_manage_content(db: Session, member: FamilyMember, user: User, creator_id: UUID) -> bool:
    if member.role in {"owner", "editor"} or creator_id == user.id:
        return True
    return _safe_has_grant_scope(db, FamilyAdminWorkGrant, member.id, "manage_content")


def _lineage_in_member_family(db: Session, lineage_id: UUID, user: User) -> Lineage:
    lineage = db.scalar(
        select(Lineage)
        .join(FamilyMember, FamilyMember.family_id == Lineage.family_id)
        .join(Family, Family.id == Lineage.family_id)
        .where(
            Lineage.id == lineage_id,
            FamilyMember.user_id == user.id,
            Family.archived_at.is_(None),
        )
    )
    if lineage is None:
        raise HTTPException(status_code=404, detail="Удам угсаа олдсонгүй.")
    return lineage


def _person_in_family(db: Session, family_id: UUID, person_id: UUID) -> Person:
    person = db.scalar(
        select(Person)
        .join(FamilyPerson, FamilyPerson.person_id == Person.id)
        .where(FamilyPerson.family_id == family_id, Person.id == person_id)
    )
    if person is None:
        raise HTTPException(status_code=404, detail="Хүн олдсонгүй.")
    return person


def _assert_person_visible(db: Session, person: Person, user: User) -> None:
    if person.visibility == "private":
        if person.created_by == user.id:
            return
        if user.__dict__.get("_has_cached_person_id"):
            if user.__dict__.get("_cached_person_id") == person.id:
                return
            raise HTTPException(status_code=404, detail="Хүн олдсонгүй.")
        linked_to_user = db.scalar(
            select(UserPersonLink.id).where(
                UserPersonLink.user_id == user.id, UserPersonLink.person_id == person.id
            )
        )
        if linked_to_user is None:
            raise HTTPException(status_code=404, detail="Хүн олдсонгүй.")


def _person_output(db: Session, family_id: UUID, person: Person, user: User) -> PersonOut:
    scopes = active_guardian_scopes(db, user.id, family_id, [person.id]).get(person.id, set())
    result = PersonOut.model_validate(person)
    redactions = redact_minor_profile_fields(person, scopes)
    return result.model_copy(update=redactions) if redactions else result


def _require_minor_scope(
    db: Session, family_id: UUID, person: Person, user: User, scope: str
) -> bool:
    return require_minor_scope(db, user.id, family_id, person, scope)


def _assert_memory_minor_scopes(
    db: Session, family_id: UUID, user: User, person_ids: Sequence[UUID]
) -> None:
    for person_id in set(person_ids):
        person = _person_in_family(db, family_id, person_id)
        _assert_person_visible(db, person, user)
        _require_minor_scope(db, family_id, person, user, "manage_memories")


def _memory_visible_to_member(
    db: Session, family_id: UUID, user: User, memory_ids: list[UUID]
) -> set[UUID]:
    """Keep list text/counts behind the same tagged-person boundary as detail."""
    if not memory_ids:
        return set()
    tagged = db.execute(
        select(MemoryPersonTag.memory_id, Person.id, Person.birth_date,
               Person.visibility, Person.created_by, FamilyPerson.id)
        .join(Person, Person.id == MemoryPersonTag.person_id)
        .outerjoin(FamilyPerson, (FamilyPerson.person_id == Person.id) &
                   (FamilyPerson.family_id == family_id))
        .where(MemoryPersonTag.memory_id.in_(memory_ids))
    ).all()
    person_ids = [person_id for _, person_id, _, _, _, association_id in tagged if association_id]
    scopes = active_guardian_scopes(db, user.id, family_id, person_ids)
    own_link = db.scalar(select(UserPersonLink.person_id).where(UserPersonLink.user_id == user.id))
    visible = set(memory_ids)
    for memory_id, person_id, birth_date, visibility, created_by, association_id in tagged:
        if (association_id is None
            or (visibility == "private" and created_by != user.id and person_id != own_link)
            or (is_minor(birth_date) is True and "manage_memories" not in scopes.get(person_id, set()))):
            visible.discard(memory_id)
    return visible


def _commit(db: Session, message: str):
    try:
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(status_code=409, detail=message) from error


def _audit(
    db: Session,
    user: User,
    family_id: UUID | None,
    action: str,
    target_type: str,
    target_id: UUID | None,
) -> None:
    db.add(
        AuditLog(
            actor_id=user.id,
            family_id=family_id,
            action=action,
            target_type=target_type,
            target_id=target_id,
            request_id=request_id_context.get(),
        )
    )


def _is_placeholder_person(person: Person) -> bool:
    return person.first_name.strip() == "Тодорхойгүй" and not (person.last_name or "").strip()


def _can_edit_person(db: Session, family_id: UUID, person: Person, user: User) -> bool:
    member, _ = _member(db, family_id, user)
    if member.role in {"owner", "editor"} or person.created_by == user.id:
        return True
    if _is_placeholder_person(person) and not person_is_minor(person):
        return True
    return (
        db.scalar(
            select(UserPersonLink.id).where(
                UserPersonLink.user_id == user.id, UserPersonLink.person_id == person.id
            )
        )
        is not None
    )


@router.post("", response_model=FamilyOut, status_code=201)
def create_family(
    body: FamilyCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    family = Family(name=body.name.strip(), description=body.description, created_by=user.id)
    db.add(family)
    db.flush()
    member = FamilyMember(family_id=family.id, user_id=user.id, role="owner")
    db.add(member)
    db.flush()
    _audit(db, user, family.id, "family.created", "family", family.id)
    db.commit()
    db.refresh(family)
    return FamilyOut(
        id=family.id,
        name=family.name,
        description=family.description,
        created_at=family.created_at,
        role=member.role,
    )


@router.get("", response_model=list[FamilyOut])
def list_families(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.execute(
        select(Family, FamilyMember.role)
        .join(FamilyMember, FamilyMember.family_id == Family.id)
        .where(FamilyMember.user_id == user.id, Family.archived_at.is_(None))
        .order_by(Family.created_at)
    ).all()
    return [
        FamilyOut(
            id=f.id, name=f.name, description=f.description, created_at=f.created_at, role=role
        )
        for f, role in rows
    ]


@router.get("/{family_id}", response_model=FamilyOut)
def get_family(
    family_id: UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    member, family = _member(db, family_id, user)
    return FamilyOut(
        id=family.id,
        name=family.name,
        description=family.description,
        created_at=family.created_at,
        role=member.role,
    )


@router.patch("/{family_id}", response_model=FamilyOut)
def update_family(
    family_id: UUID,
    body: FamilyPatch,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    # Share the family lock with grant updates so a completed revocation is
    # observed before a delegated mutation is authorized.
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    member, family = _member(db, family_id, user)
    if member.role not in {"owner", "editor"}:
        _require_admin_scope(db, family_id, user, "manage_settings")
    for key, value in body.model_dump(exclude_unset=True).items():
        setattr(family, key, value.strip() if key == "name" and value else value)
    _audit(db, user, family_id, "family.updated", "family", family.id)
    db.commit()
    db.refresh(family)
    return FamilyOut(
        id=family.id,
        name=family.name,
        description=family.description,
        created_at=family.created_at,
        role=member.role,
    )


@router.delete("/{family_id}", status_code=204)
def archive_family(
    family_id: UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    _, family = _member(db, family_id, user, {"owner"})
    shared_root_id = db.scalar(select(SharedAncestry.root_person_id).where(SharedAncestry.id == 1))
    has_shared_root = bool(shared_root_id and db.scalar(select(FamilyPerson.id).where(
        FamilyPerson.family_id == family_id, FamilyPerson.person_id == shared_root_id)))
    shared_people = db.scalar(select(SharedAncestryPerson.person_id).where(
        SharedAncestryPerson.family_id == family_id).limit(1))
    active_connection = db.scalar(select(RootConnection.family_id).where(
        RootConnection.family_id == family_id, RootConnection.status.in_(("pending", "approved"))))
    if has_shared_root or shared_people or active_connection:
        raise HTTPException(status_code=409, detail="Үндсэн модтой холбоотой гэр бүлийг эхлээд шалгаж цэгцэлнэ үү.")
    family.archived_at = datetime.now(UTC)
    _audit(db, user, family_id, "family.archived", "family", family.id)
    db.commit()
    return Response(status_code=204)


@router.get("/{family_id}/members", response_model=list[MemberOut])
def list_members(
    family_id: UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    _member(db, family_id, user)
    rows = db.execute(
        select(User.id, User.display_name, FamilyMember.role, Person)
        .join(FamilyMember, FamilyMember.user_id == User.id)
        .outerjoin(UserPersonLink, UserPersonLink.user_id == User.id)
        .outerjoin(FamilyPerson, and_(FamilyPerson.person_id == UserPersonLink.person_id,
                                    FamilyPerson.family_id == family_id))
        .outerjoin(Person, Person.id == FamilyPerson.person_id)
        .where(FamilyMember.family_id == family_id)
    ).all()
    members = []
    for user_id, display_name, role, person in rows:
        person_id = None
        if person is not None and (user_id == user.id or (
            not person_is_minor(person)
            and (person.visibility != "private" or person.created_by == user.id)
        )):
            person_id = person.id
        members.append(MemberOut(user_id=user_id, display_name=display_name, role=role,
                                 person_id=person_id))
    return members


class MemberRoleUpdate(BaseModel):
    role: str = Field(pattern="^(editor|member)$")


@router.patch("/{family_id}/members/{target_user_id}", response_model=MemberOut)
def update_member_role(
    family_id: UUID,
    target_user_id: UUID,
    body: MemberRoleUpdate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user, {"owner"})
    if target_user_id == user.id:
        raise HTTPException(status_code=400, detail="Өөрийн эзэмшигчийн эрхийг эндээс өөрчлөх боломжгүй.")
    target_member = db.scalar(
        select(FamilyMember).where(
            FamilyMember.family_id == family_id,
            FamilyMember.user_id == target_user_id,
        )
    )
    if target_member is None:
        raise HTTPException(status_code=404, detail="Гэр бүлийн гишүүн олдсонгүй.")
    if target_member.role == "owner":
        raise HTTPException(status_code=403, detail="Эзэмшигчийн эрхийг бууруулах боломжгүй.")
    target_member.role = body.role
    _audit(db, user, family_id, "member.role_updated", "user", target_user_id)
    db.commit()
    target_user = db.get(User, target_user_id)
    person_id = db.scalar(
        select(UserPersonLink.person_id)
        .join(FamilyPerson, and_(
            FamilyPerson.person_id == UserPersonLink.person_id,
            FamilyPerson.family_id == family_id,
        ))
        .where(UserPersonLink.user_id == target_user_id)
    )
    return MemberOut(
        user_id=target_user_id,
        display_name=target_user.display_name if target_user else "Нэргүй хэрэглэгч",
        role=target_member.role,
        person_id=person_id,
    )


@router.get("/{family_id}/lineages", response_model=list[LineageOut])
def list_lineages(
    family_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    lineages = db.scalars(
        select(Lineage)
        .where(Lineage.family_id == family_id)
        .order_by(Lineage.name, Lineage.created_at, Lineage.id)
    ).all()
    return list(lineages)


@router.post("/{family_id}/lineages", response_model=LineageOut, status_code=201)
def create_lineage(
    family_id: UUID,
    body: LineageCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _require_work_scope(db, family_id, user, "manage_people")
    lineage = Lineage(
        family_id=family_id,
        name=body.name.strip(),
        description=body.description,
    )
    db.add(lineage)
    try:
        db.flush()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Энэ гэр бүлд ижил нэртэй удам угсаа аль хэдийн бүртгэгдсэн байна.",
        ) from error
    _audit(db, user, family_id, "lineage.created", "lineage", lineage.id)
    _commit(db, "Удам угсааг хадгалах үед зөрчил гарлаа.")
    db.refresh(lineage)
    return lineage


@lineages_router.get("/{lineage_id}/branches", response_model=list[BranchOut])
def list_branches(
    lineage_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    lineage = _lineage_in_member_family(db, lineage_id, user)
    branches = db.scalars(
        select(Branch)
        .where(Branch.lineage_id == lineage.id)
        .order_by(Branch.name, Branch.created_at, Branch.id)
    ).all()
    return list(branches)


@lineages_router.post("/{lineage_id}/branches", response_model=BranchOut, status_code=201)
def create_branch(
    lineage_id: UUID,
    body: BranchCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    lineage = _lineage_in_member_family(db, lineage_id, user)
    _require_work_scope(db, lineage.family_id, user, "manage_people")
    branch = Branch(
        lineage_id=lineage.id,
        name=body.name.strip(),
        description=body.description,
    )
    db.add(branch)
    try:
        db.flush()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Энэ удам угсаанд ижил нэртэй салаа аль хэдийн бүртгэгдсэн байна.",
        ) from error
    _audit(db, user, lineage.family_id, "branch.created", "branch", branch.id)
    _commit(db, "Салааг хадгалах үед зөрчил гарлаа.")
    db.refresh(branch)
    return branch



@router.get(
    "/{family_id}/persons/{person_id}/lineage-assignment",
    response_model=PersonLineageAssignmentOut,
)
def get_person_lineage_assignment(
    family_id: UUID,
    person_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    assignment = db.scalar(
        select(PersonLineageAssignment).where(PersonLineageAssignment.person_id == person.id)
    )
    if assignment is None:
        raise HTTPException(status_code=404, detail="Удам угсааны assignment олдсонгүй.")
    return PersonLineageAssignmentOut(
        person_id=assignment.person_id,
        lineage_id=assignment.lineage_id,
        branch_id=assignment.branch_id,
    )


@router.put(
    "/{family_id}/persons/{person_id}/lineage-assignment",
    response_model=PersonLineageAssignmentOut,
)
def upsert_person_lineage_assignment(
    family_id: UUID,
    person_id: UUID,
    body: PersonLineageAssignmentInput,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    member = _require_work_scope(db, family_id, user, "manage_people")
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    if member.role not in {"owner", "editor"}:
        _require_minor_scope(db, family_id, person, user, "edit_profile")

    lineage = db.scalar(
        select(Lineage).where(
            Lineage.id == body.lineage_id,
            Lineage.family_id == family_id,
        )
    )
    if lineage is None:
        raise HTTPException(status_code=404, detail="Удам угсаа олдсонгүй.")

    if body.branch_id is not None:
        branch = db.scalar(
            select(Branch).where(
                Branch.id == body.branch_id,
                Branch.lineage_id == lineage.id,
            )
        )
        if branch is None:
            raise HTTPException(status_code=404, detail="Салаа олдсонгүй.")

    assignment = db.scalar(
        select(PersonLineageAssignment).where(
            PersonLineageAssignment.person_id == person.id
        )
    )
    action = (
        "person.lineage_assignment.updated"
        if assignment is not None
        else "person.lineage_assignment.created"
    )
    if assignment is None:
        assignment = PersonLineageAssignment(
            person_id=person.id,
            lineage_id=lineage.id,
            branch_id=body.branch_id,
        )
        db.add(assignment)
    else:
        assignment.lineage_id = lineage.id
        assignment.branch_id = body.branch_id
        assignment.updated_at = datetime.now(UTC)

    try:
        db.flush()
        _audit(db, user, family_id, action, "person", person.id)
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Хүний удам угсааны assignment давхар үүссэн байна.",
        ) from error

    db.refresh(assignment)
    return PersonLineageAssignmentOut(
        person_id=assignment.person_id,
        lineage_id=assignment.lineage_id,
        branch_id=assignment.branch_id,
    )


@router.delete(
    "/{family_id}/persons/{person_id}/lineage-assignment",
    status_code=204,
)
def delete_person_lineage_assignment(
    family_id: UUID,
    person_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    member = _require_work_scope(db, family_id, user, "manage_people")
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    if member.role not in {"owner", "editor"}:
        _require_minor_scope(db, family_id, person, user, "edit_profile")
    assignment = db.scalar(
        select(PersonLineageAssignment).where(PersonLineageAssignment.person_id == person.id)
    )
    if assignment is None:
        raise HTTPException(status_code=404, detail="Удам угсааны assignment олдсонгүй.")

    _audit(db, user, family_id, "person.lineage_assignment.deleted", "person", person.id)
    db.delete(assignment)
    db.commit()
    return Response(status_code=204)


@router.post("/{family_id}/persons", response_model=PersonOut, status_code=201)
def create_person(
    family_id: UUID,
    body: PersonCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _require_work_scope(db, family_id, user, "manage_people")
    data = body.model_dump()
    data["first_name"] = body.first_name.strip()
    data["last_name"] = body.last_name.strip()
    data["search_first_name"] = normalize_search_name(body.first_name)
    data["search_last_name"] = normalize_search_name(body.last_name)
    data["search_middle_name"] = normalize_search_name(body.middle_name)
    person = Person(**data, created_by=user.id)
    db.add(person)
    db.flush()
    db.add(FamilyPerson(family_id=family_id, person_id=person.id, added_by=user.id))
    db.flush()
    _audit(db, user, family_id, "person.created", "person", person.id)
    db.commit()
    db.refresh(person)
    return _person_output(db, family_id, person, user)


@router.get("/{family_id}/persons", response_model=list[PersonOut])
def list_persons(
    family_id: UUID,
    q: str | None = None,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    query = (
        select(Person)
        .join(FamilyPerson, FamilyPerson.person_id == Person.id)
        .where(FamilyPerson.family_id == family_id)
    )
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        query = query.where(
            or_(
                Person.first_name.ilike(pattern),
                Person.last_name.ilike(pattern),
                Person.middle_name.ilike(pattern),
            )
        )
    own_link = db.scalar(select(UserPersonLink.person_id).where(UserPersonLink.user_id == user.id))
    query = query.where(
        or_(Person.visibility != "private", Person.created_by == user.id, Person.id == own_link)
    )
    persons = list(db.scalars(query.order_by(Person.last_name, Person.first_name)).all())
    scopes = active_guardian_scopes(db, user.id, family_id, [person.id for person in persons])
    return [
        PersonOut.model_validate(person).model_copy(
            update=redact_minor_profile_fields(person, scopes.get(person.id, set()))
        )
        for person in persons
    ]


@router.get("/{family_id}/people", response_model=PersonDirectoryPage)
def list_people_directory(
    family_id: UUID,
    q: str | None = Query(default=None, max_length=100, description="Хүний нэрээр хайх үг."),
    page: int = Query(default=1, ge=1, description="1-ээс эхлэх үр дүнгийн хуудас."),
    page_size: int = Query(default=24, ge=1, le=100, description="Нэг хуудсанд 1–100 хүн."),
    lineage_id: UUID | None = Query(default=None, description="Тодорхой удам угсаагаар шүүх."),
    branch_id: UUID | None = Query(default=None, description="Тодорхой салаагаар шүүх."),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return a paginated, family-scoped People Directory without loading the genealogy graph."""
    _member(db, family_id, user)

    own_link = db.scalar(select(UserPersonLink.person_id).where(UserPersonLink.user_id == user.id))
    conditions = [
        FamilyPerson.family_id == family_id,
        or_(Person.visibility != "private", Person.created_by == user.id, Person.id == own_link),
    ]

    if q and q.strip():
        tokens = normalize_search_name(q).split()
        for token in tokens:
            prefix = f"{_escape_like_prefix(token)}%"
            conditions.append(
                or_(
                    Person.search_first_name.like(prefix, escape="\\"),
                    Person.search_last_name.like(prefix, escape="\\"),
                    Person.search_middle_name.like(prefix, escape="\\"),
                )
            )

    directory_query = (
        select(
            Person,
            Lineage.id.label("lineage_id"),
            Lineage.name.label("lineage_name"),
            Branch.id.label("branch_id"),
            Branch.name.label("branch_name"),
        )
        .select_from(Person)
        .join(FamilyPerson, FamilyPerson.person_id == Person.id)
        .outerjoin(
            PersonLineageAssignment,
            PersonLineageAssignment.person_id == Person.id,
        )
        .outerjoin(
            Lineage,
            and_(
                Lineage.id == PersonLineageAssignment.lineage_id,
                Lineage.family_id == family_id,
            ),
        )
        .outerjoin(
            Branch,
            and_(
                Branch.id == PersonLineageAssignment.branch_id,
                Branch.lineage_id == Lineage.id,
            ),
        )
        .where(*conditions)
    )

    if lineage_id is not None:
        directory_query = directory_query.where(Lineage.id == lineage_id)
    if branch_id is not None:
        directory_query = directory_query.where(Branch.id == branch_id)

    total = db.scalar(
        select(func.count()).select_from(directory_query.order_by(None).subquery())
    ) or 0

    rows = db.execute(
        directory_query
        .order_by(Person.last_name, Person.first_name, Person.middle_name, Person.id)
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    scopes = active_guardian_scopes(
        db,
        user.id,
        family_id,
        [row[0].id for row in rows],
    )
    items = []
    for person, row_lineage_id, row_lineage_name, row_branch_id, row_branch_name in rows:
        result = PersonOut.model_validate(person)
        redactions = redact_minor_profile_fields(person, scopes.get(person.id, set()))
        if redactions:
            result = result.model_copy(update=redactions)
        items.append(
            PersonDirectoryItem(
                **result.model_dump(),
                profile_photo_url=(
                    None if person_is_minor(person) and "view_profile" not in scopes.get(person.id, set())
                    else _person_profile_photo_url(family_id, person)
                ),
                lineage_id=row_lineage_id,
                lineage_name=row_lineage_name,
                branch_id=row_branch_id,
                branch_name=row_branch_name,
            )
        )

    return PersonDirectoryPage(
        items=items,
        page=page,
        page_size=page_size,
        total=total,
        has_next=page * page_size < total,
    )


@router.get("/{family_id}/persons/search", response_model=PersonSearchPage)
def search_persons(
    family_id: UUID,
    q: str = Query(min_length=1, max_length=100, description="Нэрийн эхлэлээр хайх үг."),
    page: int = Query(default=1, ge=1, description="1-ээс эхлэх үр дүнгийн хуудас."),
    page_size: int = Query(default=25, ge=1, le=100, description="Нэг хуудсанд 1–100 үр дүн."),
    birth_year: int | None = Query(default=None, ge=1, le=9998, description="Төрсөн он."),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return a privacy-filtered page of lightweight family member search results."""
    _member(db, family_id, user)
    tokens = normalize_search_name(q).split()
    if not tokens:
        raise HTTPException(status_code=422, detail="Хайлтын үгээ оруулна уу.")
    if birth_year is not None and birth_year >= datetime.now(UTC).date().year - 18:
        # A year filter must not reveal a protected minor through result counts.
        return PersonSearchPage(items=[], page=page, page_size=page_size, total=0, has_next=False)
    predicates = [
        or_(
            Person.search_first_name.like(f"{_escape_like_prefix(token)}%", escape="\\"),
            Person.search_last_name.like(f"{_escape_like_prefix(token)}%", escape="\\"),
            Person.search_middle_name.like(f"{_escape_like_prefix(token)}%", escape="\\"),
        )
        for token in tokens
    ]
    own_link = db.scalar(select(UserPersonLink.person_id).where(UserPersonLink.user_id == user.id))
    privacy_filter = or_(
        Person.visibility != "private", Person.created_by == user.id, Person.id == own_link
    )
    family_filter = FamilyPerson.family_id == family_id
    conditions = [family_filter, privacy_filter, *predicates]
    if birth_year is not None:
        conditions.extend(
            [
                Person.birth_date >= date(birth_year, 1, 1),
                Person.birth_date < date(birth_year + 1, 1, 1),
            ]
        )
    total = db.scalar(
        select(func.count(Person.id))
        .select_from(Person)
        .join(FamilyPerson, FamilyPerson.person_id == Person.id)
        .where(*conditions)
    ) or 0
    persons = list(
        db.scalars(
            select(Person)
            .join(FamilyPerson, FamilyPerson.person_id == Person.id)
            .where(*conditions)
            .order_by(Person.search_last_name, Person.search_first_name, Person.id)
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
    )
    scopes = active_guardian_scopes(db, user.id, family_id, [person.id for person in persons])
    branch_rows = db.execute(select(PersonLineageAssignment.person_id, Branch.name)
        .join(Lineage, Lineage.id == PersonLineageAssignment.lineage_id)
        .join(Branch, Branch.id == PersonLineageAssignment.branch_id)
        .where(Lineage.family_id == family_id,
               PersonLineageAssignment.person_id.in_([p.id for p in persons]))).all()
    branch_names: dict[UUID, str] = {pid: name for pid, name in branch_rows}
    family = db.get(Family, family_id)
    family_name = family.name if family else None
    items = [
        PersonSearchItem(
            id=person.id,
            family_name=family_name,
            branch_name=branch_names.get(person.id),
            name=" ".join(
                part for part in (person.last_name, person.first_name, person.middle_name) if part
            ),
            birth_year=(
                person.birth_date.year
                if person.birth_date is not None
                and (not person_is_minor(person) or "view_profile" in scopes.get(person.id, set()))
                else None
            ),
        )
        for person in persons
    ]
    return PersonSearchPage(
        items=items,
        page=page,
        page_size=page_size,
        total=total,
        has_next=page * page_size < total,
    )


def _person_profile_photo_url(family_id: UUID, person: Person) -> str | None:
    key = person.profile_photo_key
    if key:
        prefix = f"profile-photos/{person.id}/"
        if key.startswith(prefix) and key.endswith(".jpg"):
            version = key[len(prefix):-4]
            if len(version) == 36:
                return f"/families/{family_id}/persons/{person.id}/profile-photo?v={version}"
            return None
    return person.profile_photo_url


def _can_edit_person_profile(db: Session, family_id: UUID, person: Person, user: User) -> bool:
    member = db.scalar(
        select(FamilyMember).where(
            FamilyMember.family_id == family_id, FamilyMember.user_id == user.id
        )
    )
    linked = db.scalar(
        select(UserPersonLink.id).where(
            UserPersonLink.user_id == user.id, UserPersonLink.person_id == person.id
        )
    ) is not None
    if person_is_minor(person):
        return has_guardian_scope(db, user.id, family_id, person.id, "edit_profile")
    if member is not None and _is_placeholder_person(person):
        return True
    return (member is not None and member.role in {"owner", "editor"}) or linked or person.created_by == user.id


def _person_profile_output(db: Session, family_id: UUID, person: Person, user: User) -> PersonProfileOut:
    """Build one family-scoped profile payload without inferring genealogy data."""
    scopes = active_guardian_scopes(db, user.id, family_id, [person.id]).get(person.id, set())
    base = _person_output(db, family_id, person, user)
    result = PersonProfileOut(
        **base.model_dump(),
        profile_photo_url=(
            _person_profile_photo_url(family_id, person)
            if not person_is_minor(person) or "view_profile" in scopes
            else None
        ),
        can_edit_profile=_can_edit_person_profile(db, family_id, person, user),
    )
    if person_is_minor(person) and "view_profile" not in scopes:
        return result

    assignment = db.execute(
        select(Lineage.id, Lineage.name, Branch.id, Branch.name)
        .select_from(PersonLineageAssignment)
        .join(Lineage, Lineage.id == PersonLineageAssignment.lineage_id)
        .outerjoin(Branch, Branch.id == PersonLineageAssignment.branch_id)
        .where(
            PersonLineageAssignment.person_id == person.id,
            Lineage.family_id == family_id,
        )
    ).first()
    if assignment is not None:
        result = result.model_copy(
            update={
                "lineage_id": assignment[0],
                "lineage_name": assignment[1],
                "branch_id": assignment[2],
                "branch_name": assignment[3],
            }
        )

    parent_ids = list(
        db.scalars(
            select(ParentChildRelationship.parent_id)
            .where(ParentChildRelationship.child_id == person.id)
            .order_by(ParentChildRelationship.id)
        ).all()
    )
    child_ids = list(
        db.scalars(
            select(ParentChildRelationship.child_id)
            .where(ParentChildRelationship.parent_id == person.id)
            .order_by(ParentChildRelationship.id)
        ).all()
    )
    marriage_rows = db.execute(
        select(Marriage.person_1_id, Marriage.person_2_id)
        .where(
            Marriage.deleted_at.is_(None),
            or_(Marriage.person_1_id == person.id, Marriage.person_2_id == person.id),
        )
        .order_by(*_marriage_order())
    ).all()
    spouse_ids = [
        person_2_id if person_1_id == person.id else person_1_id
        for person_1_id, person_2_id in marriage_rows
    ]
    relation_ids = set(parent_ids) | set(child_ids) | set(spouse_ids)
    if not relation_ids:
        return result

    own_link = db.scalar(select(UserPersonLink.person_id).where(UserPersonLink.user_id == user.id))
    relation_people = list(
        db.scalars(
            select(Person)
            .join(FamilyPerson, FamilyPerson.person_id == Person.id)
            .where(
                FamilyPerson.family_id == family_id,
                Person.id.in_(relation_ids),
                or_(
                    Person.visibility != "private",
                    Person.created_by == user.id,
                    Person.id == own_link,
                ),
            )
            .order_by(Person.last_name, Person.first_name, Person.middle_name, Person.id)
        ).all()
    )
    relation_scopes = active_guardian_scopes(
        db, user.id, family_id, [item.id for item in relation_people]
    )
    visible = {
        item.id: item
        for item in relation_people
        if not person_is_minor(item) or "view_profile" in relation_scopes.get(item.id, set())
    }

    def relation_items(ids: list[UUID]) -> list[ProfileRelationPersonOut]:
        return [
            ProfileRelationPersonOut.model_validate(visible[item_id]).model_copy(
                update={"profile_photo_url": _person_profile_photo_url(family_id, visible[item_id])}
            )
            for item_id in ids
            if item_id in visible
        ]

    return result.model_copy(
        update={
            "parents": relation_items(parent_ids),
            "children": relation_items(child_ids),
            "spouses": relation_items(spouse_ids),
        }
    )


class FeaturedPersonInput(BaseModel):
    person_id: UUID | None = None


@router.get("/{family_id}/featured-person", response_model=FeaturedPersonOut | None)
def featured_person(family_id: UUID, user: User = Depends(get_current_user),
                    db: Session = Depends(get_db)):
    _, family = _member(db, family_id, user)
    for person_id in dict.fromkeys([family.featured_person_id, family.root_person_id]):
        if person_id is None:
            continue
        try:
            person = _person_in_family(db, family_id, person_id)
            _assert_person_visible(db, person, user)
            if person_is_minor(person):
                continue
            return FeaturedPersonOut(
                **_person_output(db, family_id, person, user).model_dump(),
                profile_photo_url=_person_profile_photo_url(family_id, person),
            )
        except HTTPException as error:
            if error.status_code != 404:
                raise
    return None


@router.put("/{family_id}/featured-person")
def set_featured_person(family_id: UUID, body: FeaturedPersonInput,
                        user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _, family = _member(db, family_id, user, {"owner", "editor"})
    if body.person_id is not None:
        person = _person_in_family(db, family_id, body.person_id)
        _assert_person_visible(db, person, user)
        if person_is_minor(person) or person.visibility == "private":
            raise HTTPException(422, "Онцлох хүн нь гэр бүлд харагдах насанд хүрсэн хүн байна.")
    family.featured_person_id = body.person_id
    _audit(db, user, family_id, "family.featured_person_updated", "family", family_id)
    db.commit()
    return {"person_id": family.featured_person_id}


@router.get("/{family_id}/persons/{person_id}", response_model=PersonProfileOut)
def get_person(
    family_id: UUID,
    person_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    return _person_profile_output(db, family_id, person, user)


@router.patch("/{family_id}/persons/{person_id}", response_model=PersonOut)
def update_person(
    family_id: UUID,
    person_id: UUID,
    body: PersonPatch,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    member, _ = _member(db, family_id, user)
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    data = body.model_dump(exclude_unset=True)
    candidate_birth = data.get("birth_date", person.birth_date)
    candidate_death = data.get("death_date", person.death_date)
    candidate_death_place = data.get("death_place", person.death_place)
    candidate_alive = data.get("is_alive", person.is_alive)
    is_minor_record = person_is_minor(person) or is_minor(candidate_birth) is True
    linked_to_user = db.scalar(
        select(UserPersonLink.id).where(
            UserPersonLink.user_id == user.id, UserPersonLink.person_id == person.id
        )
    )
    created_by_user = person.created_by == user.id
    people_grant = _safe_has_grant_scope(db, FamilyAdminWorkGrant, member.id, "manage_people")
    baseline_edit = (
        member.role in {"owner", "editor"}
        or linked_to_user is not None
        or created_by_user
        or people_grant
        or _is_placeholder_person(person)
    )
    has_scoped_edit = (
        has_guardian_scope(db, user.id, family_id, person.id, "edit_profile")
        if is_minor_record
        else False
    )
    if is_minor_record:
        if data and not has_scoped_edit:
            raise HTTPException(status_code=403, detail="Энэ хүний profile засах эрхгүй.")
        if not baseline_edit and not has_scoped_edit:
            raise HTTPException(status_code=403, detail="Profile засах эрхгүй.")
    elif not baseline_edit:
        raise HTTPException(status_code=403, detail="Зөвхөн өөрийн profile-г засах эрхтэй.")
    if candidate_birth and candidate_death and candidate_death < candidate_birth:
        raise HTTPException(
            status_code=422, detail="Нас барсан огноо төрсөн огнооноос өмнө байж болохгүй."
        )
    if candidate_alive and (candidate_death or candidate_death_place):
        raise HTTPException(status_code=422, detail="Амьд хүний нас барсны мэдээллийг бөглөж болохгүй.")
    for key, value in data.items():
        setattr(
            person, key, value.strip() if key in {"first_name", "last_name"} and value else value
        )
    person.search_first_name = normalize_search_name(person.first_name)
    person.search_last_name = normalize_search_name(person.last_name)
    person.search_middle_name = normalize_search_name(person.middle_name)
    _audit(db, user, family_id, "person.updated", "person", person.id)
    db.commit()
    db.refresh(person)
    return _person_output(db, family_id, person, user)


@router.post(
    "/{family_id}/persons/{person_id}/guardianships",
    response_model=list[GuardianshipOut],
    status_code=201,
)
def create_guardian_grants(
    family_id: UUID,
    person_id: UUID,
    body: GuardianshipCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    # Serialize with family detachment, which checks for guardianship rows
    # before cascading; without the lock an insert can slip past that guard.
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    _member(db, family_id, user, {"owner"})
    _person_in_family(db, family_id, person_id)
    guardian_member = db.scalar(
        select(FamilyMember.id).where(
            FamilyMember.family_id == family_id,
            FamilyMember.user_id == body.guardian_user_id,
        )
    )
    if guardian_member is None:
        raise HTTPException(status_code=404, detail="Гэр бүлийн гишүүн олдсонгүй.")

    # An owner may grant themselves access only when a parent edge exists for
    # their linked Person. The edge is eligibility context; the explicit grant
    # below remains mandatory for every protected operation.
    if body.guardian_user_id == user.id:
        linked_parent = db.scalar(
            select(UserPersonLink.id)
            .join(
                FamilyPerson,
                FamilyPerson.person_id == UserPersonLink.person_id,
            )
            .join(
                ParentChildRelationship,
                ParentChildRelationship.parent_id == UserPersonLink.person_id,
            )
            .where(
                UserPersonLink.user_id == user.id,
                FamilyPerson.family_id == family_id,
                ParentChildRelationship.child_id == person_id,
            )
        )
        if linked_parent is None:
            raise HTTPException(status_code=403, detail="Өөртөө guardian эрх олгох боломжгүй.")

    guardian = db.get(User, body.guardian_user_id)
    if guardian is None or not guardian.is_active:
        raise HTTPException(status_code=404, detail="Гэр бүлийн гишүүн олдсонгүй.")

    now = datetime.now(UTC)
    grants: list[PersonGuardianship] = []
    for scope in body.scopes:
        previous = db.scalar(
            select(PersonGuardianship).where(
                PersonGuardianship.family_id == family_id,
                PersonGuardianship.person_id == person_id,
                PersonGuardianship.guardian_user_id == body.guardian_user_id,
                PersonGuardianship.scope == scope,
                PersonGuardianship.status == "active",
                PersonGuardianship.revoked_at.is_(None),
            )
        )
        if previous is not None:
            expiry = previous.expires_at
            if expiry is not None and expiry.tzinfo is None:
                expiry = expiry.replace(tzinfo=UTC)
            if expiry is None or expiry > now:
                raise HTTPException(status_code=409, detail="Энэ guardian эрх идэвхтэй байна.")
            previous.status = "revoked"
            previous.revoked_at = now
            previous.revoked_by_user_id = user.id
            previous.updated_at = now
            _audit(db, user, family_id, "person.guardianship.expired", "person", person_id)

        grant = PersonGuardianship(
            family_id=family_id,
            person_id=person_id,
            guardian_user_id=body.guardian_user_id,
            scope=scope,
            status="active",
            granted_by_user_id=user.id,
            expires_at=body.expires_at,
        )
        db.add(grant)
        grants.append(grant)

    try:
        db.flush()
        for _ in grants:
            _audit(db, user, family_id, "person.guardianship.granted", "person", person_id)
        db.commit()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(status_code=409, detail="Guardian эрх давхар үүссэн байна.") from error

    return [
        GuardianshipOut(
            id=grant.id,
            guardian_user_id=guardian.id,
            guardian_display_name=guardian.display_name,
            scope=grant.scope,
            status=grant.status,
            active=True,
            expires_at=grant.expires_at,
        )
        for grant in grants
    ]


@router.get(
    "/{family_id}/persons/{person_id}/guardianships",
    response_model=list[GuardianshipOut],
)
def list_guardian_grants(
    family_id: UUID,
    person_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user, {"owner"})
    _person_in_family(db, family_id, person_id)
    rows = db.execute(
        select(PersonGuardianship, User.display_name)
        .join(User, User.id == PersonGuardianship.guardian_user_id)
        .where(
            PersonGuardianship.family_id == family_id,
            PersonGuardianship.person_id == person_id,
        )
        .order_by(PersonGuardianship.created_at)
    ).all()
    now = datetime.now(UTC)
    result = []
    for grant, display_name in rows:
        expiry = grant.expires_at
        if expiry is not None and expiry.tzinfo is None:
            expiry = expiry.replace(tzinfo=UTC)
        result.append(
            GuardianshipOut(
                id=grant.id,
                guardian_user_id=grant.guardian_user_id,
                guardian_display_name=display_name,
                scope=grant.scope,
                status=grant.status,
                active=(
                    grant.status == "active"
                    and grant.revoked_at is None
                    and (expiry is None or expiry > now)
                ),
                expires_at=grant.expires_at,
            )
        )
    return result


@router.delete("/{family_id}/persons/{person_id}/guardianships/{grant_id}", status_code=204)
def revoke_guardian_grant(
    family_id: UUID,
    person_id: UUID,
    grant_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    # Revocation and detachment must not interleave with the guard that
    # refuses to cascade linked rows.
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    _member(db, family_id, user, {"owner"})
    _person_in_family(db, family_id, person_id)
    grant = db.scalar(
        select(PersonGuardianship).where(
            PersonGuardianship.id == grant_id,
            PersonGuardianship.family_id == family_id,
            PersonGuardianship.person_id == person_id,
        )
    )
    if grant is None:
        raise HTTPException(status_code=404, detail="Guardian эрх олдсонгүй.")
    if grant.status == "active":
        now = datetime.now(UTC)
        grant.status = "revoked"
        grant.revoked_at = now
        grant.revoked_by_user_id = user.id
        grant.updated_at = now
        _audit(db, user, family_id, "person.guardianship.revoked", "person", person_id)
        db.commit()
    return Response(status_code=204)


@router.delete("/{family_id}/persons/{person_id}", status_code=204)
def remove_person_from_family(
    family_id: UUID,
    person_id: UUID,
    force: bool = Query(default=False),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Detach from this family, recording a reversible family-scoped tombstone."""
    member = _require_work_scope(db, family_id, user, "manage_people")
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    family = db.get(Family, family_id)
    if family is None:
        raise HTTPException(status_code=404, detail="Гэр бүл олдсонгүй.")
    person = _person_in_family(db, family_id, person_id)
    if family.root_person_id == person_id:
        raise HTTPException(status_code=409, detail="Удмын эхийг гэр бүлээс салгах боломжгүй.")
    _assert_person_visible(db, person, user)
    _require_minor_scope(db, family_id, person, user, "edit_profile")
    association = db.scalar(
        select(FamilyPerson).where(
            FamilyPerson.family_id == family_id, FamilyPerson.person_id == person_id
        ).with_for_update()
    )
    if association is None:
        raise HTTPException(404, "Гэр бүлийн холбоос олдсонгүй.")
    is_global_admin = db.get(AdminGrant, user.id) is not None
    if not (
        association.added_by == user.id
        or user.id == family.created_by
        or (force and (member.role == "owner" or is_global_admin))
    ):
        raise HTTPException(status_code=403, detail="Өөр хүний нэмсэн холбоосыг салгах эрхгүй.")
    if force:
        if member.role != "owner" and not is_global_admin:
            raise HTTPException(status_code=403, detail="Холбоостой хүнийг зөвхөн эзэмшигч эсвэл админ устгана.")
        now = datetime.now(UTC)
        family_pids = set(
            db.scalars(select(FamilyPerson.person_id).where(FamilyPerson.family_id == family_id)).all()
        )
        db.execute(
            delete(ParentChildRelationship).where(
                or_(
                    and_(
                        ParentChildRelationship.parent_id == person_id,
                        ParentChildRelationship.child_id.in_(family_pids),
                    ),
                    and_(
                        ParentChildRelationship.child_id == person_id,
                        ParentChildRelationship.parent_id.in_(family_pids),
                    ),
                )
            )
        )
        active_marriages = db.scalars(
            select(Marriage).where(
                Marriage.deleted_at.is_(None),
                or_(Marriage.person_1_id == person_id, Marriage.person_2_id == person_id),
            )
        ).all()
        for m in active_marriages:
            m.deleted_at = now
        db.execute(delete(UserPersonLink).where(UserPersonLink.person_id == person_id))
        db.execute(
            delete(StoryPerson).where(
                StoryPerson.family_id == family_id, StoryPerson.person_id == person_id
            )
        )
        db.execute(
            delete(ArchivePerson).where(
                ArchivePerson.family_id == family_id, ArchivePerson.person_id == person_id
            )
        )
        db.execute(
            delete(MemoryPersonTag).where(MemoryPersonTag.person_id == person_id)
        )
        db.execute(
            delete(PhotoPersonTag).where(PhotoPersonTag.person_id == person_id)
        )
        db.execute(
            delete(PersonGuardianship).where(
                PersonGuardianship.family_id == family_id,
                PersonGuardianship.person_id == person_id,
            )
        )
        db.flush()
    else:
        referenced = any((
            db.scalar(select(ParentChildRelationship.id).where(or_(
                ParentChildRelationship.parent_id == person_id,
                ParentChildRelationship.child_id == person_id,
            )).limit(1)),
            db.scalar(select(Marriage.id).where(or_(
                Marriage.person_1_id == person_id, Marriage.person_2_id == person_id,
            ), Marriage.deleted_at.is_(None)).limit(1)),
            db.scalar(select(UserPersonLink.id).where(UserPersonLink.person_id == person_id).limit(1)),
            db.scalar(select(StoryPerson.id).where(StoryPerson.family_id == family_id,
                                                   StoryPerson.person_id == person_id).limit(1)),
            db.scalar(select(ArchivePerson.id).where(ArchivePerson.family_id == family_id,
                                                     ArchivePerson.person_id == person_id).limit(1)),
            db.scalar(select(PersonGuardianship.id).where(
                PersonGuardianship.family_id == family_id,
                PersonGuardianship.person_id == person_id,
            ).limit(1)),
        ))
        if referenced:
            raise HTTPException(status_code=409, detail="Энэ хүн түүхэн холбоос эсвэл дурсамжтай тул салгах боломжгүй.")
    assignments = db.scalars(
        select(PersonLineageAssignment)
        .join(Lineage, Lineage.id == PersonLineageAssignment.lineage_id)
        .where(
            PersonLineageAssignment.person_id == person_id,
            Lineage.family_id == family_id,
        )
    ).all()
    if association is None:
        raise HTTPException(status_code=404, detail="Хүн олдсонгүй.")
    if db.scalar(select(FamilyTrashRecord.id).where(
        FamilyTrashRecord.family_id == family_id, FamilyTrashRecord.person_id == person_id
    )):
        raise HTTPException(status_code=409, detail="Хогийн саванд бүртгэл байна.")
    assignment_snapshot = assignments[0] if assignments else None
    db.add(FamilyTrashRecord(
        family_id=family_id, person_id=person_id, deleted_by=user.id,
        assignment_present=assignment_snapshot is not None,
        branch_present=assignment_snapshot is not None and assignment_snapshot.branch_id is not None,
        lineage_id=assignment_snapshot.lineage_id if assignment_snapshot else None,
        branch_id=assignment_snapshot.branch_id if assignment_snapshot else None,
    ))
    _audit(db, user, family_id, "person.detached", "person", person_id)
    for assignment in assignments:
        _audit(
            db,
            user,
            family_id,
            "person.lineage_assignment.deleted",
            "person",
            person_id,
        )
        db.delete(assignment)
    db.delete(association)
    db.commit()
    return Response(status_code=204)


@router.post("/{family_id}/persons/{person_id}/link-me", status_code=204)
def link_me(
    family_id: UUID,
    person_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    person = _person_in_family(db, family_id, person_id)
    db.execute(select(User.id).where(User.id == user.id).with_for_update())
    existing_link = db.scalar(select(UserPersonLink).where(UserPersonLink.user_id == user.id))
    if existing_link is not None and existing_link.person_id == person_id:
        return Response(status_code=204)
    if person_is_minor(person):
        raise HTTPException(status_code=403, detail="Энэ хүнийг бүртгэлтэй хэрэглэгчтэй холбох боломжгүй.")
    if person.created_by != user.id:
        raise HTTPException(status_code=403, detail="Байгаа хүнтэй холбогдох хүсэлтийг гэр бүлийн эзэн батална.")
    if existing_link is not None:
        raise HTTPException(
            status_code=409, detail="Таны бүртгэл хүнтэй аль хэдийн холбогдсон байна."
        )
    if db.scalar(select(UserPersonLink).where(UserPersonLink.person_id == person_id)):
        raise HTTPException(status_code=409, detail="Энэ хүн өөр бүртгэлтэй холбогдсон байна.")
    db.add(UserPersonLink(user_id=user.id, person_id=person_id, linked_by=user.id))
    _commit(db, "Энэ хүн өөр бүртгэлтэй холбогдсон байна.")
    return Response(status_code=204)


@router.post("/{family_id}/persons/{person_id}/link-request", response_model=PersonLinkRequestOut, status_code=201)
def request_person_link(
    family_id: UUID, person_id: UUID,
    user: User = Depends(get_current_user), db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    db.execute(select(User.id).where(User.id == user.id).with_for_update())
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    if person_is_minor(person) or db.scalar(select(UserPersonLink.id).where(
        or_(UserPersonLink.user_id == user.id, UserPersonLink.person_id == person_id)
    )):
        raise HTTPException(status_code=409, detail="Энэ хүнийг холбох боломжгүй байна.")
    pending = db.scalar(select(PersonLinkRequest).where(
        PersonLinkRequest.family_id == family_id,
        PersonLinkRequest.user_id == user.id,
        PersonLinkRequest.status == "pending",
    ))
    if pending:
        raise HTTPException(status_code=409, detail="Холбох хүсэлт аль хэдийн хүлээгдэж байна.")
    row = PersonLinkRequest(id=uuid4(), family_id=family_id, person_id=person_id,
                            user_id=user.id, status="pending")
    db.add(row)
    _audit(db, user, family_id, "person.link_requested", "person", person_id)
    _commit(db, "Холбох хүсэлт аль хэдийн хүлээгдэж байна.")
    return PersonLinkRequestOut(id=row.id, person_id=person_id, user_id=user.id,
                                user_name=user.display_name,
                                person_name=f"{person.last_name} {person.first_name}".strip(),
                                status=row.status, created_at=row.created_at)


@router.get("/{family_id}/link-requests/me", response_model=list[PersonLinkRequestOut])
def list_my_person_link_requests(
    family_id: UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    rows = db.execute(select(PersonLinkRequest, Person)
        .join(Person, Person.id == PersonLinkRequest.person_id)
        .where(PersonLinkRequest.family_id == family_id, PersonLinkRequest.user_id == user.id)
        .order_by(PersonLinkRequest.created_at.desc(), PersonLinkRequest.id).limit(100)).all()
    person_ids = {person.id for _, person in rows}
    attached_ids = (
        set(
            db.scalars(
                select(FamilyPerson.person_id).where(
                    FamilyPerson.family_id == family_id,
                    FamilyPerson.person_id.in_(person_ids),
                )
            ).all()
        )
        if person_ids
        else set()
    )
    result = []
    for row, person in rows:
        name = "Хүний мэдээлэл хязгаарлагдсан"
        try:
            _assert_person_visible(db, person, user)
            if person.id in attached_ids and not person_is_minor(person):
                name = f"{person.last_name} {person.first_name}".strip()
        except HTTPException:
            pass
        result.append(PersonLinkRequestOut(
            id=row.id, person_id=row.person_id, user_id=user.id, user_name=user.display_name,
            person_name=name, status=row.status, created_at=row.created_at,
        ))
    return result


@router.get("/{family_id}/link-requests", response_model=list[PersonLinkRequestOut])
def list_person_link_requests(
    family_id: UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db),
):
    _member(db, family_id, user, {"owner"})
    rows = db.execute(
        select(PersonLinkRequest, User, Person)
        .join(User, User.id == PersonLinkRequest.user_id)
        .join(Person, Person.id == PersonLinkRequest.person_id)
        .where(PersonLinkRequest.family_id == family_id, PersonLinkRequest.status == "pending")
        .order_by(PersonLinkRequest.created_at, PersonLinkRequest.id)
    ).all()
    return [PersonLinkRequestOut(id=r.id, person_id=r.person_id, user_id=r.user_id,
                                 user_name=u.display_name,
                                 person_name=f"{p.last_name} {p.first_name}".strip(),
                                 status=r.status, created_at=r.created_at)
            for r, u, p in rows]


@router.post("/{family_id}/link-requests/{request_id}/approve", status_code=204)
def approve_person_link_request(
    family_id: UUID, request_id: UUID,
    user: User = Depends(get_current_user), db: Session = Depends(get_db),
):
    _member(db, family_id, user, {"owner"})
    requester_id = db.scalar(select(PersonLinkRequest.user_id).where(
        PersonLinkRequest.id == request_id, PersonLinkRequest.family_id == family_id,
        PersonLinkRequest.status == "pending",
    ))
    requester = db.scalar(select(User).where(User.id == requester_id).with_for_update()
                          .execution_options(populate_existing=True)) if requester_id else None
    row = db.scalar(select(PersonLinkRequest).where(
        PersonLinkRequest.id == request_id, PersonLinkRequest.family_id == family_id,
        PersonLinkRequest.status == "pending",
    ).with_for_update())
    if row is None:
        raise HTTPException(status_code=404, detail="Хүлээгдэж буй хүсэлт олдсонгүй.")
    person = _person_in_family(db, family_id, row.person_id)
    db.refresh(person, with_for_update=True)
    if person_is_minor(person):
        raise HTTPException(status_code=409, detail="Насанд хүрээгүй хүний аккаунтын холбоосыг эндээс батлах боломжгүй.")
    if requester is None or not requester.is_active:
        raise HTTPException(status_code=409, detail="Хүсэлт гаргасан аккаунт идэвхгүй байна.")
    _member(db, family_id, requester)
    _assert_person_visible(db, person, requester)
    if db.scalar(select(UserPersonLink.id).where(or_(
        UserPersonLink.user_id == row.user_id, UserPersonLink.person_id == row.person_id
    ))):
        raise HTTPException(status_code=409, detail="Хүн эсвэл аккаунт аль хэдийн холбогдсон байна.")
    db.add(UserPersonLink(user_id=row.user_id, person_id=row.person_id, linked_by=user.id))
    row.status = "approved"
    row.decided_by = user.id
    row.decided_at = datetime.now(UTC)
    _audit(db, user, family_id, "person.link_approved", "person", row.person_id)
    _commit(db, "Энэ хүн өөр аккаунттай холбогдсон байна.")
    return Response(status_code=204)


def _guard_shared_relationship_change(db: Session, first_id: UUID, second_id: UUID) -> None:
    """Family editing must not bypass review of a visible shared-tree edge."""
    # Import at call time: shared ancestry already reuses family authorization.
    from app.models import SharedAncestry, SharedAncestryPerson
    from app.shared_ancestry import _shared_reachable_person_ids

    lock_ancestry_writes(db)
    root_id = db.scalar(select(SharedAncestry.root_person_id).where(SharedAncestry.id == 1))
    if root_id is None:
        return
    shared_ids = set(db.scalars(select(SharedAncestryPerson.person_id).where(
        SharedAncestryPerson.person_id.in_((first_id, second_id)),
    )).all()) | {root_id}
    if first_id in shared_ids and second_id in shared_ids and (
        {first_id, second_id} & _shared_reachable_person_ids(db)
    ):
        raise HTTPException(status_code=409, detail="Үндсэн модны холбоог админ шалгаж батална. Их модны + товчоор хүсэлт илгээх эсвэл админд хандана уу.")


@router.post("/{family_id}/relationships/parent-child", status_code=201)
def add_parent_child(
    family_id: UUID,
    body: ParentChildCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    member = _require_work_scope(db, family_id, user, "manage_people")
    for person_id in (body.parent_id, body.child_id):
        person = _person_in_family(db, family_id, person_id)
        _assert_person_visible(db, person, user)
        if member.role not in {"owner", "editor"}:
            _require_minor_scope(db, family_id, person, user, "edit_profile")
    # The family lock also serializes ancestry writes against inverse edges.
    lock_ancestry_writes(db)
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    _guard_shared_relationship_change(db, body.parent_id, body.child_id)
    edges = db.execute(
        select(ParentChildRelationship.parent_id, ParentChildRelationship.child_id)
    ).all()
    try:
        assert_parent_child_is_acyclic(
            [(edge.parent_id, edge.child_id) for edge in edges], body.parent_id, body.child_id
        )
    except RelationshipError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    if (body.parent_id, body.child_id) in edges:
        raise HTTPException(status_code=409, detail="Энэ эцэг эх-хүүхдийн холбоо өмнө нь бүртгэгдсэн байна.")
    edge = ParentChildRelationship(
        parent_id=body.parent_id,
        child_id=body.child_id,
        relationship_type=body.relationship_type,
        created_by=user.id,
    )
    db.add(edge)
    db.flush()
    _audit(db, user, family_id, "relationship.parent_child.created", "parent_child", edge.id)
    _commit(db, "Энэ эцэг эх-хүүхдийн холбоо өмнө нь бүртгэгдсэн байна.")
    return {
        "id": edge.id,
        "parent_id": edge.parent_id,
        "child_id": edge.child_id,
        "relationship_type": edge.relationship_type,
    }


@router.patch("/{family_id}/relationships/parent-child/{relationship_id}")
def update_parent_child(
    family_id: UUID,
    relationship_id: UUID,
    body: ParentChildPatch,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user, {"owner", "editor"})
    edge = db.scalar(
        select(ParentChildRelationship).where(
            ParentChildRelationship.id == relationship_id,
            ParentChildRelationship.parent_id.in_(
                select(FamilyPerson.person_id).where(FamilyPerson.family_id == family_id)
            ),
            ParentChildRelationship.child_id.in_(
                select(FamilyPerson.person_id).where(FamilyPerson.family_id == family_id)
            ),
        )
    )
    if edge is None:
        raise HTTPException(status_code=404, detail="Эцэг эх-хүүхдийн холбоо олдсонгүй.")
    _assert_person_visible(db, _person_in_family(db, family_id, edge.parent_id), user)
    _assert_person_visible(db, _person_in_family(db, family_id, edge.child_id), user)
    _guard_shared_relationship_change(db, edge.parent_id, edge.child_id)
    edge.relationship_type = body.relationship_type
    _audit(db, user, family_id, "relationship.parent_child.updated", "parent_child", edge.id)
    db.commit()
    return {
        "id": edge.id,
        "parent_id": edge.parent_id,
        "child_id": edge.child_id,
        "relationship_type": edge.relationship_type,
    }


class PersonReparentInput(BaseModel):
    parent_id: UUID | None = None
    target_generation: int | None = Field(default=None, ge=2, le=12)
    insert_parent_first_name: str | None = Field(default=None, max_length=120)
    insert_parent_last_name: str = Field(default="", max_length=120)
    insert_parent_gender: str = Field(default="unknown", pattern="^(male|female|unknown|other)$")


def _compute_generation_depth(
    person_id: UUID, parents_by_child: dict[UUID, list[UUID]]
) -> int:
    """Return 1-based generation depth (top-most ancestor = 1)."""
    memo: dict[UUID, int] = {}
    visiting: set[UUID] = set()

    def depth(pid: UUID) -> int:
        if pid in memo:
            return memo[pid]
        if pid in visiting:
            return 1
        visiting.add(pid)
        parents = parents_by_child.get(pid, [])
        res = 1 if not parents else 1 + max(depth(p) for p in parents)
        visiting.remove(pid)
        memo[pid] = res
        return res

    return depth(person_id)


def _cleanup_empty_placeholder(
    db: Session, family_id: UUID, family: Family, candidate_id: UUID
) -> bool:
    """Remove an unused 'Тодорхойгүй' placeholder when moving a descendant back up."""
    if family.root_person_id == candidate_id:
        return False
    candidate = db.get(Person, candidate_id)
    if candidate is None or not _is_placeholder_person(candidate):
        return False
    has_references = any((
        db.scalar(select(ParentChildRelationship.id).where(
            ParentChildRelationship.parent_id == candidate_id
        ).limit(1)),
        db.scalar(select(Marriage.id).where(
            or_(Marriage.person_1_id == candidate_id, Marriage.person_2_id == candidate_id),
            Marriage.deleted_at.is_(None),
        ).limit(1)),
        db.scalar(select(UserPersonLink.id).where(UserPersonLink.person_id == candidate_id).limit(1)),
        db.scalar(select(StoryPerson.id).where(
            StoryPerson.family_id == family_id, StoryPerson.person_id == candidate_id
        ).limit(1)),
        db.scalar(select(ArchivePerson.id).where(
            ArchivePerson.family_id == family_id, ArchivePerson.person_id == candidate_id
        ).limit(1)),
        db.scalar(select(MemoryPersonTag.id).where(MemoryPersonTag.person_id == candidate_id).limit(1)),
        db.scalar(select(PhotoPersonTag.id).where(PhotoPersonTag.person_id == candidate_id).limit(1)),
        db.scalar(select(Biography.id).where(Biography.person_id == candidate_id).limit(1)),
        db.scalar(select(LifeEvent.id).where(LifeEvent.person_id == candidate_id).limit(1)),
    ))
    if has_references:
        return False
    db.execute(delete(ParentChildRelationship).where(ParentChildRelationship.child_id == candidate_id))
    db.execute(
        delete(FamilyPerson).where(
            FamilyPerson.family_id == family_id, FamilyPerson.person_id == candidate_id
        )
    )
    return True


@router.put("/{family_id}/persons/{person_id}/parent")
def set_person_parent(
    family_id: UUID,
    person_id: UUID,
    body: PersonReparentInput,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Re-parent a person, insert intermediate parent(s), or directly set target generation."""
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    family = db.get(Family, family_id)
    if family is None:
        raise HTTPException(status_code=404, detail="Гэр бүл олдсонгүй.")
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    if not _can_edit_person(db, family_id, person, user):
        raise HTTPException(status_code=403, detail="Энэ хүний үе болон эцэг/эхийн холбоог өөрчлөх эрхгүй.")

    family_pids = set(
        db.scalars(select(FamilyPerson.person_id).where(FamilyPerson.family_id == family_id)).all()
    )
    existing_edges = db.scalars(
        select(ParentChildRelationship).where(
            ParentChildRelationship.child_id == person.id,
            ParentChildRelationship.parent_id.in_(family_pids),
        )
    ).all()

    # Mode C: Direct target generation shift (both DOWN via placeholders and UP with cleanup)
    if body.target_generation is not None:
        all_edges = db.scalars(
            select(ParentChildRelationship).where(
                ParentChildRelationship.parent_id.in_(family_pids),
                ParentChildRelationship.child_id.in_(family_pids),
            )
        ).all()
        parents_by_child: dict[UUID, list[UUID]] = {}
        for edge in all_edges:
            parents_by_child.setdefault(edge.child_id, []).append(edge.parent_id)
        current_gen = _compute_generation_depth(person.id, parents_by_child)
        delta = body.target_generation - current_gen
        if delta == 0:
            return {"status": "ok", "generation": current_gen}
        if delta > 0:
            old_parent_ids = [e.parent_id for e in existing_edges]
            for e in existing_edges:
                db.delete(e)
            db.flush()
            prev_parent_ids = old_parent_ids
            last_placeholder: Person | None = None
            for _ in range(delta):
                ph = Person(
                    id=uuid4(),
                    first_name="Тодорхойгүй",
                    last_name="",
                    gender="unknown",
                    is_alive=True,
                    visibility="family",
                    search_first_name=normalize_search_name("Тодорхойгүй"),
                    search_last_name="",
                    created_by=user.id,
                )
                db.add(ph)
                db.flush()
                db.add(FamilyPerson(id=uuid4(), family_id=family_id, person_id=ph.id, added_by=user.id))
                for pid in prev_parent_ids:
                    db.add(
                        ParentChildRelationship(
                            id=uuid4(),
                            parent_id=pid,
                            child_id=ph.id,
                            relationship_type="biological",
                            created_by=user.id,
                        )
                    )
                prev_parent_ids = [ph.id]
                last_placeholder = ph
            if last_placeholder is not None:
                db.add(
                    ParentChildRelationship(
                        id=uuid4(),
                        parent_id=last_placeholder.id,
                        child_id=person.id,
                        relationship_type="biological",
                        created_by=user.id,
                    )
                )
            _audit(db, user, family_id, "relationship.parent_child.created", "person", person.id)
            db.commit()
            return {
                "status": "ok",
                "generation": body.target_generation,
                "inserted_count": delta,
                "new_parent_id": str(last_placeholder.id) if last_placeholder else None,
            }

        # delta < 0: Move UP by |delta| steps along the deepest ancestor chain
        steps_up = -delta
        current_nodes = [e.parent_id for e in existing_edges]
        if not current_nodes:
            raise HTTPException(status_code=422, detail="Дээд үеийн эцэг/эх байхгүй тул дээшлүүлэх боломжгүй.")
        bypassed: list[UUID] = []
        target_ancestors: list[UUID] = []
        cursor_ids = current_nodes
        for _ in range(steps_up):
            bypassed.extend(cursor_ids)
            next_parents: list[UUID] = []
            for cid in cursor_ids:
                for p in parents_by_child.get(cid, []):
                    if p not in next_parents:
                        next_parents.append(p)
            if not next_parents:
                raise HTTPException(
                    status_code=422,
                    detail="Сонгосон үе рүү дээшлүүлэхэд дээд өвөг дээдэс хүрэлцэхгүй байна.",
                )
            target_ancestors = next_parents
            cursor_ids = next_parents

        for e in existing_edges:
            db.delete(e)
        db.flush()
        for anc_id in target_ancestors:
            db.add(
                ParentChildRelationship(
                    id=uuid4(),
                    parent_id=anc_id,
                    child_id=person.id,
                    relationship_type="biological",
                    created_by=user.id,
                )
            )
        db.flush()
        cleaned = 0
        for candidate_id in bypassed:
            if _cleanup_empty_placeholder(db, family_id, family, candidate_id):
                cleaned += 1
        _audit(db, user, family_id, "relationship.parent_child.created", "person", person.id)
        db.commit()
        return {
            "status": "ok",
            "generation": body.target_generation,
            "cleaned_placeholders": cleaned,
        }

    # Mode B: Insert a new intermediate parent between current parent(s) and this person
    if body.insert_parent_first_name and body.insert_parent_first_name.strip():
        fn = body.insert_parent_first_name.strip()
        ln = (body.insert_parent_last_name or "").strip()
        new_parent = Person(
            id=uuid4(),
            first_name=fn,
            last_name=ln,
            gender=body.insert_parent_gender,
            is_alive=True,
            visibility="family",
            search_first_name=normalize_search_name(fn),
            search_last_name=normalize_search_name(ln),
            created_by=user.id,
        )
        db.add(new_parent)
        db.flush()
        db.add(FamilyPerson(id=uuid4(), family_id=family_id, person_id=new_parent.id, added_by=user.id))
        old_parent_ids = [e.parent_id for e in existing_edges]
        for e in existing_edges:
            db.delete(e)
        db.flush()
        for old_pid in old_parent_ids:
            db.add(
                ParentChildRelationship(
                    id=uuid4(),
                    parent_id=old_pid,
                    child_id=new_parent.id,
                    relationship_type="biological",
                    created_by=user.id,
                )
            )
        db.add(
            ParentChildRelationship(
                id=uuid4(),
                parent_id=new_parent.id,
                child_id=person.id,
                relationship_type="biological",
                created_by=user.id,
            )
        )
        _audit(db, user, family_id, "relationship.parent_child.created", "person", person.id)
        db.commit()
        return {"status": "ok", "new_parent_id": str(new_parent.id)}

    # Mode A: Re-link directly under a chosen existing parent
    if body.parent_id is None:
        raise HTTPException(status_code=422, detail="Шинэ эцэг/эхээ сонгоно уу.")
    if body.parent_id == person.id:
        raise HTTPException(status_code=422, detail="Өөрийгөө эцэг/эхээр сонгож болохгүй.")
    target_parent = _person_in_family(db, family_id, body.parent_id)
    _assert_person_visible(db, target_parent, user)

    # Prevent ancestor-descendant cycle
    descendants: set[UUID] = {person.id}
    queue = [person.id]
    while queue:
        cur = queue.pop()
        children = db.scalars(
            select(ParentChildRelationship.child_id).where(ParentChildRelationship.parent_id == cur)
        ).all()
        for cid in children:
            if cid not in descendants:
                descendants.add(cid)
                queue.append(cid)
    if target_parent.id in descendants:
        raise HTTPException(status_code=422, detail="Өөрийн үр хүүхдийг эцэг/эхээр сонгож болохгүй.")

    for e in existing_edges:
        db.delete(e)
    db.flush()
    db.add(
        ParentChildRelationship(
            id=uuid4(),
            parent_id=target_parent.id,
            child_id=person.id,
            relationship_type="biological",
            created_by=user.id,
        )
    )
    _audit(db, user, family_id, "relationship.parent_child.created", "person", person.id)
    db.commit()
    return {"status": "ok", "parent_id": str(target_parent.id)}


@router.delete("/{family_id}/relationships/parent-child/{relationship_id}", status_code=204)
def remove_parent_child(
    family_id: UUID,
    relationship_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user, {"owner", "editor"})
    edge = db.scalar(
        select(ParentChildRelationship).where(
            ParentChildRelationship.id == relationship_id,
            ParentChildRelationship.parent_id.in_(
                select(FamilyPerson.person_id).where(FamilyPerson.family_id == family_id)
            ),
            ParentChildRelationship.child_id.in_(
                select(FamilyPerson.person_id).where(FamilyPerson.family_id == family_id)
            ),
        )
    )
    if edge is None:
        raise HTTPException(status_code=404, detail="Эцэг эх-хүүхдийн холбоо олдсонгүй.")
    _assert_person_visible(db, _person_in_family(db, family_id, edge.parent_id), user)
    _assert_person_visible(db, _person_in_family(db, family_id, edge.child_id), user)
    _guard_shared_relationship_change(db, edge.parent_id, edge.child_id)
    _audit(db, user, family_id, "relationship.parent_child.deleted", "parent_child", edge.id)
    db.delete(edge)
    db.commit()
    return Response(status_code=204)


@router.post("/{family_id}/marriages", status_code=201)
def create_marriage(
    family_id: UUID,
    body: MarriageCreate,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    member = _require_work_scope(db, family_id, user, "manage_people")
    for person_id in (body.person_1_id, body.person_2_id):
        person = _person_in_family(db, family_id, person_id)
        _assert_person_visible(db, person, user)
        if member.role not in {"owner", "editor"}:
            _require_minor_scope(db, family_id, person, user, "edit_profile")
    _guard_shared_relationship_change(db, body.person_1_id, body.person_2_id)
    try:
        first, second = canonical_pair(body.person_1_id, body.person_2_id)
        assert_date_order(body.start_date, body.end_date)
    except RelationshipError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    marriage = Marriage(
        person_1_id=first,
        person_2_id=second,
        status=body.status,
        start_date=body.start_date,
        end_date=body.end_date,
        location=body.location,
        description=body.description,
        created_by=user.id,
    )
    db.add(marriage)
    try:
        db.flush()
    except IntegrityError as error:
        db.rollback()
        raise HTTPException(
            status_code=409, detail="Ижил хосын идэвхтэй гэрлэлт өмнө нь бүртгэгдсэн байна."
        ) from error
    _audit(db, user, family_id, "marriage.created", "marriage", marriage.id)
    _commit(db, "Энэ хоёр хүний гэрлэлтийн холбоо өмнө нь бүртгэгдсэн байна.")
    return MarriageOut.model_validate(marriage)


@router.get("/{family_id}/marriages", response_model=list[MarriageOut])
def list_marriages(
    family_id: UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    _member(db, family_id, user)
    own_link = db.scalar(select(UserPersonLink.person_id).where(UserPersonLink.user_id == user.id))
    family_person_rows = list(
        db.scalars(
            select(Person)
            .join(FamilyPerson)
            .where(
                FamilyPerson.family_id == family_id,
                or_(
                    Person.visibility != "private",
                    Person.created_by == user.id,
                    Person.id == own_link,
                ),
            )
        ).all()
    )
    person_ids = [person.id for person in family_person_rows]
    scopes = active_guardian_scopes(db, user.id, family_id, person_ids)
    relationship_visible = {
        person.id
        for person in family_person_rows
        if not person_is_minor(person) or "view_profile" in scopes.get(person.id, set())
    }
    marriages = list(
        db.execute(
            select(Marriage).where(
                Marriage.person_1_id.in_(person_ids),
                Marriage.person_2_id.in_(person_ids),
                Marriage.deleted_at.is_(None),
            )
            .order_by(*_marriage_order())
        )
        .scalars()
        .all()
    )
    return [
        marriage
        for marriage in marriages
        if marriage.person_1_id in relationship_visible
        and marriage.person_2_id in relationship_visible
    ]


@router.get("/{family_id}/persons/{person_id}/marriages")
def list_person_marriages(
    family_id: UUID,
    person_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    if person_is_minor(person):
        _require_minor_scope(db, family_id, person, user, "view_profile")
    family_person_ids = set(
        db.scalars(select(FamilyPerson.person_id).where(FamilyPerson.family_id == family_id)).all()
    )
    statements = select(Marriage).where(
        or_(Marriage.person_1_id == person_id, Marriage.person_2_id == person_id),
        Marriage.deleted_at.is_(None),
    )
    marriages = db.scalars(statements.order_by(*_marriage_order())).all()
    visible = []
    for marriage in marriages:
        if marriage.person_1_id not in family_person_ids or marriage.person_2_id not in family_person_ids:
            continue
        people = _marriage_person_access(db, family_id, marriage, user)
        other = people[1] if people[0].id == person_id else people[0]
        visible.append(
            {
                **MarriageOut.model_validate(marriage).model_dump(),
                "other_person": _person_output(db, family_id, other, user),
            }
        )
    return visible


@router.get("/{family_id}/marriages/{marriage_id}", response_model=MarriageOut)
def get_marriage(
    family_id: UUID,
    marriage_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    marriage = db.get(Marriage, marriage_id)
    if marriage is None or marriage.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Гэрлэлтийн мэдээлэл олдсонгүй.")
    _marriage_person_access(db, family_id, marriage, user)
    return marriage


@router.patch("/{family_id}/marriages/{marriage_id}")
def update_marriage(
    family_id: UUID,
    marriage_id: UUID,
    body: MarriagePatch,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    member = _require_work_scope(db, family_id, user, "manage_people")
    marriage = db.get(Marriage, marriage_id)
    if marriage is None or marriage.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Гэрлэлтийн мэдээлэл олдсонгүй.")
    people = _marriage_person_access(db, family_id, marriage, user)
    if member.role not in {"owner", "editor"}:
        for person in people:
            _require_minor_scope(db, family_id, person, user, "edit_profile")
    updates = body.model_dump(exclude_unset=True)
    _guard_shared_relationship_change(db, marriage.person_1_id, marriage.person_2_id)
    next_start = updates.get("start_date", marriage.start_date)
    next_end = updates.get("end_date", marriage.end_date)
    try:
        assert_date_order(next_start, next_end)
    except RelationshipError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    next_status = updates.get("status", marriage.status)
    if next_status == "married" and next_end is not None:
        raise HTTPException(status_code=422, detail="Идэвхтэй гэрлэлтийн дууссан огноо байх ёсгүй.")
    for field, value in updates.items():
        setattr(marriage, field, value)
    _audit(
        db,
        user,
        family_id,
        "marriage.divorced" if next_status == "divorced" else "marriage.updated",
        "marriage",
        marriage.id,
    )
    _commit(db, "Ижил хосын идэвхтэй гэрлэлт өмнө нь бүртгэгдсэн байна.")
    return MarriageOut.model_validate(marriage)


@router.delete("/{family_id}/marriages/{marriage_id}", status_code=204)
def remove_marriage(
    family_id: UUID,
    marriage_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    member = _require_work_scope(db, family_id, user, "manage_people")
    marriage = db.get(Marriage, marriage_id)
    if marriage is None or marriage.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Гэрлэлтийн мэдээлэл олдсонгүй.")
    if member.role not in {"owner", "editor"}:
        for person in _marriage_person_access(db, family_id, marriage, user):
            _require_minor_scope(db, family_id, person, user, "edit_profile")
    else:
        _person_in_family(db, family_id, marriage.person_1_id)
        _person_in_family(db, family_id, marriage.person_2_id)
    _guard_shared_relationship_change(db, marriage.person_1_id, marriage.person_2_id)
    marriage.deleted_at = datetime.now(UTC)
    _audit(db, user, family_id, "marriage.archived", "marriage", marriage.id)
    db.commit()
    return Response(status_code=204)


@router.get("/{family_id}/persons/{person_id}/biography")
def get_biography(
    family_id: UUID,
    person_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    _require_minor_scope(db, family_id, person, user, "manage_biography")
    biography = db.scalar(select(Biography).where(Biography.person_id == person_id))
    return {
        "content": biography.body if biography else "",
        "updated_at": biography.updated_at if biography else None,
    }


@router.put("/{family_id}/persons/{person_id}/biography")
def save_biography(
    family_id: UUID,
    person_id: UUID,
    body: BiographyInput,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    _member(db, family_id, user)
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    is_minor_record = _require_minor_scope(db, family_id, person, user, "manage_biography")
    if not is_minor_record and not _can_edit_person(db, family_id, person, user):
        _require_admin_scope(db, family_id, user, "manage_people")
    biography = db.scalar(select(Biography).where(Biography.person_id == person_id))
    if biography is None:
        biography = Biography(person_id=person_id, body=body.content, updated_by=user.id)
        db.add(biography)
    else:
        biography.body = body.content
        biography.updated_by = user.id
    db.flush()
    _audit(db, user, family_id, "biography.updated", "person", person_id)
    db.commit()
    return {"content": biography.body, "updated_at": biography.updated_at}


@router.get("/{family_id}/persons/{person_id}/events")
def list_life_events(
    family_id: UUID,
    person_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    _require_minor_scope(db, family_id, person, user, "manage_events")
    return list(
        db.scalars(
            select(LifeEvent).where(LifeEvent.person_id == person_id).order_by(LifeEvent.event_date)
        ).all()
    )


@router.post("/{family_id}/persons/{person_id}/events", status_code=201)
def create_life_event(
    family_id: UUID,
    person_id: UUID,
    body: LifeEventInput,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    is_minor_record = _require_minor_scope(db, family_id, person, user, "manage_events")
    if not is_minor_record and not _can_edit_person(db, family_id, person, user):
        raise HTTPException(status_code=403, detail="Амьдралын үйл явдал нэмэх эрхгүй.")
    event = LifeEvent(person_id=person_id, created_by=user.id, **body.model_dump())
    db.add(event)
    db.flush()
    _audit(db, user, family_id, "life_event.created", "life_event", event.id)
    db.commit()
    return event


@router.patch("/{family_id}/persons/{person_id}/events/{event_id}")
def update_life_event(
    family_id: UUID,
    person_id: UUID,
    event_id: UUID,
    body: LifeEventInput,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    is_minor_record = _require_minor_scope(db, family_id, person, user, "manage_events")
    if not is_minor_record and not _can_edit_person(db, family_id, person, user):
        raise HTTPException(status_code=403, detail="Амьдралын үйл явдал засах эрхгүй.")
    event = db.scalar(
        select(LifeEvent).where(LifeEvent.id == event_id, LifeEvent.person_id == person_id)
    )
    if event is None:
        raise HTTPException(status_code=404, detail="Үйл явдал олдсонгүй.")
    for key, value in body.model_dump().items():
        setattr(event, key, value)
    _audit(db, user, family_id, "life_event.updated", "life_event", event.id)
    db.commit()
    return event


@router.delete("/{family_id}/persons/{person_id}/events/{event_id}", status_code=204)
def delete_life_event(
    family_id: UUID,
    person_id: UUID,
    event_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    is_minor_record = _require_minor_scope(db, family_id, person, user, "manage_events")
    if not is_minor_record and not _can_edit_person(db, family_id, person, user):
        raise HTTPException(status_code=403, detail="Амьдралын үйл явдал устгах эрхгүй.")
    event = db.scalar(
        select(LifeEvent).where(LifeEvent.id == event_id, LifeEvent.person_id == person_id)
    )
    if event is None:
        raise HTTPException(status_code=404, detail="Үйл явдал олдсонгүй.")
    _audit(db, user, family_id, "life_event.deleted", "life_event", event.id)
    db.delete(event)
    db.commit()
    return Response(status_code=204)


def _story_visible(db: Session, story: Story, user: User) -> bool:
    if story.visibility != "private":
        return True
    return story.created_by == user.id


def _story_people(
    db: Session,
    family_id: UUID,
    story_ids: list[UUID],
    user: User,
) -> dict[UUID, list[StoryPersonOut]]:
    if not story_ids:
        return {}
    rows = db.execute(
        select(StoryPerson.story_id, Person)
        .join(Person, Person.id == StoryPerson.person_id)
        .where(
            StoryPerson.family_id == family_id,
            StoryPerson.story_id.in_(story_ids),
        )
        .order_by(Person.last_name, Person.first_name, Person.id)
    ).all()
    person_ids = [person.id for _, person in rows]
    scopes = active_guardian_scopes(db, user.id, family_id, person_ids)
    result: dict[UUID, list[StoryPersonOut]] = {}
    for story_id, person in rows:
        _assert_person_visible(db, person, user)
        if person_is_minor(person) and "view_profile" not in scopes.get(person.id, set()):
            continue
        result.setdefault(story_id, []).append(
            StoryPersonOut.model_validate(person)
        )
    return result


def _validate_story_people(
    db: Session,
    family_id: UUID,
    person_ids: list[UUID],
    user: User,
) -> list[Person]:
    people = []
    for person_id in person_ids:
        person = _person_in_family(db, family_id, person_id)
        _assert_person_visible(db, person, user)
        if person_is_minor(person):
            _require_minor_scope(db, family_id, person, user, "view_profile")
        people.append(person)
    return people


def _story_excerpt(body: str) -> str:
    from app.heritage_links import LINK_TOKEN
    body = LINK_TOKEN.sub("", _STORY_PHOTO_TOKEN.sub("", body))
    normalized = " ".join(body.split())
    return normalized if len(normalized) <= 220 else normalized[:217].rstrip() + "..."


def _archive_visible(archive: Archive, user: User) -> bool:
    return archive.visibility != "private" or archive.created_by == user.id


def _archive_people(
    db: Session,
    family_id: UUID,
    archive_ids: list[UUID],
    user: User,
) -> dict[UUID, list[ArchivePersonOut]]:
    if not archive_ids:
        return {}
    own_link = db.scalar(select(UserPersonLink.person_id).where(UserPersonLink.user_id == user.id))
    rows = db.execute(
        select(ArchivePerson.archive_id, Person)
        .join(Person, Person.id == ArchivePerson.person_id)
        .where(
            ArchivePerson.family_id == family_id,
            ArchivePerson.archive_id.in_(archive_ids),
            or_(
                Person.visibility != "private",
                Person.created_by == user.id,
                Person.id == own_link,
            ),
        )
        .order_by(Person.last_name, Person.first_name, Person.id)
    ).all()
    person_ids = [person.id for _, person in rows]
    scopes = active_guardian_scopes(db, user.id, family_id, person_ids)
    result: dict[UUID, list[ArchivePersonOut]] = {}
    for archive_id, person in rows:
        if person_is_minor(person) and "view_profile" not in scopes.get(person.id, set()):
            continue
        result.setdefault(archive_id, []).append(ArchivePersonOut.model_validate(person))
    return result


def _validate_archive_people(
    db: Session,
    family_id: UUID,
    person_ids: list[UUID],
    user: User,
) -> list[Person]:
    people: list[Person] = []
    for person_id in dict.fromkeys(person_ids):
        person = _person_in_family(db, family_id, person_id)
        _assert_person_visible(db, person, user)
        if person_is_minor(person):
            _require_minor_scope(db, family_id, person, user, "view_profile")
        people.append(person)
    return people


def _archive_out(
    db: Session,
    family_id: UUID,
    archive: Archive,
    user: User,
) -> ArchiveOut:
    people = _archive_people(db, family_id, [archive.id], user).get(archive.id, [])
    author_name = db.scalar(select(User.display_name).where(User.id == archive.created_by))
    return ArchiveOut(
        id=archive.id,
        title=archive.title,
        description=archive.description,
        document_date=archive.document_date,
        place=archive.place,
        visibility=archive.visibility,
        author_id=archive.created_by,
        author_name=author_name or "Нэргүй хэрэглэгч",
        related_people_count=len(people),
        related_people=people,
        created_at=archive.created_at,
        updated_at=archive.updated_at,
    )


@router.get("/{family_id}/archives", response_model=ArchiveListPage)
def list_archives(
    family_id: UUID,
    q: str | None = Query(default=None, max_length=120),
    document_date: date | None = Query(default=None),
    year: int | None = Query(default=None, ge=1, le=9998),
    media_type: Literal["all", "image", "text"] = "all",
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=12, ge=1, le=50),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    conditions = [
        Archive.family_id == family_id,
        or_(Archive.visibility != "private", Archive.created_by == user.id),
    ]
    has_image = Archive.description.contains("[[photo:")
    if media_type == "image":
        conditions.append(has_image)
    elif media_type == "text":
        conditions.append(or_(Archive.description.is_(None), ~has_image))
    query = q.strip() if q else ""
    if query:
        pattern = f"%{query}%"
        conditions.append(or_(Archive.title.ilike(pattern), Archive.description.ilike(pattern)))
    if document_date is not None:
        conditions.append(Archive.document_date == document_date)
    if year is not None:
        conditions.extend([Archive.document_date >= date(year, 1, 1), Archive.document_date < date(year + 1, 1, 1)])

    total = db.scalar(select(func.count()).select_from(Archive).where(*conditions)) or 0
    archives = list(
        db.scalars(
            select(Archive)
            .where(*conditions)
            .order_by(
                Archive.document_date.desc().nullslast(),
                Archive.created_at.desc(),
                Archive.id,
            )
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
    )
    author_ids = [item.created_by for item in archives]
    authors = (
        {
            user_id: name
            for user_id, name in db.execute(
                select(User.id, User.display_name).where(User.id.in_(author_ids))
            ).all()
        }
        if author_ids
        else {}
    )
    people = _archive_people(db, family_id, [item.id for item in archives], user)
    items = [
        ArchiveListItem(
            id=item.id,
            title=item.title,
            description=_STORY_PHOTO_TOKEN.sub("", item.description or "").strip() or None,
            media_type="image" if _STORY_PHOTO_TOKEN.search(item.description or "") else "text",
            document_date=item.document_date,
            place=item.place,
            visibility=item.visibility,
            author_id=item.created_by,
            author_name=authors.get(item.created_by, "Нэргүй хэрэглэгч"),
            related_people_count=len(people.get(item.id, [])),
            created_at=item.created_at,
            updated_at=item.updated_at,
        )
        for item in archives
    ]
    return ArchiveListPage(
        items=items,
        page=page,
        page_size=page_size,
        total=total,
        has_next=(page * page_size) < total,
    )


@router.post("/{family_id}/archives", response_model=ArchiveOut, status_code=201)
def create_archive(
    family_id: UUID,
    body: ArchiveInput,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _require_work_scope(db, family_id, user, "manage_content")
    _validate_story_photos(db, family_id, user, body.description or "", body.visibility)
    people = _validate_archive_people(db, family_id, body.person_ids, user)
    archive = Archive(
        family_id=family_id,
        title=body.title.strip(),
        description=body.description.strip() if body.description else None,
        document_date=body.document_date,
        place=body.place.strip() if body.place else None,
        visibility=body.visibility,
        created_by=user.id,
    )
    db.add(archive)
    db.flush()
    for person in people:
        db.add(ArchivePerson(archive_id=archive.id, family_id=family_id, person_id=person.id))
    _audit(db, user, family_id, "archive.created", "archive", archive.id)
    _commit(db, "Ижил архивийн холбоос давхар үүссэн байна.")
    return _archive_out(db, family_id, archive, user)


@router.get("/{family_id}/archives/{archive_id}", response_model=ArchiveOut)
def get_archive(
    family_id: UUID,
    archive_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    archive = db.scalar(
        select(Archive).where(Archive.id == archive_id, Archive.family_id == family_id)
    )
    if archive is None or not _archive_visible(archive, user):
        raise HTTPException(status_code=404, detail="Архив олдсонгүй.")
    return _archive_out(db, family_id, archive, user)


@router.put("/{family_id}/archives/{archive_id}", response_model=ArchiveOut)
def update_archive(
    family_id: UUID,
    archive_id: UUID,
    body: ArchiveInput,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    member = _require_work_scope(db, family_id, user, "manage_content")
    archive = db.scalar(
        select(Archive).where(Archive.id == archive_id, Archive.family_id == family_id)
    )
    if archive is None or not _archive_visible(archive, user):
        raise HTTPException(status_code=404, detail="Архив олдсонгүй.")
    _validate_story_photos(db, family_id, user, body.description or "", body.visibility)
    if member.role not in {"owner", "editor"}:
        existing_ids = list(db.scalars(select(ArchivePerson.person_id).where(ArchivePerson.archive_id == archive.id)).all())
        _validate_archive_people(db, family_id, existing_ids, user)
    people = _validate_archive_people(db, family_id, body.person_ids, user)
    archive.title = body.title.strip()
    archive.description = body.description.strip() if body.description else None
    archive.document_date = body.document_date
    archive.place = body.place.strip() if body.place else None
    archive.visibility = body.visibility
    archive.updated_at = datetime.now(UTC)
    db.execute(delete(ArchivePerson).where(ArchivePerson.archive_id == archive.id))
    for person in people:
        db.add(ArchivePerson(archive_id=archive.id, family_id=family_id, person_id=person.id))
    _audit(db, user, family_id, "archive.updated", "archive", archive.id)
    _commit(db, "Ижил архивийн холбоос давхар үүссэн байна.")
    return _archive_out(db, family_id, archive, user)


@router.delete("/{family_id}/archives/{archive_id}", status_code=204)
def delete_archive(
    family_id: UUID,
    archive_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    member = _require_work_scope(db, family_id, user, "manage_content")
    archive = db.scalar(
        select(Archive).where(Archive.id == archive_id, Archive.family_id == family_id)
    )
    if archive is None or not _archive_visible(archive, user):
        raise HTTPException(status_code=404, detail="Архив олдсонгүй.")
    if member.role not in {"owner", "editor"}:
        existing_ids = list(db.scalars(select(ArchivePerson.person_id).where(ArchivePerson.archive_id == archive.id)).all())
        _validate_archive_people(db, family_id, existing_ids, user)
    _audit(db, user, family_id, "archive.deleted", "archive", archive.id)
    db.delete(archive)
    db.commit()
    return Response(status_code=204)


@router.get("/{family_id}/persons/{person_id}/archives", response_model=ArchiveListPage)
def list_person_archives(
    family_id: UUID,
    person_id: UUID,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=5, ge=1, le=50),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    if person_is_minor(person):
        _require_minor_scope(db, family_id, person, user, "view_profile")
    archive_ids = select(ArchivePerson.archive_id).where(
        ArchivePerson.family_id == family_id,
        ArchivePerson.person_id == person_id,
    )
    conditions = [
        Archive.family_id == family_id,
        Archive.id.in_(archive_ids),
        or_(Archive.visibility != "private", Archive.created_by == user.id),
    ]
    total = db.scalar(select(func.count()).select_from(Archive).where(*conditions)) or 0
    archives = list(
        db.scalars(
            select(Archive)
            .where(*conditions)
            .order_by(Archive.document_date.desc().nullslast(), Archive.created_at.desc(), Archive.id)
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
    )
    author_ids = [item.created_by for item in archives]
    authors = (
        {
            user_id: name
            for user_id, name in db.execute(
                select(User.id, User.display_name).where(User.id.in_(author_ids))
            ).all()
        }
        if author_ids
        else {}
    )
    people = _archive_people(db, family_id, [item.id for item in archives], user)
    return ArchiveListPage(
        items=[
            ArchiveListItem(
                id=item.id,
                title=item.title,
                description=item.description,
                document_date=item.document_date,
                place=item.place,
                visibility=item.visibility,
                author_id=item.created_by,
                author_name=authors.get(item.created_by, "Нэргүй хэрэглэгч"),
                related_people_count=len(people.get(item.id, [])),
                created_at=item.created_at,
                updated_at=item.updated_at,
            )
            for item in archives
        ],
        page=page,
        page_size=page_size,
        total=total,
        has_next=(page * page_size) < total,
    )


@router.get("/{family_id}/stories", response_model=StoryListPage)
def list_stories(
    family_id: UUID,
    q: str | None = Query(default=None, max_length=120),
    person_id: UUID | None = Query(default=None),
    year: int | None = Query(default=None, ge=1, le=9998),
    event_date: date | None = Query(default=None),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=12, ge=1, le=50),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    conditions = [
        Story.family_id == family_id,
        or_(Story.visibility != "private", Story.created_by == user.id),
    ]
    query = q.strip() if q else ""
    if query:
        pattern = f"%{query}%"
        conditions.append(or_(Story.title.ilike(pattern), Story.body.ilike(pattern)))
    if year is not None:
        conditions.extend([Story.event_date >= date(year, 1, 1), Story.event_date < date(year + 1, 1, 1)])
    if event_date is not None:
        conditions.append(Story.event_date == event_date)
    if person_id is not None:
        person = _person_in_family(db, family_id, person_id)
        _assert_person_visible(db, person, user)
        if person_is_minor(person):
            _require_minor_scope(db, family_id, person, user, "view_profile")
        conditions.append(
            Story.id.in_(
                select(StoryPerson.story_id).where(
                    StoryPerson.family_id == family_id,
                    StoryPerson.person_id == person_id,
                )
            )
        )
    total = db.scalar(select(func.count()).select_from(Story).where(*conditions)) or 0
    stories = list(
        db.scalars(
            select(Story)
            .where(*conditions)
            .order_by(Story.event_date.desc().nullslast(), Story.created_at.desc(), Story.id)
            .offset((page - 1) * page_size)
            .limit(page_size)
        ).all()
    )
    author_ids = [story.created_by for story in stories]
    authors = {
        user_id: name
        for user_id, name in db.execute(
            select(User.id, User.display_name).where(User.id.in_(author_ids))
        ).all()
    } if author_ids else {}
    people = _story_people(db, family_id, [story.id for story in stories], user)
    items = [
        StoryListItem(
            id=story.id,
            title=story.title,
            excerpt=_story_excerpt(story.body),
            event_date=story.event_date,
            place=story.place,
            visibility=story.visibility,
            author_id=story.created_by,
            author_name=authors.get(story.created_by, "Нэргүй хэрэглэгч"),
            related_people_count=len(people.get(story.id, [])),
            created_at=story.created_at,
            updated_at=story.updated_at,
        )
        for story in stories
    ]
    return StoryListPage(
        items=items,
        page=page,
        page_size=page_size,
        total=total,
        has_next=(page * page_size) < total,
    )


@router.post("/{family_id}/stories", response_model=StoryOut, status_code=201)
def create_story(
    family_id: UUID,
    body: StoryInput,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    people = _validate_story_people(db, family_id, body.person_ids, user)
    _validate_story_photos(db, family_id, user, body.body, body.visibility)
    story = Story(
        family_id=family_id,
        title=body.title.strip(),
        body=body.body.strip(),
        event_date=body.event_date,
        place=body.place.strip() if body.place else None,
        visibility=body.visibility,
        created_by=user.id,
    )
    db.add(story)
    db.flush()
    for person in people:
        db.add(StoryPerson(story_id=story.id, family_id=family_id, person_id=person.id))
    _audit(db, user, family_id, "story.created", "story", story.id)
    _commit(db, "Ижил түүхийн холбоос давхар үүссэн байна.")
    return StoryOut(
        id=story.id,
        title=story.title,
        excerpt=_story_excerpt(story.body),
        body=story.body,
        event_date=story.event_date,
        place=story.place,
        visibility=story.visibility,
        author_id=story.created_by,
        author_name=user.display_name,
        related_people_count=len(people),
        related_people=[StoryPersonOut.model_validate(person) for person in people],
        created_at=story.created_at,
        updated_at=story.updated_at,
    )


@router.get("/{family_id}/stories/{story_id}", response_model=StoryOut)
def get_story(
    family_id: UUID,
    story_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    story = db.scalar(select(Story).where(Story.id == story_id, Story.family_id == family_id))
    if story is None or not _story_visible(db, story, user):
        raise HTTPException(status_code=404, detail="Түүх олдсонгүй.")
    people = _story_people(db, family_id, [story.id], user).get(story.id, [])
    author_name = db.scalar(select(User.display_name).where(User.id == story.created_by)) or "Нэргүй хэрэглэгч"
    return StoryOut(
        id=story.id,
        title=story.title,
        excerpt=_story_excerpt(story.body),
        body=story.body,
        event_date=story.event_date,
        place=story.place,
        visibility=story.visibility,
        author_id=story.created_by,
        author_name=author_name,
        related_people_count=len(people),
        related_people=people,
        created_at=story.created_at,
        updated_at=story.updated_at,
    )


@router.put("/{family_id}/stories/{story_id}", response_model=StoryOut)
def update_story(
    family_id: UUID,
    story_id: UUID,
    body: StoryPatch,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    story = db.scalar(select(Story).where(Story.id == story_id, Story.family_id == family_id))
    if story is None or not _story_visible(db, story, user):
        raise HTTPException(status_code=404, detail="Түүх олдсонгүй.")
    member: FamilyMember | None
    if story.created_by != user.id:
        member = _require_work_scope(db, family_id, user, "manage_content")
    else:
        member = db.scalar(
            select(FamilyMember).where(
                FamilyMember.family_id == family_id, FamilyMember.user_id == user.id
            )
        )
    if member is None or member.role not in {"owner", "editor"}:
        existing_ids = list(db.scalars(select(StoryPerson.person_id).where(StoryPerson.story_id == story.id)).all())
        _validate_story_people(db, family_id, existing_ids, user)
    updates = body.model_dump(exclude_unset=True, exclude={"person_ids"})
    _validate_story_photos(
        db, family_id, user,
        str(updates["body"]) if updates.get("body") is not None else story.body,
        str(updates["visibility"]) if updates.get("visibility") is not None else story.visibility,
    )
    if "title" in updates and updates["title"] is not None:
        updates["title"] = updates["title"].strip()
    if "body" in updates and updates["body"] is not None:
        updates["body"] = updates["body"].strip()
    if updates.get("place"):
        updates["place"] = updates["place"].strip()
    for field, value in updates.items():
        setattr(story, field, value)
    if body.person_ids is not None:
        tagged_people = _validate_story_people(db, family_id, body.person_ids, user)
        db.execute(delete(StoryPerson).where(StoryPerson.story_id == story.id))
        for person in tagged_people:
            db.add(StoryPerson(story_id=story.id, family_id=family_id, person_id=person.id))
    story.updated_at = datetime.now(UTC)
    _audit(db, user, family_id, "story.updated", "story", story.id)
    _commit(db, "Ижил түүхийн холбоос давхар үүссэн байна.")
    story_people = _story_people(db, family_id, [story.id], user).get(story.id, [])
    author_name = db.scalar(select(User.display_name).where(User.id == story.created_by)) or "Нэргүй хэрэглэгч"
    return StoryOut(
        id=story.id,
        title=story.title,
        excerpt=_story_excerpt(story.body),
        body=story.body,
        event_date=story.event_date,
        place=story.place,
        visibility=story.visibility,
        author_id=story.created_by,
        author_name=author_name,
        related_people_count=len(story_people),
        related_people=story_people,
        created_at=story.created_at,
        updated_at=story.updated_at,
    )


@router.delete("/{family_id}/stories/{story_id}", status_code=204)
def delete_story(
    family_id: UUID,
    story_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    story = db.scalar(select(Story).where(Story.id == story_id, Story.family_id == family_id))
    if story is None or not _story_visible(db, story, user):
        raise HTTPException(status_code=404, detail="Түүх олдсонгүй.")
    member: FamilyMember | None
    if story.created_by != user.id:
        member = _require_work_scope(db, family_id, user, "manage_content")
    else:
        member = db.scalar(
            select(FamilyMember).where(
                FamilyMember.family_id == family_id, FamilyMember.user_id == user.id
            )
        )
    if member is None or member.role not in {"owner", "editor"}:
        existing_ids = list(db.scalars(select(StoryPerson.person_id).where(StoryPerson.story_id == story.id)).all())
        _validate_story_people(db, family_id, existing_ids, user)
    _audit(db, user, family_id, "story.deleted", "story", story.id)
    db.delete(story)
    db.commit()
    return Response(status_code=204)


@router.post("/{family_id}/memories", status_code=201)
def create_memory(
    family_id: UUID,
    body: MemoryInput,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    from app.heritage_links import validate_content_links
    validate_content_links(db, family_id, user, body.description)
    for person_id in body.person_ids:
        person = _person_in_family(db, family_id, person_id)
        _assert_person_visible(db, person, user)
        _require_minor_scope(db, family_id, person, user, "manage_memories")
    memory = Memory(
        family_id=family_id,
        title=body.title.strip(),
        description=body.description,
        memory_date=body.memory_date,
        visibility=body.visibility,
        created_by=user.id,
    )
    db.add(memory)
    db.flush()
    for person_id in set(body.person_ids):
        db.add(MemoryPersonTag(memory_id=memory.id, person_id=person_id))
    _audit(db, user, family_id, "memory.created", "memory", memory.id)
    db.commit()
    return {
        "id": memory.id,
        "title": memory.title,
        "description": memory.description,
        "memory_date": memory.memory_date,
        "visibility": memory.visibility,
        "person_ids": list(set(body.person_ids)),
        "created_at": memory.created_at,
    }


@router.get("/{family_id}/persons/{person_id}/memories")
def list_person_memories(
    family_id: UUID,
    person_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return the existing family Memory list contract scoped to one visible Person."""
    _member(db, family_id, user)
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    if person_is_minor(person):
        _require_minor_scope(db, family_id, person, user, "manage_memories")

    memory_ids = select(MemoryPersonTag.memory_id).where(
        MemoryPersonTag.person_id == person_id,
    )
    memories = list(
        db.scalars(
            select(Memory)
            .where(
                Memory.family_id == family_id,
                Memory.id.in_(memory_ids),
                or_(Memory.visibility != "private", Memory.created_by == user.id),
            )
            .order_by(Memory.memory_date.desc())
        ).all()
    )
    visible_ids = _memory_visible_to_member(
        db, family_id, user, [item.id for item in memories]
    )
    visible_memories = [item for item in memories if item.id in visible_ids]
    visible_memory_ids = [item.id for item in visible_memories]
    own_link = db.scalar(
        select(UserPersonLink.person_id).where(UserPersonLink.user_id == user.id)
    )
    tagged = (
        db.execute(
            select(
                MemoryPersonTag.memory_id,
                MemoryPersonTag.person_id,
                Person.first_name,
                Person.last_name,
                Person.middle_name,
            )
            .join(Person, Person.id == MemoryPersonTag.person_id)
            .join(FamilyPerson, FamilyPerson.person_id == Person.id)
            .where(
                MemoryPersonTag.memory_id.in_(visible_memory_ids),
                FamilyPerson.family_id == family_id,
                or_(
                    Person.visibility != "private",
                    Person.created_by == user.id,
                    Person.id == own_link,
                ),
            )
            .order_by(MemoryPersonTag.memory_id, Person.last_name, Person.first_name)
        ).all()
        if visible_memory_ids
        else []
    )
    names_by_memory: dict[UUID, list[str]] = {}
    ids_by_memory: dict[UUID, list[UUID]] = {}
    for memory_id, tagged_person_id, first_name, last_name, middle_name in tagged:
        ids_by_memory.setdefault(memory_id, []).append(tagged_person_id)
        names_by_memory.setdefault(memory_id, []).append(
            " ".join(part for part in (last_name, first_name, middle_name) if part)
        )

    return [
        {
            "id": item.id,
            "title": item.title,
            "description": item.description,
            "memory_date": item.memory_date,
            "visibility": item.visibility,
            "person_ids": ids_by_memory.get(item.id, []),
            "person_names": names_by_memory.get(item.id, []),
            "created_at": item.created_at,
        }
        for item in visible_memories
    ]



@router.get("/{family_id}/memories/{memory_id}")
def get_memory(
    family_id: UUID,
    memory_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    member, _ = _member(db, family_id, user)
    memory = db.scalar(select(Memory).where(Memory.id == memory_id, Memory.family_id == family_id))
    if memory is None or (memory.visibility == "private" and memory.created_by != user.id):
        raise HTTPException(status_code=404, detail="Дурсамж олдсонгүй.")
    tag_ids = list(
        db.scalars(
            select(MemoryPersonTag.person_id).where(MemoryPersonTag.memory_id == memory_id)
        ).all()
    )
    own_link = db.scalar(select(UserPersonLink.person_id).where(UserPersonLink.user_id == user.id))
    tagged_people = db.execute(
        select(Person.id, Person.first_name, Person.last_name, Person.middle_name)
        .join(MemoryPersonTag, MemoryPersonTag.person_id == Person.id)
        .join(FamilyPerson, FamilyPerson.person_id == Person.id)
        .where(
            MemoryPersonTag.memory_id == memory_id,
            FamilyPerson.family_id == family_id,
            or_(Person.visibility != "private", Person.created_by == user.id, Person.id == own_link),
        )
        .order_by(Person.last_name, Person.first_name, Person.middle_name)
    ).all()
    try:
        _assert_memory_minor_scopes(db, family_id, user, tag_ids)
    except HTTPException as error:
        if error.status_code == 403:
            raise HTTPException(status_code=404, detail="Дурсамж олдсонгүй.") from error
        raise
    from app.memory_photos import _visible_memory_photo_page

    photo_page = _visible_memory_photo_page(db, family_id, user, memory, 1, 24)
    author_name = db.scalar(select(User.display_name).where(User.id == memory.created_by))
    return {
        "id": memory.id,
        "title": memory.title,
        "description": memory.description,
        "memory_date": memory.memory_date,
        "visibility": memory.visibility,
        "person_ids": [person_id for person_id, *_ in tagged_people],
        "person_names": [
            " ".join(part for part in (last_name, first_name, middle_name) if part)
            for _person_id, first_name, last_name, middle_name in tagged_people
        ],
        "created_at": memory.created_at,
        "author_name": author_name or "Гэр бүлийн гишүүн",
        "can_edit": member.role in {"owner", "editor"} or memory.created_by == user.id,
        "photos": photo_page["items"],
        "photos_page": photo_page["page"],
        "photos_page_size": photo_page["page_size"],
        "photos_total": photo_page["total"],
        "photos_has_next": photo_page["has_next"],
    }


@router.patch("/{family_id}/memories/{memory_id}")
def update_memory(
    family_id: UUID,
    memory_id: UUID,
    body: MemoryInput,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    member, _ = _member(db, family_id, user)
    memory = db.scalar(select(Memory).where(Memory.id == memory_id, Memory.family_id == family_id))
    if memory is None:
        raise HTTPException(status_code=404, detail="Дурсамж олдсонгүй.")
    if memory.visibility == "private" and memory.created_by != user.id:
        raise HTTPException(status_code=404, detail="Дурсамж олдсонгүй.")
    if not _can_manage_content(db, member, user, memory.created_by):
        raise HTTPException(status_code=403, detail="Дурсамж засах эрхгүй.")
    from app.heritage_links import validate_content_links
    validate_content_links(db, family_id, user, body.description)
    existing_person_ids = list(
        db.scalars(
            select(MemoryPersonTag.person_id).where(MemoryPersonTag.memory_id == memory_id)
        ).all()
    )
    _assert_memory_minor_scopes(db, family_id, user, existing_person_ids)
    for person_id in body.person_ids:
        person = _person_in_family(db, family_id, person_id)
        _assert_person_visible(db, person, user)
        _require_minor_scope(db, family_id, person, user, "manage_memories")
    for key in ("title", "description", "memory_date", "visibility"):
        setattr(memory, key, getattr(body, key))
    db.execute(delete(MemoryPersonTag).where(MemoryPersonTag.memory_id == memory_id))
    db.add_all(
        MemoryPersonTag(memory_id=memory_id, person_id=person_id)
        for person_id in set(body.person_ids)
    )
    _audit(db, user, family_id, "memory.updated", "memory", memory_id)
    db.commit()
    return get_memory(family_id, memory_id, user, db)


@router.delete("/{family_id}/memories/{memory_id}", status_code=204)
def delete_memory(
    family_id: UUID,
    memory_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    storage: ObjectStorage = Depends(get_storage),
):
    from app.memory_photos import delete_memory_photos
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    member, _ = _member(db, family_id, user)
    memory = db.scalar(select(Memory).where(Memory.id == memory_id, Memory.family_id == family_id))
    if memory is None:
        raise HTTPException(status_code=404, detail="Дурсамж олдсонгүй.")
    if memory.visibility == "private" and memory.created_by != user.id:
        raise HTTPException(status_code=404, detail="Дурсамж олдсонгүй.")
    if not _can_manage_content(db, member, user, memory.created_by):
        raise HTTPException(status_code=403, detail="Дурсамж устгах эрхгүй.")
    tag_ids = list(
        db.scalars(
            select(MemoryPersonTag.person_id).where(MemoryPersonTag.memory_id == memory_id)
        ).all()
    )
    _assert_memory_minor_scopes(db, family_id, user, tag_ids)
    delete_memory_photos(db, storage, family_id, memory_id, user)
    # Photo cleanup commits independently; reauthorize before deleting memory.
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    member, _ = _member(db, family_id, user)
    if not _can_manage_content(db, member, user, memory.created_by):
        raise HTTPException(status_code=403, detail="Дурсамж устгах эрхгүй.")
    _audit(db, user, family_id, "memory.deleted", "memory", memory_id)
    db.delete(memory)
    db.commit()
    return Response(status_code=204)


@router.get("/{family_id}/audit")
def family_audit(
    family_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _require_admin_scope(db, family_id, user, "view_audit")
    entries = db.scalars(
        select(AuditLog)
        .where(AuditLog.family_id == family_id)
        .order_by(AuditLog.created_at.desc())
        .limit(100)
    ).all()
    return [
        {
            "id": entry.id,
            "actor_id": entry.actor_id,
            "action": entry.action,
            "target_type": entry.target_type,
            "target_id": entry.target_id,
            "created_at": entry.created_at,
        }
        for entry in entries
    ]


@router.get("/{family_id}/invitations", response_model=list[InvitationOut])
def list_pending_invitations(
    family_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return pending invitations, without exposing token material."""
    member = _require_admin_scope(db, family_id, user, "manage_members")
    now = datetime.now(UTC)
    invitations = db.scalars(
        select(Invitation)
        .where(
            Invitation.family_id == family_id,
            Invitation.role.in_(("member", "editor") if member.role == "owner" else ("member",)),
            Invitation.accepted_at.is_(None),
            Invitation.revoked_at.is_(None),
            Invitation.expires_at > now,
        )
        .order_by(Invitation.created_at.desc(), Invitation.id)
    ).all()
    return [
        InvitationOut(
            id=invitation.id,
            email=invitation.invited_email,
            role=invitation.role,
            expires_at=invitation.expires_at,
            created_at=invitation.created_at,
        )
        for invitation in invitations
    ]


@router.post("/{family_id}/invitations", status_code=201)
def create_invitation(
    family_id: UUID,
    body: InvitationCreate,
    request: Request,
    email_provider: EmailProvider = Depends(get_email_provider),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    member = _require_admin_scope(db, family_id, user, "manage_members")
    if member.role != "owner" and body.role != "member":
        raise HTTPException(status_code=403, detail="Зөвхөн эзэмшигч editor урьж болно.")
    email = normalize_email(str(body.email))
    if not _consume_otp_rate(db, "invitation-recipient", email, 5):
        raise HTTPException(
            status_code=429, detail="Хэт олон урилга илгээлээ. Түр хүлээгээд дахин оролдоно уу."
        )
    if not _consume_otp_rate(db, "invitation-owner", str(user.id), 10):
        raise HTTPException(
            status_code=429, detail="Хэт олон урилга илгээлээ. Түр хүлээгээд дахин оролдоно уу."
        )
    if not _consume_otp_rate(db, "invitation-ip", _normalized_ip(request), 20):
        raise HTTPException(
            status_code=429, detail="Хэт олон урилга илгээлээ. Түр хүлээгээд дахин оролдоно уу."
        )
    # Throttle updates commit independently. Reauthorize under the family lock
    # after those commits so a completed grant revocation cannot be bypassed.
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    member = _require_admin_scope(db, family_id, user, "manage_members")
    if member.role != "owner" and body.role != "member":
        raise HTTPException(status_code=403, detail="Зөвхөн эзэмшигч editor урьж болно.")
    now = datetime.now(UTC)
    pending = db.scalar(
        select(Invitation.id)
        .where(
            Invitation.family_id == family_id,
            Invitation.invited_email == email,
            Invitation.accepted_at.is_(None),
            Invitation.revoked_at.is_(None),
            Invitation.expires_at > now,
        )
    )
    if pending is not None:
        raise HTTPException(status_code=409, detail="Энэ хаяг руу идэвхтэй урилга аль хэдийн байна.")

    existing_user = db.scalar(select(User).where(User.email == email))
    if existing_user and db.scalar(
        select(FamilyMember.id).where(
            FamilyMember.family_id == family_id, FamilyMember.user_id == existing_user.id
        )
    ):
        raise HTTPException(status_code=409, detail="Энэ хэрэглэгч гэр бүлийн гишүүн байна.")
    raw_token = secrets.token_urlsafe(32)
    invitation = Invitation(
        family_id=family_id,
        invited_email=email,
        role=body.role,
        token_hash=hashlib.sha256(raw_token.encode()).hexdigest(),
        invited_by=user.id,
        expires_at=now + timedelta(days=7),
    )
    db.add(invitation)
    try:
        db.flush()
    except IntegrityError as error:
        constraint_name = getattr(getattr(error.orig, "diag", None), "constraint_name", None)
        if constraint_name != "uq_invitation_active_family_email" and "uq_invitation_active_family_email" not in str(error.orig):
            db.rollback()
            raise
        db.rollback()
        raise HTTPException(
            status_code=409,
            detail="Энэ хаяг руу идэвхтэй урилга аль хэдийн байна.",
        ) from error
    _audit(db, user, family_id, "invitation.created", "invitation", invitation.id)
    db.commit()
    family = db.get(Family, family_id)
    if family is None:
        raise HTTPException(status_code=503, detail="Урилгын гэр бүл олдсонгүй.")
    settings = get_settings()
    link = f"{settings.email_public_base_url.rstrip('/')}/invite#token={raw_token}"
    try:
        email_provider.send_invitation_email(invitation.invited_email, family.name, link)
    except EmailDeliveryError as error:
        invitation.revoked_at = datetime.now(UTC)
        _audit(db, user, family_id, "invitation.email_failed", "invitation", invitation.id)
        db.commit()
        raise HTTPException(
            status_code=503, detail="Урилгын имэйл илгээж чадсангүй. Дахин оролдоно уу."
        ) from error
    _audit(db, user, family_id, "invitation.sent", "invitation", invitation.id)
    db.commit()
    return {
        "id": invitation.id,
        "email": invitation.invited_email,
        "role": invitation.role,
        "expires_at": invitation.expires_at,
        "delivery": "sent",
    }


@router.delete("/{family_id}/invitations/{invitation_id}", status_code=204)
def revoke_invitation(
    family_id: UUID,
    invitation_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    member = _require_admin_scope(db, family_id, user, "manage_members")
    invitation = db.scalar(
        select(Invitation)
        .where(Invitation.id == invitation_id, Invitation.family_id == family_id)
        .with_for_update()
    )
    if (
        invitation is None
        or invitation.accepted_at is not None
        or invitation.revoked_at is not None
        or (member.role != "owner" and invitation.role != "member")
    ):
        raise HTTPException(status_code=404, detail="Урилга олдсонгүй.")
    invitation.revoked_at = datetime.now(UTC)
    _audit(db, user, family_id, "invitation.revoked", "invitation", invitation.id)
    db.commit()
    return Response(status_code=204)


@invitations_router.post("/accept")
def accept_invitation(
    body: InvitationAccept,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    token_hash = hashlib.sha256(body.token.encode()).hexdigest()
    invitation = db.scalar(
        select(Invitation)
        .where(
            Invitation.token_hash == token_hash,
            Invitation.revoked_at.is_(None),
            Invitation.expires_at > datetime.now(UTC),
        )
        .with_for_update()
    )
    if invitation is None:
        raise HTTPException(status_code=404, detail="Урилга хүчингүй эсвэл хугацаа дууссан байна.")
    if not user.email or normalize_email(user.email) != invitation.invited_email:
        raise HTTPException(status_code=403, detail="Энэ урилга өөр имэйл хаягт зориулагдсан.")
    verified_identity = db.scalar(
        select(LoginIdentity.id).where(
            LoginIdentity.user_id == user.id,
            LoginIdentity.provider == "email",
            LoginIdentity.normalized_identifier == invitation.invited_email,
            LoginIdentity.verified_at.is_not(None),
            LoginIdentity.disabled_at.is_(None),
        )
    )
    if user.email_verified_at is None and verified_identity is None:
        raise HTTPException(
            status_code=403, detail="Урилгыг авахын өмнө имэйлээ баталгаажуулна уу."
        )
    family = db.get(Family, invitation.family_id)
    if family is None or family.archived_at is not None:
        raise HTTPException(status_code=404, detail="Гэр бүл олдсонгүй.")
    member = db.scalar(
        select(FamilyMember).where(
            FamilyMember.family_id == invitation.family_id, FamilyMember.user_id == user.id
        )
    )
    if invitation.accepted_at is not None:
        if member is None:
            raise HTTPException(status_code=409, detail="Урилгыг ашигласан бөгөөд гэр бүлийн эрх өөрчлөгдсөн байна.")
        return {"family_id": invitation.family_id, "role": member.role}
    if member is not None:
        raise HTTPException(status_code=409, detail="Та энэ гэр бүлийн гишүүн байна.")
    invitation.accepted_at = datetime.now(UTC)
    db.add(FamilyMember(family_id=invitation.family_id, user_id=user.id, role=invitation.role))
    _audit(db, user, invitation.family_id, "invitation.accepted", "invitation", invitation.id)
    _commit(db, "Урилгыг ашиглах боломжгүй байна.")
    return {"family_id": invitation.family_id, "role": invitation.role}


@router.get("/{family_id}/root", response_model=FamilyRootOut)
def get_family_root(
    family_id: UUID, user: User = Depends(get_current_user), db: Session = Depends(get_db)
):
    _, family = _member(db, family_id, user)
    if family.root_person_id:
        _assert_person_visible(db, _person_in_family(db, family_id, family.root_person_id), user)
    return FamilyRootOut(person_id=family.root_person_id)


@router.put("/{family_id}/root", response_model=FamilyRootOut)
def set_family_root(
    family_id: UUID, body: FamilyRootInput,
    user: User = Depends(get_current_user), db: Session = Depends(get_db),
):
    _, family = _member(db, family_id, user, {"owner"})
    person = _person_in_family(db, family_id, body.person_id)
    _assert_person_visible(db, person, user)
    if person.visibility == "private" or person_is_minor(person):
        raise HTTPException(status_code=422, detail="Удмын эх бүх эрхтэй гишүүнд харагдах насанд хүрсэн хүн байх ёстой.")
    if family.root_person_id is not None and family.root_person_id != person.id:
        raise HTTPException(status_code=409, detail="Удмын эхийг солиход тусгай хяналт шаардлагатай.")
    if family.root_person_id is None:
        family.root_person_id = person.id
        _audit(db, user, family_id, "family.lineage_root_set", "person", person.id)
        db.commit()
    return FamilyRootOut(person_id=person.id)


@router.get("/{family_id}/tree", response_model=TreeOut)
def family_tree(
    family_id: UUID,
    person_id: UUID | None = Query(default=None, description="Контекстийн гол хүн."),
    depth: int = Query(default=2, ge=0, le=10, description="Холбооны гүн, хамгийн ихдээ 10."),
    scope: str = Query(default="context", pattern="^(context|all|family)$"),
    direction: str = Query(default="both", pattern="^(both|descendants)$"),
    node_limit: int = Query(default=300, ge=1, le=1000),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return an authorized bounded tree, with an explicit maximum of 1,000 people."""
    _, family = _member(db, family_id, user)
    if user.__dict__.get("_has_cached_person_id"):
        own_person_id = cast(UUID | None, user.__dict__.get("_cached_person_id"))
    else:
        own_person_id = db.scalar(
            select(UserPersonLink.person_id).where(UserPersonLink.user_id == user.id)
        )

    visibility_clause = (
        or_(
            Person.visibility != "private",
            Person.created_by == user.id,
            Person.id == own_person_id,
        )
        if own_person_id is not None
        else or_(
            Person.visibility != "private",
            Person.created_by == user.id,
        )
    )
    bulk_limit = 2000
    preloaded_family_rows = list(
        db.scalars(
            select(Person)
            .join(FamilyPerson, FamilyPerson.person_id == Person.id)
            .where(FamilyPerson.family_id == family_id, visibility_clause)
            .order_by(Person.search_last_name, Person.search_first_name, Person.id)
            .limit(bulk_limit + 1)
        ).all()
    )
    use_bulk_memory = len(preloaded_family_rows) <= bulk_limit
    visible_by_id: dict[UUID, Person] = (
        {row.id: row for row in preloaded_family_rows} if use_bulk_memory else {}
    )

    if own_person_id is None:
        linked_person_id: UUID | None = None
    elif use_bulk_memory and own_person_id in visible_by_id:
        linked_person_id = own_person_id
    else:
        linked_person_id = db.scalar(
            select(FamilyPerson.person_id).where(
                FamilyPerson.family_id == family_id,
                FamilyPerson.person_id == own_person_id,
            )
        )

    if scope == "family":
        # The family-tree view is the current account's own branch. Shared root
        # ancestry is rendered separately from /shared-lineage and must not make
        # every root branch appear inside this household view.
        person_id = linked_person_id
    elif person_id is None:
        fallback_first = (
            preloaded_family_rows[0].id
            if use_bulk_memory and preloaded_family_rows
            else (
                None
                if use_bulk_memory
                else db.scalar(
                    select(Person.id)
                    .join(FamilyPerson, FamilyPerson.person_id == Person.id)
                    .where(
                        FamilyPerson.family_id == family_id,
                        or_(Person.visibility != "private", Person.created_by == user.id),
                    )
                    .order_by(Person.search_last_name, Person.search_first_name, Person.id)
                    .limit(1)
                )
            )
        )
        person_id = family.root_person_id or linked_person_id or fallback_first
    if person_id is None:
        return {
            "root_person_id": None,
            "lineage_root_person_id": linked_person_id if scope == "family" else family.root_person_id,
            "linked_person_id": linked_person_id,
            "persons": [],
            "parent_child_relationships": [],
            "marriages": [],
            "meta": {"depth": depth, "node_count": 0, "node_limit": node_limit, "truncated": False},
        }

    if use_bulk_memory and person_id in visible_by_id:
        root = visible_by_id[person_id]
    else:
        root = _person_in_family(db, family_id, person_id)
        _assert_person_visible(db, root, user)

    people: dict[UUID, Person] = {root.id: root}
    parent_edges: dict[UUID, ParentChildRelationship] = {}
    marriages: dict[UUID, Marriage] = {}
    truncated = False
    edge_limit = 1200

    if use_bulk_memory:
        all_visible_ids = list(visible_by_id.keys())
        minor_ids = [row.id for row in preloaded_family_rows if person_is_minor(row)]
        scopes = (
            active_guardian_scopes(db, user.id, family_id, minor_ids)
            if minor_ids
            else {}
        )

        def can_view_person(person: Person) -> bool:
            return not person_is_minor(person) or "view_profile" in scopes.get(person.id, set())

        all_parent_rows = (
            list(
                db.scalars(
                    select(ParentChildRelationship)
                    .where(
                        or_(
                            ParentChildRelationship.parent_id.in_(all_visible_ids),
                            ParentChildRelationship.child_id.in_(all_visible_ids),
                        )
                    )
                    .order_by(ParentChildRelationship.id)
                ).all()
            )
            if all_visible_ids and (depth > 0 or scope == "all")
            else []
        )
        all_marriage_rows = (
            list(
                db.scalars(
                    select(Marriage)
                    .where(
                        Marriage.deleted_at.is_(None),
                        or_(
                            Marriage.person_1_id.in_(all_visible_ids),
                            Marriage.person_2_id.in_(all_visible_ids),
                        ),
                    )
                    .order_by(*_marriage_order())
                ).all()
            )
            if all_visible_ids and (depth > 0 or scope in {"all", "family"})
            else []
        )

        if scope == "family":
            ancestor_frontier = {root.id}
            descendant_frontier = {root.id}

            def mem_branch_candidates(candidate_ids: set[UUID]) -> dict[UUID, Person]:
                nonlocal truncated
                if not candidate_ids:
                    return {}
                rows = [row for row in preloaded_family_rows if row.id in candidate_ids]
                if len(rows) > node_limit:
                    truncated = True
                    rows = rows[:node_limit]
                return {row.id: row for row in rows if can_view_person(row)}

            def mem_admit_branch(pid: UUID, allowed: dict[UUID, Person], next_ids: set[UUID]) -> bool:
                nonlocal truncated
                if pid in people:
                    return True
                person = allowed.get(pid)
                if person is None:
                    return False
                if len(people) >= node_limit:
                    truncated = True
                    return False
                people[pid] = person
                next_ids.add(pid)
                return True

            for _level in range(depth):
                if not ancestor_frontier and not descendant_frontier:
                    break
                ancestor_rows = (
                    [e for e in all_parent_rows if e.child_id in ancestor_frontier][: edge_limit + 1]
                    if ancestor_frontier
                    else []
                )
                descendant_rows = (
                    [e for e in all_parent_rows if e.parent_id in descendant_frontier][: edge_limit + 1]
                    if descendant_frontier
                    else []
                )
                if len(ancestor_rows) > edge_limit or len(descendant_rows) > edge_limit:
                    truncated = True
                ancestor_rows = ancestor_rows[:edge_limit]
                descendant_rows = descendant_rows[:edge_limit]
                candidate_ids = {e.parent_id for e in ancestor_rows} | {
                    e.child_id for e in descendant_rows
                }
                allowed = mem_branch_candidates(candidate_ids - people.keys())
                next_ancestors: set[UUID] = set()
                next_descendants: set[UUID] = set()
                for edge in ancestor_rows:
                    if mem_admit_branch(edge.parent_id, allowed, next_ancestors):
                        parent_edges[edge.id] = edge
                for edge in descendant_rows:
                    if mem_admit_branch(edge.child_id, allowed, next_descendants):
                        parent_edges[edge.id] = edge
                ancestor_frontier = next_ancestors
                descendant_frontier = next_descendants

            marriage_rows = [
                m
                for m in all_marriage_rows
                if m.person_1_id in people or m.person_2_id in people
            ][: edge_limit + 1]
            if len(marriage_rows) > edge_limit:
                truncated = True
            marriage_rows = marriage_rows[:edge_limit]
            spouse_ids = {
                m.person_2_id if m.person_1_id in people else m.person_1_id
                for m in marriage_rows
            } - people.keys()
            visible_spouses = mem_branch_candidates(spouse_ids)
            for marriage in marriage_rows:
                spouse_id = (
                    marriage.person_2_id
                    if marriage.person_1_id in people
                    else marriage.person_1_id
                )
                if spouse_id in people or mem_admit_branch(spouse_id, visible_spouses, set()):
                    marriages[marriage.id] = marriage

        elif scope == "all":
            family_rows = [row for row in preloaded_family_rows if row.id != root.id][:node_limit]
            if len(family_rows) >= node_limit:
                truncated = True
                family_rows = family_rows[: node_limit - 1]
            people.update({row.id: row for row in family_rows if can_view_person(row)})
            visible_ids = set(people)
            if visible_ids:
                parent_rows = [
                    e
                    for e in all_parent_rows
                    if e.parent_id in visible_ids and e.child_id in visible_ids
                ][: edge_limit + 1]
                marriage_rows = [
                    m
                    for m in all_marriage_rows
                    if m.person_1_id in visible_ids and m.person_2_id in visible_ids
                ][: edge_limit + 1]
                if len(parent_rows) + len(marriage_rows) > edge_limit:
                    truncated = True
                for edge in parent_rows[:edge_limit]:
                    parent_edges[edge.id] = edge
                for marriage in marriage_rows[: max(0, edge_limit - len(parent_edges))]:
                    marriages[marriage.id] = marriage

        else:
            frontier = {root.id} if can_view_person(root) else set()
            visible_sorted_by_id = sorted(preloaded_family_rows, key=lambda p: p.id)

            def mem_admit(pid: UUID, allowed: dict[UUID, Person], next_ids: set[UUID]) -> bool:
                nonlocal truncated
                if pid in people:
                    return True
                person = allowed.get(pid)
                if person is None:
                    return False
                if len(people) >= node_limit:
                    truncated = True
                    return False
                people[pid] = person
                next_ids.add(pid)
                return True

            for _level in range(depth):
                if not frontier:
                    break
                if direction == "descendants":
                    parent_rows = [
                        e for e in all_parent_rows if e.parent_id in frontier
                    ][: edge_limit + 1]
                else:
                    parent_rows = [
                        e
                        for e in all_parent_rows
                        if e.parent_id in frontier or e.child_id in frontier
                    ][: edge_limit + 1]
                marriage_rows = [
                    m
                    for m in all_marriage_rows
                    if m.person_1_id in frontier or m.person_2_id in frontier
                ][: edge_limit + 1]
                if len(parent_rows) > edge_limit or len(marriage_rows) > edge_limit:
                    truncated = True
                parent_rows = parent_rows[:edge_limit]
                marriage_rows = marriage_rows[:edge_limit]
                candidate_ids = (
                    {
                        endpoint
                        for edge in parent_rows
                        for endpoint in (edge.parent_id, edge.child_id)
                    }
                    | {
                        endpoint
                        for marriage in marriage_rows
                        for endpoint in (marriage.person_1_id, marriage.person_2_id)
                    }
                ) - people.keys()
                candidate_rows = (
                    [row for row in visible_sorted_by_id if row.id in candidate_ids][: node_limit + 1]
                    if candidate_ids
                    else []
                )
                if len(candidate_rows) > node_limit:
                    truncated = True
                    candidate_rows = candidate_rows[:node_limit]
                visible_candidates = {
                    person.id: person for person in candidate_rows if can_view_person(person)
                }
                next_frontier: set[UUID] = set()
                for edge in parent_rows:
                    if not (edge.parent_id in frontier or edge.child_id in frontier):
                        continue
                    if mem_admit(edge.parent_id, visible_candidates, next_frontier) and mem_admit(
                        edge.child_id, visible_candidates, next_frontier
                    ):
                        parent_edges[edge.id] = edge
                    if len(parent_edges) + len(marriages) >= edge_limit:
                        truncated = True
                        break
                if len(parent_edges) + len(marriages) < edge_limit:
                    spouse_target = set() if direction == "descendants" else next_frontier
                    for marriage in marriage_rows:
                        if not (marriage.person_1_id in frontier or marriage.person_2_id in frontier):
                            continue
                        if mem_admit(
                            marriage.person_1_id, visible_candidates, spouse_target
                        ) and mem_admit(marriage.person_2_id, visible_candidates, spouse_target):
                            marriages[marriage.id] = marriage
                        if len(parent_edges) + len(marriages) >= edge_limit:
                            truncated = True
                            break
                frontier = next_frontier

            if (
                direction == "descendants"
                and people
                and len(parent_edges) + len(marriages) < edge_limit
            ):
                visible_ids = set(people)
                co_parent_rows = [
                    e
                    for e in all_parent_rows
                    if e.parent_id in visible_ids and e.child_id in visible_ids
                ][: edge_limit + 1]
                for edge in co_parent_rows:
                    if edge.id not in parent_edges:
                        if len(parent_edges) + len(marriages) >= edge_limit:
                            truncated = True
                            break
                        parent_edges[edge.id] = edge

        final_scopes = scopes
    else:
        scopes = active_guardian_scopes(db, user.id, family_id, [root.id])

        def can_traverse(person: Person) -> bool:
            return not person_is_minor(person) or "view_profile" in scopes.get(person.id, set())

        frontier = {root.id} if can_traverse(root) else set()

        if scope == "family":
            ancestor_frontier = {root.id}
            descendant_frontier = {root.id}

            def branch_visible_candidates(candidate_ids: set[UUID]) -> dict[UUID, Person]:
                if not candidate_ids:
                    return {}
                rows = list(db.scalars(
                    select(Person)
                    .join(FamilyPerson, FamilyPerson.person_id == Person.id)
                    .where(
                        FamilyPerson.family_id == family_id,
                        Person.id.in_(candidate_ids),
                        or_(
                            Person.visibility != "private",
                            Person.created_by == user.id,
                            Person.id == own_person_id,
                        ),
                    )
                    .order_by(Person.search_last_name, Person.search_first_name, Person.id)
                    .limit(node_limit + 1)
                ).all())
                nonlocal truncated
                if len(rows) > node_limit:
                    truncated = True
                    rows = rows[:node_limit]
                candidate_scopes = active_guardian_scopes(db, user.id, family_id, [row.id for row in rows])
                scopes.update(candidate_scopes)
                return {
                    row.id: row for row in rows
                    if not person_is_minor(row) or "view_profile" in candidate_scopes.get(row.id, set())
                }

            def admit_branch_person(person_id: UUID, allowed: dict[UUID, Person], next_ids: set[UUID]) -> bool:
                nonlocal truncated
                if person_id in people:
                    return True
                person = allowed.get(person_id)
                if person is None:
                    return False
                if len(people) >= node_limit:
                    truncated = True
                    return False
                people[person_id] = person
                next_ids.add(person_id)
                return True

            for _level in range(depth):
                if not ancestor_frontier and not descendant_frontier:
                    break
                ancestor_rows = list(db.scalars(
                    select(ParentChildRelationship)
                    .where(ParentChildRelationship.child_id.in_(ancestor_frontier))
                    .order_by(ParentChildRelationship.id)
                    .limit(edge_limit + 1)
                ).all()) if ancestor_frontier else []
                descendant_rows = list(db.scalars(
                    select(ParentChildRelationship)
                    .where(ParentChildRelationship.parent_id.in_(descendant_frontier))
                    .order_by(ParentChildRelationship.id)
                    .limit(edge_limit + 1)
                ).all()) if descendant_frontier else []
                if len(ancestor_rows) > edge_limit or len(descendant_rows) > edge_limit:
                    truncated = True
                ancestor_rows = ancestor_rows[:edge_limit]
                descendant_rows = descendant_rows[:edge_limit]
                candidate_ids = {
                    edge.parent_id for edge in ancestor_rows
                } | {
                    edge.child_id for edge in descendant_rows
                }
                allowed = branch_visible_candidates(candidate_ids - people.keys())
                next_ancestors = set()
                next_descendants = set()
                for edge in ancestor_rows:
                    if admit_branch_person(edge.parent_id, allowed, next_ancestors):
                        parent_edges[edge.id] = edge
                for edge in descendant_rows:
                    if admit_branch_person(edge.child_id, allowed, next_descendants):
                        parent_edges[edge.id] = edge
                ancestor_frontier = next_ancestors
                descendant_frontier = next_descendants

            marriage_rows = list(db.scalars(
                select(Marriage)
                .where(
                    Marriage.deleted_at.is_(None),
                    or_(Marriage.person_1_id.in_(set(people)), Marriage.person_2_id.in_(set(people))),
                )
                .order_by(*_marriage_order())
                .limit(edge_limit + 1)
            ).all()) if people else []
            if len(marriage_rows) > edge_limit:
                truncated = True
            marriage_rows = marriage_rows[:edge_limit]
            spouse_ids = {
                marriage.person_2_id if marriage.person_1_id in people else marriage.person_1_id
                for marriage in marriage_rows
            } - people.keys()
            visible_spouses = branch_visible_candidates(spouse_ids)
            for marriage in marriage_rows:
                spouse_id = marriage.person_2_id if marriage.person_1_id in people else marriage.person_1_id
                if spouse_id in people or admit_branch_person(spouse_id, visible_spouses, set()):
                    marriages[marriage.id] = marriage
            frontier = set()
        elif scope == "all":
            family_rows = list(db.scalars(
                select(Person)
                .join(FamilyPerson, FamilyPerson.person_id == Person.id)
                .where(
                    FamilyPerson.family_id == family_id,
                    Person.id != root.id,
                    or_(
                        Person.visibility != "private",
                        Person.created_by == user.id,
                        Person.id == own_person_id,
                    ),
                )
                .order_by(Person.search_last_name, Person.search_first_name, Person.id)
                .limit(node_limit)
            ).all())
            if len(family_rows) >= node_limit:
                truncated = True
                family_rows = family_rows[:node_limit - 1]
            scopes.update(active_guardian_scopes(db, user.id, family_id, [row.id for row in family_rows]))
            people.update({
                row.id: row for row in family_rows
                if not person_is_minor(row) or "view_profile" in scopes.get(row.id, set())
            })
            visible_ids = set(people)
            if visible_ids:
                parent_rows = list(db.scalars(
                    select(ParentChildRelationship)
                    .where(
                        ParentChildRelationship.parent_id.in_(visible_ids),
                        ParentChildRelationship.child_id.in_(visible_ids),
                    )
                    .order_by(ParentChildRelationship.id)
                    .limit(edge_limit + 1)
                ).all())
                marriage_rows = list(db.scalars(
                    select(Marriage)
                    .where(
                        Marriage.deleted_at.is_(None),
                        Marriage.person_1_id.in_(visible_ids),
                        Marriage.person_2_id.in_(visible_ids),
                    )
                    .order_by(*_marriage_order())
                    .limit(edge_limit + 1)
                ).all())
                if len(parent_rows) + len(marriage_rows) > edge_limit:
                    truncated = True
                for edge in parent_rows[:edge_limit]:
                    parent_edges[edge.id] = edge
                for marriage in marriage_rows[:max(0, edge_limit - len(parent_edges))]:
                    marriages[marriage.id] = marriage
            frontier = set()

        for _level in range(depth):
            if not frontier:
                break
            parent_filter = (
                ParentChildRelationship.parent_id.in_(frontier)
                if direction == "descendants"
                else or_(
                    ParentChildRelationship.parent_id.in_(frontier),
                    ParentChildRelationship.child_id.in_(frontier),
                )
            )
            parent_rows = list(
                db.scalars(
                    select(ParentChildRelationship)
                    .where(parent_filter)
                    .order_by(ParentChildRelationship.id)
                    .limit(edge_limit + 1)
                ).all()
            )
            marriage_rows = list(
                db.scalars(
                    select(Marriage)
                    .where(
                        Marriage.deleted_at.is_(None),
                        or_(Marriage.person_1_id.in_(frontier), Marriage.person_2_id.in_(frontier)),
                    )
                    .order_by(*_marriage_order())
                    .limit(edge_limit + 1)
                ).all()
            )
            if len(parent_rows) > edge_limit or len(marriage_rows) > edge_limit:
                truncated = True
            parent_rows = parent_rows[:edge_limit]
            marriage_rows = marriage_rows[:edge_limit]
            candidate_ids = {
                endpoint
                for edge in parent_rows
                for endpoint in (edge.parent_id, edge.child_id)
            } | {
                endpoint
                for marriage in marriage_rows
                for endpoint in (marriage.person_1_id, marriage.person_2_id)
            }
            candidate_ids -= people.keys()
            candidate_rows = list(
                db.scalars(
                    select(Person)
                    .join(FamilyPerson, FamilyPerson.person_id == Person.id)
                    .where(
                        FamilyPerson.family_id == family_id,
                        Person.id.in_(candidate_ids),
                        or_(
                            Person.visibility != "private",
                            Person.created_by == user.id,
                            Person.id == own_person_id,
                        ),
                    )
                    .order_by(Person.id)
                    .limit(node_limit + 1)
                ).all()
            ) if candidate_ids else []
            if len(candidate_rows) > node_limit:
                truncated = True
                candidate_rows = candidate_rows[:node_limit]
            candidate_scopes = active_guardian_scopes(
                db, user.id, family_id, [person.id for person in candidate_rows]
            )
            scopes.update(candidate_scopes)
            visible_candidates = {
                person.id: person
                for person in candidate_rows
                if not person_is_minor(person)
                or "view_profile" in candidate_scopes.get(person.id, set())
            }
            next_frontier = set()

            def admit(
                person_id: UUID,
                allowed: dict[UUID, Person],
                next_ids: set[UUID],
            ) -> bool:
                nonlocal truncated
                if person_id in people:
                    return True
                person = allowed.get(person_id)
                if person is None:
                    return False
                if len(people) >= node_limit:
                    truncated = True
                    return False
                people[person_id] = person
                next_ids.add(person_id)
                return True

            for edge in parent_rows:
                if not (edge.parent_id in frontier or edge.child_id in frontier):
                    continue
                if admit(edge.parent_id, visible_candidates, next_frontier) and admit(
                    edge.child_id, visible_candidates, next_frontier
                ):
                    parent_edges[edge.id] = edge
                if len(parent_edges) + len(marriages) >= edge_limit:
                    truncated = True
                    break
            if len(parent_edges) + len(marriages) < edge_limit:
                spouse_target = set() if direction == "descendants" else next_frontier
                for marriage in marriage_rows:
                    if not (marriage.person_1_id in frontier or marriage.person_2_id in frontier):
                        continue
                    if admit(marriage.person_1_id, visible_candidates, spouse_target) and admit(
                        marriage.person_2_id, visible_candidates, spouse_target
                    ):
                        marriages[marriage.id] = marriage
                    if len(parent_edges) + len(marriages) >= edge_limit:
                        truncated = True
                        break
            frontier = next_frontier

        if direction == "descendants" and scope == "context" and people and len(parent_edges) + len(marriages) < edge_limit:
            visible_ids = set(people)
            co_parent_rows = list(
                db.scalars(
                    select(ParentChildRelationship)
                    .where(
                        ParentChildRelationship.parent_id.in_(visible_ids),
                        ParentChildRelationship.child_id.in_(visible_ids),
                    )
                    .order_by(ParentChildRelationship.id)
                    .limit(edge_limit + 1)
                ).all()
            )
            for edge in co_parent_rows:
                if edge.id not in parent_edges:
                    if len(parent_edges) + len(marriages) >= edge_limit:
                        truncated = True
                        break
                    parent_edges[edge.id] = edge

        final_scopes = active_guardian_scopes(db, user.id, family_id, list(people))
    assignment_rows = db.execute(
        select(PersonLineageAssignment, Lineage, Branch)
        .join(Lineage, Lineage.id == PersonLineageAssignment.lineage_id)
        .outerjoin(Branch, Branch.id == PersonLineageAssignment.branch_id)
        .where(
            PersonLineageAssignment.person_id.in_(list(people)),
            Lineage.family_id == family_id,
        )
        .order_by(PersonLineageAssignment.person_id)
    ).all()
    assignment_by_person = {
        assignment.person_id: (lineage, branch)
        for assignment, lineage, branch in assignment_rows
    }

    tree_persons: list[TreePersonOut] = []
    for person in people.values():
        restricted = (
            person_is_minor(person)
            and "view_profile" not in final_scopes.get(person.id, set())
        )
        assignment = assignment_by_person.get(person.id)
        lineage = assignment[0] if assignment else None
        branch = assignment[1] if assignment else None
        tree_persons.append(
            TreePersonOut(
                id=person.id,
                first_name=person.first_name,
                last_name=person.last_name,
                middle_name=person.middle_name,
                birth_date=None if restricted else person.birth_date,
                is_alive=person.is_alive,
                death_date=None if restricted else person.death_date,
                gender="unknown" if restricted else person.gender,
                profile_photo_url=(
                    None if restricted else _person_profile_photo_url(family_id, person)
                ),
                lineage_id=None if restricted or lineage is None else lineage.id,
                lineage_name=None if restricted or lineage is None else lineage.name,
                branch_id=None if restricted or branch is None else branch.id,
                branch_name=None if restricted or branch is None else branch.name,
            )
        )

    return {
        "persons": tree_persons,
        "root_person_id": root.id,
        "lineage_root_person_id": root.id if scope == "family" else family.root_person_id,
        "linked_person_id": linked_person_id,
        "parent_child_relationships": list(parent_edges.values()),
        "marriages": list(marriages.values()),
        "meta": {
            "depth": depth,
            "node_count": len(people),
            "node_limit": node_limit,
            "truncated": truncated,
        },
    }
