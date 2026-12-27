"""Family membership does not confer administration of other people's records."""

from uuid import UUID

import pytest
from conftest import TEST_PASSWORD, register_verified
from sqlalchemy import select

from app.models import AdminGrant, FamilyMember, Lineage, Person, UserPersonLink


def setup_records(client, database, *, role="owner", admin_role=None):
    register_verified(client, f"creator-{role}-{admin_role or 'family'}@example.com")
    creator_id = UUID(client.get("/api/v1/auth/me").json()["id"])
    register_verified(client, f"policy-{role}-{admin_role or 'family'}@example.com")
    user_id = UUID(client.get("/api/v1/auth/me").json()["id"])
    family_id = client.post("/api/v1/families", json={"name": "Local policy test"}).json()["id"]
    endpoint = f"/api/v1/families/{family_id}/persons"
    own = client.post(endpoint, json={"first_name": "Own test profile", "birth_date": "1980-01-01"}).json()["id"]
    other = client.post(endpoint, json={"first_name": "Other test profile", "birth_date": "1980-01-01"}).json()["id"]
    with database() as db:
        other_person = db.get(Person, UUID(other))
        other_person.created_by = creator_id
        member = db.scalar(select(FamilyMember).where(FamilyMember.user_id == user_id, FamilyMember.family_id == UUID(family_id)))
        member.role = role
        db.add(UserPersonLink(user_id=user_id, person_id=UUID(own), linked_by=user_id))
        lineage = Lineage(family_id=UUID(family_id), name="Local branch")
        db.add(lineage)
        if admin_role:
            db.add(AdminGrant(user_id=user_id, role=admin_role))
        db.commit()
        lineage_id = str(lineage.id)
    return family_id, own, other, lineage_id


@pytest.mark.parametrize("role", ["owner", "editor", "member"])
def test_family_roles_cannot_administer_other_people_but_keep_context_read(client, database, role):
    family, own, other, lineage = setup_records(client, database, role=role)
    base = f"/api/v1/families/{family}"
    person = f"{base}/persons/{other}"
    assert client.get(f"{base}/people").status_code == 200
    assert client.get(f"{base}/persons").status_code == 200
    profile = client.get(person)
    assert profile.status_code == 200
    can_edit = role in {"owner", "editor"}
    assert profile.json()["can_edit_profile"] is can_edit
    assert client.patch(person, json={"first_name": "Forbidden change"}).status_code == (200 if can_edit else 403)
    assert client.put(f"{person}/biography", json={"content": "Forbidden change"}).status_code == (200 if can_edit else 403)
    assert client.post(f"{person}/events", json={"event_type": "other", "title": "Forbidden change", "event_date": "2000-01-01"}).status_code == (201 if can_edit else 403)
    assert client.put(f"{person}/lineage-assignment", json={"lineage_id": lineage}).status_code == (200 if can_edit else 403)
    assert client.put(f"{base}/featured-person", json={"person_id": other}).status_code == (200 if can_edit else 403)
    if not can_edit:
        # A plain member never gains another person's records or photo management.
        assert client.post(f"{person}/profile-photo", content=b"fake", headers={"Content-Type": "image/png"}).status_code == 403
        assert client.delete(f"{person}/profile-photo").status_code == 403
        assert client.delete(person).status_code == 403
    assert client.get(person).json()["first_name"] == ("Forbidden change" if can_edit else "Other test profile")
    # The same role may edit its own linked adult profile.
    own_endpoint = f"{base}/persons/{own}"
    assert client.get(own_endpoint).json()["can_edit_profile"] is True
    assert client.patch(own_endpoint, json={"first_name": "Updated own profile"}).status_code == 200
    assert client.put(f"{own_endpoint}/biography", json={"content": "Own biography"}).status_code == 200
    assert client.post(f"{own_endpoint}/events", json={"event_type": "other", "title": "Own event", "event_date": "2000-01-01"}).status_code == 201
    assert client.delete(f"{own_endpoint}/profile-photo").status_code == 204


@pytest.mark.parametrize("admin_role", ["ADMIN", "MODERATOR", "SUPER_ADMIN"])
def test_global_admin_directory_does_not_grant_operator_person_writes(client, database, admin_role):
    family, _, other, lineage = setup_records(client, database, role="member", admin_role=admin_role)
    base = f"/api/v1/families/{family}"
    person = f"{base}/persons/{other}"
    assert client.get(f"{base}/people").status_code == 200
    # Global grants never satisfy family-scoped person write checks.
    assert client.patch(person, json={"first_name": "Admin edit"}).status_code == 403
    assert client.put(f"{person}/lineage-assignment", json={"lineage_id": lineage}).status_code == 403
    assert client.put(f"{base}/featured-person", json={"person_id": other}).status_code == 403
    assert client.delete(f"{person}/profile-photo").status_code == 403
    with database() as db:
        assert db.get(Person, UUID(other)).first_name == "Other test profile"


def test_directory_admin_grant_does_not_bypass_family_membership(client, database):
    family, _, _, _ = setup_records(client, database)
    register_verified(client, "unrelated-directory-admin@example.com")
    user_id = UUID(client.get("/api/v1/auth/me").json()["id"])
    with database() as db:
        db.add(AdminGrant(user_id=user_id, role="SUPER_ADMIN"))
        db.commit()
    assert client.get(f"/api/v1/families/{family}/people").status_code == 403


def test_self_edit_does_not_allow_turning_profile_into_minor_without_guardian_scope(client, database):
    family, own, _, _ = setup_records(client, database)
    endpoint = f"/api/v1/families/{family}/persons/{own}"
    assert client.patch(endpoint, json={"birth_date": "2020-01-01"}).status_code == 403
    assert client.get(endpoint).json()["birth_date"] == "1980-01-01"


def test_creator_member_can_edit_own_created_relative_but_not_others(client, database):
    register_verified(client, "other-member@example.com")
    other_user_id = UUID(client.get("/api/v1/auth/me").json()["id"])

    register_verified(client, "creator-member@example.com")
    creator_id = UUID(client.get("/api/v1/auth/me").json()["id"])
    family_id = client.post("/api/v1/families", json={"name": "Creator relative policy"}).json()["id"]
    rel_id = client.post(
        f"/api/v1/families/{family_id}/persons",
        json={"first_name": "Created Sister", "birth_date": "1988-04-12"},
    ).json()["id"]

    with database() as db:
        member = db.scalar(
            select(FamilyMember).where(
                FamilyMember.user_id == creator_id,
                FamilyMember.family_id == UUID(family_id),
            )
        )
        member.role = "member"
        db.add(FamilyMember(family_id=UUID(family_id), user_id=other_user_id, role="member"))
        db.commit()

    rel_endpoint = f"/api/v1/families/{family_id}/persons/{rel_id}"
    assert client.get(rel_endpoint).json()["can_edit_profile"] is True
    assert client.patch(rel_endpoint, json={"first_name": "Edited Created Sister"}).status_code == 200

    # Another plain member who did NOT create that relative cannot edit it
    client.post("/api/v1/auth/login", json={"email": "other-member@example.com", "password": TEST_PASSWORD})
    assert client.get(rel_endpoint).json()["can_edit_profile"] is False
    assert client.patch(rel_endpoint, json={"first_name": "Should Be Blocked"}).status_code == 403



def test_target_generation_down_up_placeholder_editing_and_force_delete(client, database):
    register_verified(client, "gen-owner@example.com")
    family_id = client.post("/api/v1/families", json={"name": "Үе шилжүүлэх туршилт"}).json()["id"]
    yadam = client.post(f"/api/v1/families/{family_id}/persons", json={"first_name": "Ядамсүрэн", "gender": "male"}).json()
    baavai = client.post(f"/api/v1/families/{family_id}/persons", json={"first_name": "Баавай", "gender": "female"}).json()
    dagmidmaa = client.post(f"/api/v1/families/{family_id}/persons", json={"first_name": "Дагмидмаа", "gender": "female"}).json()
    tuvshoo = client.post(f"/api/v1/families/{family_id}/persons", json={"first_name": "Түвшинтулга", "gender": "male"}).json()
    client.post(f"/api/v1/families/{family_id}/relationships/parent-child", json={"parent_id": yadam["id"], "child_id": baavai["id"]})
    client.post(f"/api/v1/families/{family_id}/relationships/parent-child", json={"parent_id": baavai["id"], "child_id": dagmidmaa["id"]})
    client.post(f"/api/v1/families/{family_id}/relationships/parent-child", json={"parent_id": dagmidmaa["id"], "child_id": tuvshoo["id"]})

    # Shift Дагмидмаа from 3 -> 4 (inserts 1 placeholder 'Тодорхойгүй' at gen 3)
    down = client.put(
        f"/api/v1/families/{family_id}/persons/{dagmidmaa['id']}/parent",
        json={"target_generation": 4},
    )
    assert down.status_code == 200, down.text
    down_data = down.json()
    assert down_data["generation"] == 4
    assert down_data["inserted_count"] == 1
    placeholder_id = down_data["new_parent_id"]
    assert placeholder_id

    # Shift back UP 4 -> 3 (auto-cleans empty placeholder 'Тодорхойгүй')
    up = client.put(
        f"/api/v1/families/{family_id}/persons/{dagmidmaa['id']}/parent",
        json={"target_generation": 3},
    )
    assert up.status_code == 200, up.text
    assert up.json()["generation"] == 3
    assert up.json()["cleaned_placeholders"] == 1
    remaining_ids = {p["id"] for p in client.get(f"/api/v1/families/{family_id}/persons").json()}
    assert placeholder_id not in remaining_ids

    # Shift down again 3 -> 4 and verify a regular member can fill in 'Тодорхойгүй'
    down2 = client.put(
        f"/api/v1/families/{family_id}/persons/{dagmidmaa['id']}/parent",
        json={"target_generation": 4},
    )
    ph2_id = down2.json()["new_parent_id"]
    register_verified(client, "gen-member@example.com")
    member_uid = UUID(client.get("/api/v1/auth/me").json()["id"])
    with database.begin() as db:
        db.add(FamilyMember(family_id=UUID(family_id), user_id=member_uid, role="member"))
    fill_res = client.patch(
        f"/api/v1/families/{family_id}/persons/{ph2_id}",
        json={"first_name": "Чермон", "gender": "male"},
    )
    assert fill_res.status_code == 200, fill_res.text
    # Once named, a non-creator regular member can no longer overwrite it
    assert client.patch(
        f"/api/v1/families/{family_id}/persons/{ph2_id}",
        json={"first_name": "Overwrite"},
    ).status_code == 403

    # Owner can force-delete a connected person cleanly into Trash
    assert client.post("/api/v1/auth/login", json={"email": "gen-owner@example.com", "password": TEST_PASSWORD}).status_code == 200
    assert client.delete(f"/api/v1/families/{family_id}/persons/{tuvshoo['id']}?force=true").status_code == 204
