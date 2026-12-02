from datetime import date
from uuid import UUID

from app.models import (
    AdminGrant,
    Family,
    FamilyMember,
    FamilyPerson,
    LifeEvent,
    Marriage,
    ParentChildRelationship,
    Person,
)
from tests.conftest import TEST_PASSWORD, register_verified


def test_merge_duplicate_persons_and_export_backup(client, database, email_provider):
    assert register_verified(client, "supermerge@example.com", TEST_PASSWORD, email_provider).status_code == 201
    user_id = UUID(client.get("/api/v1/auth/me").json()["id"])

    with database.begin() as db:
        db.add(AdminGrant(user_id=user_id, role="SUPER_ADMIN"))
        fam = Family(name="Гуулингийнхан Тест", created_by=user_id)
        db.add(fam)
        db.flush()
        db.add(FamilyMember(family_id=fam.id, user_id=user_id, role="owner"))

        parent = Person(first_name="Өвөө", last_name="Бат", gender="male", created_by=user_id)
        primary = Person(first_name="Болд", last_name="Бат", gender="male", created_by=user_id)
        dup = Person(
            first_name="Болд",
            last_name="Бат",
            gender="male",
            birth_date=date(1985, 5, 10),
            birth_place="Улаанбаатар",
            created_by=user_id,
        )
        child = Person(first_name="Тэмүүлэн", last_name="Болд", gender="male", created_by=user_id)
        spouse = Person(first_name="Сарнай", last_name="Дорж", gender="female", created_by=user_id)
        db.add_all([parent, primary, dup, child, spouse])
        db.flush()

        for p in (parent, primary, dup, child, spouse):
            db.add(FamilyPerson(family_id=fam.id, person_id=p.id, added_by=user_id))

        db.add(ParentChildRelationship(parent_id=parent.id, child_id=primary.id, created_by=user_id))
        db.add(ParentChildRelationship(parent_id=dup.id, child_id=child.id, created_by=user_id))
        m1, m2 = (dup.id, spouse.id) if str(dup.id) < str(spouse.id) else (spouse.id, dup.id)
        db.add(Marriage(person_1_id=m1, person_2_id=m2, status="married", created_by=user_id))
        db.add(LifeEvent(person_id=dup.id, event_type="education", title="Сургууль төгсөв", created_by=user_id))
        fam_id = fam.id
        primary_id = primary.id
        dup_id = dup.id

    # Merge dup -> primary
    merge_res = client.post(
        f"/api/v1/admin/families/{fam_id}/persons/merge",
        json={"primary_person_id": str(primary_id), "duplicate_person_id": str(dup_id)},
    )
    assert merge_res.status_code == 200, merge_res.text
    payload = merge_res.json()
    assert payload["merged"] is True
    assert payload["moved_relationships"] == 1
    assert payload["moved_marriages"] == 1
    assert payload["moved_events"] == 1

    # Verify export JSON contains merged data and no duplicate
    export_res = client.get(f"/api/v1/admin/families/{fam_id}/export/json")
    assert export_res.status_code == 200, export_res.text
    backup = export_res.json()
    assert backup["schema_version"] == "1.0"
    assert len(backup["persons"]) == 4  # dup removed
    merged_primary = next(p for p in backup["persons"] if p["id"] == str(primary_id))
    assert merged_primary["birth_date"] == "1985-05-10"
    assert merged_primary["birth_place"] == "Улаанбаатар"
    assert len(backup["parent_child_relationships"]) == 2
    assert len(backup["marriages"]) == 1
    assert len(backup["life_events"]) == 1
    assert backup["life_events"][0]["person_id"] == str(primary_id)
