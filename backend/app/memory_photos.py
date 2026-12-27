"""Paginated memory/photo APIs with family, visibility, and guardian checks."""

from __future__ import annotations

import io
import logging
import re
import time
import warnings
from collections.abc import Sequence
from datetime import UTC, date, datetime, timedelta
from pathlib import PurePath
from urllib.parse import unquote
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import Response
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, or_, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.auth import _consume_otp_rate, _normalized_ip, get_current_user
from app.config import get_settings
from app.db import get_db
from app.families import (
    _assert_memory_minor_scopes,
    _assert_person_visible,
    _audit,
    _can_manage_content,
    _member,
    _memory_visible_to_member,
    _person_in_family,
    _require_minor_scope,
)
from app.memory_interactions import interaction_summaries
from app.models import (
    Branch,
    Family,
    FamilyMember,
    FamilyPerson,
    Lineage,
    Memory,
    MemoryPersonTag,
    Person,
    PersonGuardianship,
    PersonLineageAssignment,
    Photo,
    PhotoPersonTag,
    User,
    UserPersonLink,
)
from app.privacy import adult_birth_cutoff, is_minor
from app.storage import ObjectStorage, get_storage

router = APIRouter(prefix="/families", tags=["memories and photos"])
logger = logging.getLogger("guulingiinhan.storage")

SUPPORTED_FORMATS: dict[str, tuple[str, set[str]]] = {
    "JPEG": ("image/jpeg", {".jpg", ".jpeg", ".jpe", ".jfif"}),
    "PNG": ("image/png", {".png"}),
    "WEBP": ("image/webp", {".webp"}),
    "BMP": ("image/bmp", {".bmp", ".dib"}),
    "GIF": ("image/gif", {".gif"}),
    "TIFF": ("image/tiff", {".tif", ".tiff"}),
    "AVIF": ("image/avif", {".avif"}),
}
MIME_ALIASES: dict[str, str] = {
    "image/jpg": "image/jpeg",
    "image/pjpeg": "image/jpeg",
    "image/x-ms-bmp": "image/bmp",
}
THUMBNAIL_MAX_SIZE = (1200, 1200)
MAX_IMAGE_PIXELS = 40_000_000


def _dml_rowcount(result: object) -> int:
    """Rowcount for a DML statement; SQLAlchemy types it only on CursorResult."""
    value = getattr(result, "rowcount", None)
    return value if isinstance(value, int) else -1


class PhotoStorageFailure(HTTPException):
    def __init__(self, *, retryable: bool, error_code: str):
        self.retryable = retryable
        self.error_code = error_code
        super().__init__(status_code=503, detail="Зургийг хадгалах сангаас боловсруулах боломжгүй байна.")


class PhotoTagsInput(BaseModel):
    person_ids: list[UUID] = Field(max_length=100)


class PhotoMetadataInput(BaseModel):
    title: str | None = Field(default=None, max_length=180)
    description: str | None = Field(default=None, max_length=2000)
    photo_date: date | None = None


class PhotoResponse(BaseModel):
    id: UUID
    title: str | None
    description: str | None = None
    photo_date: date | None = None
    created_at: datetime
    thumbnail_url: str
    content_url: str
    person_ids: list[UUID] = Field(default_factory=list)
    person_names: list[str] = Field(default_factory=list)


class PhotoPageResponse(BaseModel):
    items: list[PhotoResponse]
    page: int
    page_size: int
    total: int
    has_next: bool


def _visible_people_query(user: User, family_id: UUID):
    linked_people = select(UserPersonLink.person_id).where(UserPersonLink.user_id == user.id)
    return select(Person.id).join(FamilyPerson, FamilyPerson.person_id == Person.id).where(
        FamilyPerson.family_id == family_id,
        or_(Person.visibility != "private", Person.created_by == user.id,
            Person.id.in_(linked_people)),
    )


def _can_edit_memory(db: Session, memory: Memory, member: FamilyMember, user: User) -> bool:
    return _can_manage_content(db, member, user, memory.created_by)


def _visible_memory(db: Session, family_id: UUID, memory_id: UUID, user: User) -> Memory:
    memory = db.scalar(select(Memory).where(
        Memory.id == memory_id, Memory.family_id == family_id,
    ))
    if memory is None or (memory.visibility == "private" and memory.created_by != user.id):
        raise HTTPException(status_code=404, detail="Дурсамж олдсонгүй.")
    person_ids = db.scalars(select(MemoryPersonTag.person_id).where(
        MemoryPersonTag.memory_id == memory_id
    )).all()
    try:
        _assert_memory_minor_scopes(db, family_id, user, list(person_ids))
    except HTTPException as error:
        if error.status_code == 403:
            raise HTTPException(status_code=404, detail="Дурсамж олдсонгүй.") from error
        raise
    return memory


def _photo_payload(
    photo: Photo,
    person_ids: list[UUID] | None = None,
    person_names: list[str] | None = None,
) -> dict:
    return {
        "id": photo.id,
        "title": photo.title,
        "description": photo.description,
        "photo_date": photo.photo_date,
        "created_at": photo.created_at,
        "thumbnail_url": f"/families/{photo.family_id}/photos/{photo.id}/content?variant=thumbnail",
        "content_url": f"/families/{photo.family_id}/photos/{photo.id}/content",
        "person_ids": person_ids or [],
        "person_names": person_names or [],
    }


def _visible_memory_photo_page(
    db: Session,
    family_id: UUID,
    user: User,
    memory: Memory,
    page: int,
    page_size: int,
) -> dict:
    """Page only authorized photo metadata; originals remain in protected storage."""
    if not _memory_media_visible(db, family_id, user, memory):
        raise HTTPException(status_code=404, detail="Дурсамж олдсонгүй.")

    visible_photos: list[Photo] = []
    offset = 0
    batch_size = 100
    while True:
        batch = db.scalars(
            select(Photo)
            .where(
                Photo.family_id == family_id,
                Photo.memory_id == memory.id,
                Photo.storage_status == "ready",
            )
            .order_by(Photo.created_at.desc(), Photo.id.desc())
            .offset(offset)
            .limit(batch_size)
        ).all()
        if not batch:
            break
        visible_ids = _tagged_photo_visibility(db, family_id, user, batch)
        visible_photos.extend(photo for photo in batch if photo.id in visible_ids)
        offset += len(batch)

    total = len(visible_photos)
    start = (page - 1) * page_size
    selected = visible_photos[start : start + page_size]
    ids = [photo.id for photo in selected]
    tag_rows = db.execute(
        select(
            PhotoPersonTag.photo_id,
            Person.id,
            Person.first_name,
            Person.last_name,
            Person.middle_name,
        )
        .join(Person, Person.id == PhotoPersonTag.person_id)
        .where(
            PhotoPersonTag.photo_id.in_(ids),
            Person.id.in_(_visible_people_query(user, family_id)),
        )
        .order_by(Person.last_name, Person.first_name, Person.middle_name)
    ).all() if ids else []
    ids_by_photo: dict[UUID, list[UUID]] = {photo_id: [] for photo_id in ids}
    names_by_photo: dict[UUID, list[str]] = {photo_id: [] for photo_id in ids}
    for photo_id, person_id, first_name, last_name, middle_name in tag_rows:
        ids_by_photo[photo_id].append(person_id)
        names_by_photo[photo_id].append(
            " ".join(part for part in (last_name, first_name, middle_name) if part)
        )
    return {
        "items": [
            _photo_payload(photo, ids_by_photo[photo.id], names_by_photo[photo.id])
            for photo in selected
        ],
        "page": page,
        "page_size": page_size,
        "total": total,
        "has_next": page * page_size < total,
    }


def _image_payload(
    filename: str, content_type: str, data: bytes, *, include_original: bool = True
) -> tuple[str, int, int, bytes, bytes]:
    suffix = PurePath(filename.replace("\\", "/")).suffix.lower()
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as probe_image:
                probe_image.verify()
            with Image.open(io.BytesIO(data)) as opened_image:
                image: Image.Image = opened_image
                fmt = (image.format or "").upper()
                if fmt not in SUPPORTED_FORMATS:
                    raise HTTPException(
                        status_code=415,
                        detail="JPG, PNG, WebP, GIF, BMP эсвэл TIFF зураг оруулна уу.",
                    )
                mime_type, extensions = SUPPORTED_FORMATS[fmt]
                declared_raw = content_type.split(";", 1)[0].strip().lower()
                declared_type = MIME_ALIASES.get(declared_raw, declared_raw)
                if declared_type != mime_type:
                    raise HTTPException(status_code=415, detail="Зургийн MIME төрөл агуулгатай тохирохгүй байна.")
                if suffix not in extensions:
                    raise HTTPException(status_code=415, detail="Файлын өргөтгөл зурагтай тохирохгүй байна.")
                if image.width < 1 or image.height < 1 or image.width * image.height > MAX_IMAGE_PIXELS:
                    raise HTTPException(status_code=413, detail="Зургийн пикселийн хэмжээ хэт том байна.")

                if getattr(image, "is_animated", False) or getattr(image, "n_frames", 1) > 1:
                    raise HTTPException(
                        status_code=415,
                        detail="Animated images are not supported; upload a still image.",
                    )
                oriented_image = ImageOps.exif_transpose(image)
                # PNG transparency can live in a tRNS chunk rather than an alpha
                # channel. Materialize it before clearing all source metadata.
                if (fmt == "PNG" and "transparency" in oriented_image.info) or fmt == "GIF":
                    oriented_image = oriented_image.convert("RGBA")
                oriented_image.info.clear()
                width, height = oriented_image.size

                output_mime = mime_type
                original_bytes = b""
                if include_original:
                    original = io.BytesIO()
                    if fmt == "JPEG":
                        oriented_image.save(
                            original, format="JPEG", quality=95, optimize=True,
                            exif=b"", icc_profile=b"",
                        )
                    elif fmt == "PNG" or fmt == "GIF":
                        output_mime = "image/png"
                        oriented_image.save(original, format="PNG", optimize=True)
                    elif fmt == "WEBP":
                        oriented_image.save(
                            original, format="WEBP", quality=95, method=6,
                            exif=b"", xmp=b"", icc_profile=b"",
                        )
                    else:
                        output_mime = "image/jpeg"
                        oriented_image.convert("RGB").save(
                            original, format="JPEG", quality=95, optimize=True,
                            exif=b"", icc_profile=b"",
                        )
                    original_bytes = original.getvalue()

                thumbnail_image = oriented_image if not include_original else oriented_image.copy()
                thumbnail_image.thumbnail(THUMBNAIL_MAX_SIZE, Image.Resampling.LANCZOS)
                thumbnail_image = thumbnail_image.convert("RGB")
                thumbnail_image.info.clear()
                thumbnail = io.BytesIO()
                thumbnail_image.save(
                    thumbnail, format="JPEG", quality=82, optimize=True, exif=b""
                )
                return output_mime, width, height, original_bytes, thumbnail.getvalue()
    except HTTPException:
        raise
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError,
            Image.DecompressionBombWarning) as error:
        raise HTTPException(status_code=415, detail="Зургийн файл гэмтсэн эсвэл дэмжигдэхгүй байна.") from error


def _delete_objects(storage: ObjectStorage, keys: list[str]) -> None:
    started = time.perf_counter()
    for key in keys:
        if not key:
            continue
        try:
            storage.delete(key)
        except Exception as error:
            metadata = getattr(error, "response", {})
            status_code = metadata.get("ResponseMetadata", {}).get("HTTPStatusCode")
            retryable = status_code is None or status_code == 429 or status_code >= 500
            error_code = "STORAGE_UNAVAILABLE" if retryable else "STORAGE_REJECTED"
            logger.warning(
                "Object storage deletion failed",
                extra={"event": "storage_operation_failed", "operation": "delete",
                       "error_code": error_code, "error_type": type(error).__name__,
                       "provider": get_settings().storage_provider},
            )
            raise PhotoStorageFailure(retryable=retryable, error_code=error_code) from error
    logger.info(
        "Photo objects deleted",
        extra={"event": "storage_operation_completed", "operation": "delete",
               "storage_duration_ms": round((time.perf_counter() - started) * 1000, 2),
               "provider": get_settings().storage_provider},
    )


def _expected_object_keys(photo: Photo) -> tuple[str, str]:
    if photo.memory_id is None:
        raise HTTPException(status_code=503, detail="Зургийн хадгалалтын мэдээллийг шалгаж чадсангүй.")
    prefix = f"families/{photo.family_id}/memories/{photo.memory_id}/photos/{photo.id}"
    expected = (f"{prefix}/original", f"{prefix}/thumbnail.jpg")
    if photo.object_key != expected[0] or photo.thumbnail_object_key != expected[1]:
        logger.warning("Photo object key rejected", extra={"photo_id": str(photo.id)})
        raise HTTPException(status_code=503, detail="Зургийн хадгалалтын мэдээллийг шалгаж чадсангүй.")
    return expected


def _tagged_photo_visibility(
    db: Session, family_id: UUID, user: User, photos: Sequence[Photo]
) -> set[UUID]:
    """Return photos whose every tag is visible in this family and guardian context."""
    photo_ids = [photo.id for photo in photos]
    if not photo_ids:
        return set()
    rows = db.execute(
        select(
            PhotoPersonTag.photo_id,
            Person.id,
            Person.birth_date,
            Person.visibility,
            Person.created_by,
            FamilyPerson.person_id,
        )
        .join(Person, Person.id == PhotoPersonTag.person_id)
        .outerjoin(
            FamilyPerson,
            (FamilyPerson.person_id == Person.id) & (FamilyPerson.family_id == family_id),
        )
        .where(PhotoPersonTag.photo_id.in_(photo_ids))
    ).all()
    linked_ids = set(db.scalars(
        select(UserPersonLink.person_id).where(UserPersonLink.user_id == user.id)
    ).all())
    person_ids = list({row[1] for row in rows if row[5] is not None})
    scopes = {}
    if person_ids:
        from app.privacy import active_guardian_scopes

        scopes = active_guardian_scopes(db, user.id, family_id, person_ids)
    allowed = {photo.id for photo in photos}
    for photo_id, person_id, birth_date, visibility, created_by, family_person_id in rows:
        private_hidden = visibility == "private" and created_by != user.id and person_id not in linked_ids
        guardian_hidden = is_minor(birth_date) is True and "view_profile" not in scopes.get(person_id, set())
        if family_person_id is None or private_hidden or guardian_hidden:
            allowed.discard(photo_id)
    return allowed


def _record_denied_access(
    db: Session, user: User, family_id: UUID, target_id: UUID, action: str
) -> None:
    try:
        from app.models import Family

        if db.get(Family, family_id) is None:
            return
        _audit(db, user, family_id, action, "photo", target_id)
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        logger.warning("Photo security audit write failed", extra={"error_type": type(error).__name__})


def _retry_pending_cleanup(
    db: Session, storage: ObjectStorage, family_id: UUID, user: User, limit: int = 20
) -> None:
    max_attempts = get_settings().photo_cleanup_max_attempts
    cutoff = datetime.now(UTC) - timedelta(minutes=15)
    pending_ids = list(db.scalars(
        select(Photo.id).where(
            Photo.family_id == family_id,
            or_(
                Photo.storage_status == "deletion_pending",
                (Photo.storage_status == "uploading") & (Photo.created_at < cutoff),
            ),
            Photo.cleanup_attempts < max_attempts,
        ).order_by(Photo.created_at).limit(limit)
    ).all())
    for photo_id in pending_ids:
        photo = db.get(Photo, photo_id)
        if photo is None:
            continue
        photo.storage_status = "deletion_pending"
        try:
            original_key, thumbnail_key = _expected_object_keys(photo)
        except HTTPException:
            photo.cleanup_attempts = max_attempts
            db.commit()
            logger.error(
                "Photo cleanup stopped for invalid storage metadata",
                extra={"event": "photo_cleanup_exhausted", "error_code": "INVALID_STORAGE_KEY",
                       "photo_id": str(photo.id), "memory_id": str(photo.memory_id),
                       "family_id": str(family_id), "attempt": max_attempts,
                       "max_attempts": max_attempts},
            )
            continue
        photo.cleanup_attempts += 1
        photo_id_for_log = str(photo.id)
        memory_id_for_log = str(photo.memory_id) if photo.memory_id else None
        attempt_number = photo.cleanup_attempts
        try:
            db.commit()
            _delete_objects(storage, [thumbnail_key, original_key])
            db.delete(photo)
            _audit(db, user, family_id, "photo.cleanup_retried", "photo", photo_id)
            db.commit()
        except HTTPException as error:
            retryable = getattr(error, "retryable", True)
            db.rollback()
            if error.status_code != 503:
                raise
            if not retryable:
                exhausted = db.get(Photo, photo_id)
                if exhausted is not None:
                    exhausted.cleanup_attempts = max_attempts
                    db.commit()
            logger.warning(
                "Photo cleanup attempt failed",
                extra={"event": "photo_cleanup_failed", "operation": "delete",
                       "error_code": getattr(error, "error_code", "STORAGE_UNAVAILABLE"),
                       "photo_id": photo_id_for_log,
                       "memory_id": memory_id_for_log, "family_id": str(family_id),
                       "attempt": attempt_number, "max_attempts": max_attempts},
            )
        except SQLAlchemyError as error:
            db.rollback()
            logger.warning(
                "Photo cleanup retry database failure",
                extra={"event": "photo_cleanup_state_failed", "error_code": "DATABASE_UNAVAILABLE",
                       "error_type": type(error).__name__, "photo_id": photo_id_for_log,
                       "family_id": str(family_id)},
            )


def _require_photo_scope(
    db: Session, family_id: UUID, user: User, photo: Photo, scope: str
) -> None:
    tag_ids = list(db.scalars(
        select(PhotoPersonTag.person_id).where(PhotoPersonTag.photo_id == photo.id)
    ).all())
    _require_person_ids_scope(db, family_id, user, list(tag_ids), scope)


def _require_person_ids_scope(
    db: Session, family_id: UUID, user: User, person_ids: list[UUID], scope: str
) -> None:
    for person_id in set(person_ids):
        person = _person_in_family(db, family_id, person_id)
        _assert_person_visible(db, person, user)
        _require_minor_scope(db, family_id, person, user, scope)


def _memory_person_ids(db: Session, memory_id: UUID) -> list[UUID]:
    return list(db.scalars(
        select(MemoryPersonTag.person_id).where(MemoryPersonTag.memory_id == memory_id)
    ).all())


def _memory_media_visible(db: Session, family_id: UUID, user: User, memory: Memory) -> bool:
    try:
        _require_person_ids_scope(
            db, family_id, user, _memory_person_ids(db, memory.id), "view_profile"
        )
    except HTTPException as error:
        if error.status_code in {403, 404}:
            return False
        raise
    return True


def delete_memory_photos(
    db: Session, storage: ObjectStorage, family_id: UUID, memory_id: UUID, user: User
) -> None:
    """Mark photos hidden before idempotent object deletion; callers retry on 503."""
    photos = db.scalars(select(Photo).where(
        Photo.family_id == family_id, Photo.memory_id == memory_id
    )).all()
    if not photos:
        return
    memory_person_ids = _memory_person_ids(db, memory_id)
    _require_person_ids_scope(db, family_id, user, memory_person_ids, "manage_media")
    pending: list[tuple[UUID, str, str]] = []
    for photo in photos:
        original_key, thumbnail_key = _expected_object_keys(photo)
        _require_photo_scope(db, family_id, user, photo, "manage_media")
        photo.storage_status = "deletion_pending"
        _audit(db, user, family_id, "photo.delete_requested", "photo", photo.id)
        pending.append((photo.id, original_key, thumbnail_key))
    db.commit()
    for photo_id, original_key, thumbnail_key in pending:
        _delete_objects(storage, [thumbnail_key, original_key])
        # Bulk delete keeps this idempotent if a concurrent cleanup claim
        # already removed the row; a stale ORM delete would abort the loop and
        # leave the remaining photos unreferenced but still stored.
        db.execute(delete(Photo).where(Photo.id == photo_id, Photo.family_id == family_id))
        _audit(db, user, family_id, "photo.deleted", "photo", photo_id)
        db.commit()


def _memory_page_payload(
    memory: Memory, tag_rows: list[tuple[UUID, str | None, str | None, str | None]]
) -> dict:
    return {
        "id": memory.id,
        "title": memory.title,
        "description": memory.description,
        "memory_date": memory.memory_date,
        "visibility": memory.visibility,
        "person_ids": [row[0] for row in tag_rows],
        "person_names": [" ".join(filter(None, (row[2], row[1], row[3]))) for row in tag_rows],
        "created_at": memory.created_at,
    }


def _adult_cutoff(today: date) -> date:
    """Latest adult birth date under privacy.is_minor's February 29 policy."""
    return adult_birth_cutoff(today)


@router.get("/{family_id}/memories")
def list_memories(
    family_id: UUID,
    q: str | None = Query(default=None, max_length=120),
    year: int | None = Query(default=None, ge=1, le=9998),
    memory_date: date | None = None,
    person_id: UUID | None = None,
    branch_id: UUID | None = None,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=100),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    storage: ObjectStorage = Depends(get_storage),
):
    _member(db, family_id, user)
    _retry_pending_cleanup(db, storage, family_id, user)
    # Apply the same fail-closed person and guardian policy before counting or
    # paging. This avoids both leaking hidden counts and loading the full list.
    now = datetime.now(UTC)
    adult_cutoff = _adult_cutoff(now.date())
    own_link = select(UserPersonLink.person_id).where(UserPersonLink.user_id == user.id)
    guardian = select(PersonGuardianship.id).where(
        PersonGuardianship.family_id == family_id,
        PersonGuardianship.person_id == Person.id,
        PersonGuardianship.guardian_user_id == user.id,
        PersonGuardianship.scope == "manage_memories",
        PersonGuardianship.status == "active",
        PersonGuardianship.revoked_at.is_(None),
        or_(PersonGuardianship.expires_at.is_(None), PersonGuardianship.expires_at > now),
    ).correlate(Person).exists()
    hidden_tag = select(MemoryPersonTag.id).join(Person, Person.id == MemoryPersonTag.person_id).outerjoin(
        FamilyPerson, (FamilyPerson.person_id == Person.id) & (FamilyPerson.family_id == family_id)
    ).where(
        MemoryPersonTag.memory_id == Memory.id,
        or_(
            FamilyPerson.id.is_(None),
            (Person.visibility == "private") & (Person.created_by != user.id) & ~Person.id.in_(own_link),
            (Person.birth_date > adult_cutoff) & ~guardian,
        ),
    ).correlate(Memory).exists()
    conditions = [Memory.family_id == family_id,
                  or_(Memory.visibility != "private", Memory.created_by == user.id),
                  ~hidden_tag]
    if q and q.strip():
        pattern = "%" + q.strip() + "%"
        conditions.append(or_(Memory.title.ilike(pattern), Memory.description.ilike(pattern)))
    if year is not None:
        conditions.extend([Memory.memory_date >= date(year, 1, 1),
                           Memory.memory_date < date(year + 1, 1, 1)])
    if memory_date is not None:
        conditions.append(Memory.memory_date == memory_date)
    if person_id is not None:
        _require_person_ids_scope(db, family_id, user, [person_id], "view_profile")
        conditions.append(Memory.id.in_(select(MemoryPersonTag.memory_id).where(
            MemoryPersonTag.person_id == person_id)))
    if branch_id is not None:
        branch = db.scalar(select(Branch).join(Lineage).where(
            Branch.id == branch_id, Lineage.family_id == family_id))
        if branch is None:
            raise HTTPException(status_code=404, detail="Салаа олдсонгүй.")
        conditions.append(Memory.id.in_(select(MemoryPersonTag.memory_id)
            .join(PersonLineageAssignment, PersonLineageAssignment.person_id == MemoryPersonTag.person_id)
            .where(PersonLineageAssignment.branch_id == branch_id,
                   MemoryPersonTag.person_id.in_(_visible_people_query(user, family_id)))))
    candidates = list(db.scalars(
        select(Memory.id).where(*conditions)
        .order_by(Memory.memory_date.desc().nullslast(), Memory.created_at.desc(), Memory.id)
    ).all())
    visible_ids = _memory_visible_to_member(
        db, family_id, user, candidates
    )
    visible = [memory_id for memory_id in candidates if memory_id in visible_ids]
    total = len(visible)
    page_ids = visible[(page - 1) * page_size : page * page_size]
    page_items = list(db.scalars(select(Memory).where(Memory.id.in_(page_ids))
        .order_by(Memory.memory_date.desc().nullslast(), Memory.created_at.desc(), Memory.id)
        .limit(page_size)).all()) if page_ids else []
    ids = [memory.id for memory in page_items]
    ranked_photos = select(
        Photo.id.label("photo_id"),
        Photo.memory_id.label("memory_id"),
        func.row_number().over(
            partition_by=Photo.memory_id,
            order_by=(Photo.created_at.desc(), Photo.id.desc()),
        ).label("row_number"),
    ).where(Photo.memory_id.in_(ids), Photo.storage_status == "ready").subquery() if ids else None
    photo_rows = db.scalars(
        select(Photo).join(ranked_photos, ranked_photos.c.photo_id == Photo.id)
        .where(ranked_photos.c.row_number <= 12)
        .order_by(ranked_photos.c.memory_id, ranked_photos.c.row_number)
    ).all() if ranked_photos is not None else []
    photos_by_memory: dict[UUID, list[Photo]] = {memory_id: [] for memory_id in ids}
    for photo in photo_rows:
        if photo.memory_id is None or photo.memory_id not in photos_by_memory:
            continue
        if len(photos_by_memory[photo.memory_id]) < 12:
            photos_by_memory[photo.memory_id].append(photo)
    page_photos = [photo for batch in photos_by_memory.values() for photo in batch]
    visible_photo_ids = _tagged_photo_visibility(db, family_id, user, page_photos)
    visible_media_memory_ids = {
        memory.id for memory in page_items
        if _memory_media_visible(db, family_id, user, memory)
    }
    for memory_id, batch in photos_by_memory.items():
        photos_by_memory[memory_id] = [
            photo for photo in batch
            if photo.id in visible_photo_ids and memory_id in visible_media_memory_ids
        ]
    photo_ids = [photo.id for batch in photos_by_memory.values() for photo in batch]
    tags_by_photo: dict[UUID, list[UUID]] = {photo_id: [] for photo_id in photo_ids}
    tag_rows = db.execute(
        select(PhotoPersonTag.photo_id, PhotoPersonTag.person_id).where(
            PhotoPersonTag.photo_id.in_(photo_ids),
            PhotoPersonTag.person_id.in_(_visible_people_query(user, family_id)),
        )
    ).all() if photo_ids else []
    for photo_id, tagged_person_id in tag_rows:
        tags_by_photo[photo_id].append(tagged_person_id)
    memory_ids = [memory.id for memory in page_items]
    all_tag_rows = db.execute(
        select(MemoryPersonTag.memory_id, MemoryPersonTag.person_id,
               Person.first_name, Person.last_name, Person.middle_name)
        .join(Person, Person.id == MemoryPersonTag.person_id)
        .where(
            MemoryPersonTag.memory_id.in_(memory_ids),
            MemoryPersonTag.person_id.in_(_visible_people_query(user, family_id)),
        )
        .order_by(Person.last_name, Person.first_name)
    ).all() if memory_ids else []
    tags_by_memory: dict[UUID, list[tuple[UUID, str | None, str | None, str | None]]] = {
        memory_id: [] for memory_id in memory_ids
    }
    for memory_id, tagged_person_id, first_name, last_name, middle_name in all_tag_rows:
        tags_by_memory[memory_id].append((tagged_person_id, first_name, last_name, middle_name))
    items = []
    summaries = interaction_summaries(db, memory_ids, user)
    author_ids = [memory.created_by for memory in page_items]
    author_rows = db.execute(select(User.id, User.display_name).where(
        User.id.in_(author_ids))).all() if author_ids else []
    authors: dict[UUID, str] = {uid: name for uid, name in author_rows}
    for memory in page_items:
        item = _memory_page_payload(memory, tags_by_memory[memory.id])
        item.update(summaries[memory.id])
        item["author_name"] = authors.get(memory.created_by, "Гэр бүлийн гишүүн")
        item["photos"] = [
            _photo_payload(photo, tags_by_photo[photo.id])
            for photo in photos_by_memory[memory.id]
        ]
        items.append(item)
    return {"items": items, "page": page, "page_size": page_size, "total": total,
            "has_next": page * page_size < total}


@router.post("/{family_id}/memories/{memory_id}/photos", status_code=201, response_model=PhotoResponse)
async def upload_photo(
    family_id: UUID,
    memory_id: UUID,
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    storage: ObjectStorage = Depends(get_storage),
):
    member, _ = _member(db, family_id, user)
    _retry_pending_cleanup(db, storage, family_id, user)
    memory = _visible_memory(db, family_id, memory_id, user)
    if not _can_edit_memory(db, memory, member, user):
        raise HTTPException(status_code=403, detail="Энэ дурсамжид зураг нэмэх эрхгүй.")
    _require_person_ids_scope(
        db, family_id, user, _memory_person_ids(db, memory.id), "manage_media"
    )
    settings = get_settings()
    remote_ip = _normalized_ip(request)
    limits = (
        ("photo_upload_user", str(user.id), settings.photo_upload_user_per_minute),
        ("photo_upload_family", str(family_id), settings.photo_upload_family_per_minute),
        ("photo_upload_ip", remote_ip, settings.photo_upload_ip_per_minute),
    )
    if any(not _consume_otp_rate(db, kind, value, limit) for kind, value, limit in limits):
        raise HTTPException(status_code=429, detail="Зургийг хэт олон удаа оруулах гэж байна. Түр хүлээнэ үү.")
    content_length = request.headers.get("content-length")
    if content_length:
        try:
            if int(content_length) > settings.photo_max_upload_bytes:
                raise HTTPException(status_code=413, detail="Зургийн файл тохируулсан хэмжээнээс хэтэрлээ.")
        except ValueError:
            raise HTTPException(status_code=400, detail="Хүсэлтийн хэмжээний мэдээлэл буруу байна.") from None
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > settings.photo_max_upload_bytes:
            raise HTTPException(status_code=413, detail="Зургийн файл тохируулсан хэмжээнээс хэтэрлээ.")
        data.extend(chunk)
    if not data:
        raise HTTPException(status_code=422, detail="Зургийн файл хоосон байна.")
    filename = unquote(request.headers.get("x-file-name", "photo"))
    mime_type, width, height, sanitized_original, thumbnail = _image_payload(
        filename, request.headers.get("content-type", ""), bytes(data)
    )
    if len(sanitized_original) > settings.photo_max_upload_bytes:
        raise HTTPException(status_code=413, detail="Боловсруулсан зургийн хэмжээ серверийн хязгаараас хэтэрлээ.")
    safe_filename = re.sub(
        r"[^\w.\- ]", "_", PurePath(filename.replace("\\", "/")).name
    )[:255] or "photo"
    # Rate-limiter and streaming can span commits/time. Recheck authorization
    # and guardian visibility under the family lock before creating metadata.
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    member, _ = _member(db, family_id, user)
    memory = _visible_memory(db, family_id, memory_id, user)
    if not _can_edit_memory(db, memory, member, user):
        raise HTTPException(status_code=403, detail="Энэ дурсамжид зураг нэмэх эрхгүй.")
    _require_person_ids_scope(db, family_id, user, _memory_person_ids(db, memory.id), "manage_media")
    photo_id = uuid4()
    object_prefix = f"families/{family_id}/memories/{memory_id}/photos/{photo_id}"
    original_key, thumbnail_key = f"{object_prefix}/original", f"{object_prefix}/thumbnail.jpg"
    created_photo = Photo(
        id=photo_id, family_id=family_id, memory_id=memory_id, object_key=original_key,
        thumbnail_object_key=thumbnail_key, original_filename=safe_filename,
        mime_type=mime_type, file_size=len(sanitized_original), width=width, height=height,
        uploaded_by=user.id, storage_status="uploading",
    )
    db.add(created_photo)
    try:
        db.flush()
        _audit(db, user, family_id, "photo.upload_started", "photo", created_photo.id)
        db.commit()
    except SQLAlchemyError as error:
        db.rollback()
        logger.warning(
            "Photo upload metadata initialization failed",
            extra={"event": "photo_upload_metadata_failed", "error_code": "DATABASE_UNAVAILABLE",
                   "error_type": type(error).__name__, "memory_id": str(memory_id),
                   "family_id": str(family_id)},
        )
        raise HTTPException(status_code=503, detail="Зургийг бүртгэж чадсангүй.") from error
    storage_started = time.perf_counter()
    try:
        storage.put(original_key, sanitized_original, mime_type)
        storage.put(thumbnail_key, thumbnail, "image/jpeg")
        storage_duration_ms = round((time.perf_counter() - storage_started) * 1000, 2)
        photo = db.get(Photo, photo_id)
        if photo is None:
            raise SQLAlchemyError("Photo upload record disappeared")
        photo.storage_status = "ready"
        _audit(db, user, family_id, "photo.created", "photo", photo.id)
        db.commit()
        logger.info(
            "Photo objects stored",
            extra={"event": "photo_upload_completed", "operation": "upload",
                   "storage_duration_ms": storage_duration_ms, "photo_id": str(photo_id),
                   "memory_id": str(memory_id), "family_id": str(family_id),
                   "provider": settings.storage_provider},
        )
    except Exception as error:
        db.rollback()
        photo = db.get(Photo, photo_id)
        if photo is not None:
            photo.storage_status = "deletion_pending"
            photo.cleanup_attempts += 1
            _audit(db, user, family_id, "photo.upload_failed", "photo", photo.id)
            try:
                db.commit()
            except SQLAlchemyError as state_error:
                db.rollback()
                logger.warning(
                    "Photo failure state update failed",
                    extra={"event": "photo_cleanup_state_failed", "error_code": "DATABASE_UNAVAILABLE",
                           "error_type": type(state_error).__name__, "photo_id": str(photo_id),
                           "family_id": str(family_id)},
                )
        try:
            _delete_objects(storage, [thumbnail_key, original_key])
            current = db.get(Photo, photo_id)
            if current is not None:
                db.delete(current)
                db.commit()
        except (HTTPException, SQLAlchemyError) as cleanup_error:
            db.rollback()
            if isinstance(cleanup_error, PhotoStorageFailure) and not cleanup_error.retryable:
                failed = db.get(Photo, photo_id)
                if failed is not None:
                    failed.cleanup_attempts = settings.photo_cleanup_max_attempts
                    db.commit()
            logger.warning(
                "Photo upload cleanup deferred",
                extra={"event": "photo_cleanup_failed", "operation": "delete",
                       "error_code": getattr(cleanup_error, "error_code", "STORAGE_UNAVAILABLE"),
                       "error_type": type(cleanup_error).__name__,
                       "photo_id": str(photo_id), "memory_id": str(memory_id),
                       "family_id": str(family_id), "provider": settings.storage_provider},
            )
        logger.warning(
            "Photo upload failed",
            extra={"event": "photo_upload_failed", "error_code": "STORAGE_UNAVAILABLE",
                   "error_type": type(error).__name__, "photo_id": str(photo_id),
                   "memory_id": str(memory_id), "family_id": str(family_id),
                   "provider": settings.storage_provider},
        )
        raise HTTPException(status_code=503, detail="Зургийг хадгалж чадсангүй.") from error
    return _photo_payload(photo)


@router.get("/{family_id}/memories/{memory_id}/photos", response_model=PhotoPageResponse)
def list_memory_photos(
    family_id: UUID,
    memory_id: UUID,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=24, ge=1, le=100),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    storage: ObjectStorage = Depends(get_storage),
):
    _member(db, family_id, user)
    _retry_pending_cleanup(db, storage, family_id, user)
    memory = _visible_memory(db, family_id, memory_id, user)
    return _visible_memory_photo_page(db, family_id, user, memory, page, page_size)


@router.get("/{family_id}/persons/{person_id}/photos", response_model=PhotoPageResponse)
def list_person_photos(
    family_id: UUID,
    person_id: UUID,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=50),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    _member(db, family_id, user)
    person = _person_in_family(db, family_id, person_id)
    _assert_person_visible(db, person, user)
    _require_minor_scope(db, family_id, person, user, "view_profile")
    visible_memory_ids = select(Memory.id).where(
        Memory.family_id == family_id,
        or_(Memory.visibility != "private", Memory.created_by == user.id),
    )
    conditions = [
        Photo.family_id == family_id,
        Photo.storage_status == "ready",
        Photo.memory_id.in_(visible_memory_ids),
        Photo.id.in_(select(PhotoPersonTag.photo_id).where(
            PhotoPersonTag.person_id == person_id
        )),
    ]
    memory_rows = db.scalars(
        select(Memory).where(Memory.id.in_(visible_memory_ids))
    ).all()
    allowed_memory_ids = {
        memory.id for memory in memory_rows
        if _memory_media_visible(db, family_id, user, memory)
    }
    filtered_conditions = (*conditions, Photo.memory_id.in_(allowed_memory_ids))
    visible_photos: list[Photo] = []
    offset = 0
    while True:
        batch = db.scalars(
            select(Photo)
            .where(*filtered_conditions)
            .order_by(Photo.created_at.desc(), Photo.id.desc())
            .offset(offset)
            .limit(100)
        ).all()
        if not batch:
            break
        visible_ids = _tagged_photo_visibility(db, family_id, user, batch)
        visible_photos.extend(photo for photo in batch if photo.id in visible_ids)
        offset += len(batch)
    total = len(visible_photos)
    start = (page - 1) * page_size
    photos = visible_photos[start : start + page_size]
    return {
        "items": [_photo_payload(photo, [person_id]) for photo in photos],
        "page": page, "page_size": page_size, "total": total,
        "has_next": page * page_size < total,
    }


@router.put("/{family_id}/photos/{photo_id}/tags")
def set_photo_tags(
    family_id: UUID,
    photo_id: UUID,
    body: PhotoTagsInput,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    member, _ = _member(db, family_id, user)
    photo = db.scalar(select(Photo).where(Photo.id == photo_id, Photo.family_id == family_id))
    if photo is None or photo.memory_id is None or photo.storage_status != "ready":
        raise HTTPException(status_code=404, detail="Зураг олдсонгүй.")
    memory = _visible_memory(db, family_id, photo.memory_id, user)
    if not _can_edit_memory(db, memory, member, user):
        raise HTTPException(status_code=403, detail="Зурагт хүн tag хийх эрхгүй.")
    _require_person_ids_scope(
        db, family_id, user, _memory_person_ids(db, memory.id), "manage_media"
    )
    _require_photo_scope(db, family_id, user, photo, "manage_media")
    people = set(body.person_ids)
    for person_id in people:
        person = _person_in_family(db, family_id, person_id)
        _assert_person_visible(db, person, user)
        _require_minor_scope(db, family_id, person, user, "manage_media")
    previous = set(db.scalars(
        select(PhotoPersonTag.person_id).where(PhotoPersonTag.photo_id == photo_id)
    ).all())
    if previous == people:
        return {"photo_id": photo_id, "person_ids": list(people)}
    db.execute(delete(PhotoPersonTag).where(PhotoPersonTag.photo_id == photo_id))
    db.add_all(PhotoPersonTag(photo_id=photo_id, person_id=person_id) for person_id in people)
    action = "photo.tags_removed" if previous - people and not people - previous else (
        "photo.tagged" if people - previous and not previous - people else "photo.tags_updated"
    )
    _audit(db, user, family_id, action, "photo", photo_id)
    db.commit()
    return {"photo_id": photo_id, "person_ids": list(people)}


@router.patch("/{family_id}/photos/{photo_id}", response_model=PhotoResponse)
def update_photo_metadata(
    family_id: UUID,
    photo_id: UUID,
    body: PhotoMetadataInput,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    member, _ = _member(db, family_id, user)
    photo = db.scalar(select(Photo).where(
        Photo.id == photo_id, Photo.family_id == family_id, Photo.storage_status == "ready"
    ))
    if photo is None or photo.memory_id is None:
        raise HTTPException(status_code=404, detail="Зураг олдсонгүй.")
    memory = _visible_memory(db, family_id, photo.memory_id, user)
    if not _can_edit_memory(db, memory, member, user):
        raise HTTPException(status_code=403, detail="Зургийн тайлбар засах эрхгүй.")
    _require_person_ids_scope(
        db, family_id, user, _memory_person_ids(db, memory.id), "manage_media"
    )
    _require_photo_scope(db, family_id, user, photo, "manage_media")
    updates = body.model_dump(exclude_unset=True)
    if "title" in updates and updates["title"] is not None:
        updates["title"] = updates["title"].strip() or None
    if "description" in updates and updates["description"] is not None:
        updates["description"] = updates["description"].strip() or None
    for field, value in updates.items():
        setattr(photo, field, value)
    if updates:
        _audit(db, user, family_id, "photo.metadata_updated", "photo", photo.id)
        db.commit()
    tag_rows = db.execute(
        select(PhotoPersonTag.person_id).where(PhotoPersonTag.photo_id == photo.id)
    ).scalars().all()
    return _photo_payload(photo, list(tag_rows))


@router.get("/{family_id}/photos/{photo_id}/content")
def get_photo_content(
    family_id: UUID,
    photo_id: UUID,
    variant: str = Query(default="original", pattern="^(original|thumbnail)$"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    storage: ObjectStorage = Depends(get_storage),
):
    try:
        _member(db, family_id, user)
    except HTTPException:
        _record_denied_access(db, user, family_id, photo_id, "photo.access_denied")
        raise
    photo = db.scalar(select(Photo).where(Photo.id == photo_id, Photo.family_id == family_id))
    if photo is None or photo.memory_id is None or photo.storage_status != "ready":
        _record_denied_access(db, user, family_id, photo_id, "photo.access_denied")
        raise HTTPException(status_code=404, detail="Зураг олдсонгүй.")
    try:
        memory = _visible_memory(db, family_id, photo.memory_id, user)
        if not _memory_media_visible(db, family_id, user, memory):
            raise HTTPException(status_code=404, detail="Зураг олдсонгүй.")
        _require_photo_scope(db, family_id, user, photo, "view_profile")
        if photo_id not in _tagged_photo_visibility(db, family_id, user, [photo]):
            raise HTTPException(status_code=404, detail="Зураг олдсонгүй.")
    except HTTPException as error:
        if error.status_code in {403, 404}:
            _record_denied_access(db, user, family_id, photo_id, "photo.access_denied")
            raise HTTPException(status_code=404, detail="Зураг олдсонгүй.") from error
        raise
    try:
        original_key, thumbnail_key = _expected_object_keys(photo)
    except HTTPException:
        _record_denied_access(db, user, family_id, photo_id, "photo.storage_key_rejected")
        raise
    if photo.mime_type not in {"image/jpeg", "image/png", "image/webp"}:
        _record_denied_access(db, user, family_id, photo_id, "photo.mime_rejected")
        raise HTTPException(status_code=404, detail="Зураг олдсонгүй.")
    key = thumbnail_key if variant == "thumbnail" else original_key
    if not key:
        raise HTTPException(status_code=404, detail="Зургийн хувилбар олдсонгүй.")
    storage_started = time.perf_counter()
    try:
        data = storage.get(key)
    except Exception as error:
        logger.warning(
            "Photo read failed",
            extra={"event": "storage_operation_failed", "operation": "read",
                   "error_code": "STORAGE_UNAVAILABLE", "error_type": type(error).__name__,
                   "photo_id": str(photo_id), "memory_id": str(photo.memory_id),
                   "family_id": str(family_id), "provider": get_settings().storage_provider,
                   "storage_duration_ms": round((time.perf_counter() - storage_started) * 1000, 2)},
        )
        raise HTTPException(status_code=503, detail="Зураг ачаалж чадсангүй.") from error
    logger.info(
        "Photo object retrieved",
        extra={"event": "photo_read_completed", "operation": "read",
               "photo_id": str(photo_id), "memory_id": str(photo.memory_id),
               "family_id": str(family_id), "provider": get_settings().storage_provider,
               "storage_duration_ms": round((time.perf_counter() - storage_started) * 1000, 2)},
    )
    return Response(
        content=data, media_type="image/jpeg" if variant == "thumbnail" else photo.mime_type,
        headers={
            "Cache-Control": "private, no-store",
            "Pragma": "no-cache",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "Cross-Origin-Resource-Policy": "same-site",
        },
    )


@router.delete("/{family_id}/photos/{photo_id}", status_code=204)
def delete_photo(
    family_id: UUID,
    photo_id: UUID,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
    storage: ObjectStorage = Depends(get_storage),
):
    db.execute(select(Family.id).where(Family.id == family_id).with_for_update())
    member, _ = _member(db, family_id, user)
    photo = db.scalar(select(Photo).where(Photo.id == photo_id, Photo.family_id == family_id))
    if photo is None or photo.memory_id is None:
        raise HTTPException(status_code=404, detail="Зураг олдсонгүй.")
    memory = _visible_memory(db, family_id, photo.memory_id, user)
    if not _can_edit_memory(db, memory, member, user):
        raise HTTPException(status_code=403, detail="Зураг устгах эрхгүй.")
    _require_person_ids_scope(
        db, family_id, user, _memory_person_ids(db, memory.id), "manage_media"
    )
    _require_photo_scope(db, family_id, user, photo, "manage_media")
    max_attempts = get_settings().photo_cleanup_max_attempts
    was_pending = photo.storage_status == "deletion_pending"
    photo_id_text, memory_id_text = str(photo.id), str(photo.memory_id)
    try:
        original_key, thumbnail_key = _expected_object_keys(photo)
    except HTTPException:
        db.execute(
            update(Photo).where(Photo.id == photo_id, Photo.family_id == family_id).values(
                storage_status="deletion_pending", cleanup_attempts=max_attempts
            )
        )
        db.commit()
        logger.error(
            "Photo cleanup stopped for invalid storage metadata",
            extra={"event": "photo_cleanup_exhausted", "error_code": "INVALID_STORAGE_KEY",
                   "photo_id": photo_id_text, "memory_id": memory_id_text,
                   "family_id": str(family_id), "attempt": max_attempts,
                   "max_attempts": max_attempts},
        )
        raise
    # Claim the attempt and hide the row in one statement. A concurrent worker
    # either loses the claim (rowcount 0) or sees the spent budget, so the row
    # is never deleted twice and the retry budget cannot be over-subscribed.
    claim = db.execute(
        update(Photo)
        .where(
            Photo.id == photo_id,
            Photo.family_id == family_id,
            Photo.cleanup_attempts < max_attempts,
        )
        .values(storage_status="deletion_pending", cleanup_attempts=Photo.cleanup_attempts + 1)
    )
    if _dml_rowcount(claim) != 1:
        db.rollback()
        logger.error(
            "Photo cleanup retry limit reached",
            extra={"event": "photo_cleanup_exhausted", "error_code": "RETRY_LIMIT_REACHED",
                   "photo_id": photo_id_text, "memory_id": memory_id_text,
                   "family_id": str(family_id), "max_attempts": max_attempts},
        )
        raise HTTPException(status_code=503, detail="Зургийг устгах оролдлогын хязгаарт хүрлээ.")
    attempt = db.scalar(select(Photo.cleanup_attempts).where(Photo.id == photo_id)) or 1
    if not was_pending:
        _audit(db, user, family_id, "photo.delete_requested", "photo", photo_id)
    db.commit()
    try:
        _delete_objects(storage, [thumbnail_key, original_key])
    except HTTPException as error:
        if not getattr(error, "retryable", True):
            db.execute(
                update(Photo).where(Photo.id == photo_id, Photo.family_id == family_id)
                .values(cleanup_attempts=max_attempts)
            )
            db.commit()
        logger.warning(
            "Photo deletion deferred",
            extra={"event": "photo_cleanup_failed", "operation": "delete",
                   "error_code": getattr(error, "error_code", "STORAGE_UNAVAILABLE"),
                   "photo_id": photo_id_text, "memory_id": memory_id_text,
                   "family_id": str(family_id), "attempt": attempt,
                   "max_attempts": max_attempts},
        )
        raise
    # Idempotent removal: if another claimant already removed the row, this is
    # a no-op success rather than a stale-ORM failure.
    deleted = db.execute(delete(Photo).where(Photo.id == photo_id, Photo.family_id == family_id))
    if _dml_rowcount(deleted):
        _audit(db, user, family_id, "photo.deleted", "photo", photo_id)
    db.commit()
    return Response(status_code=204)
