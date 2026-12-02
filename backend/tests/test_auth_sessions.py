from datetime import UTC, datetime, timedelta
from uuid import UUID

from app.models import UserSession
from tests.conftest import TEST_PASSWORD, register_verified


def test_list_and_revoke_active_sessions(client, database, email_provider):
    assert register_verified(client, "sessions-user@example.com", TEST_PASSWORD, email_provider).status_code == 201
    user_id = UUID(client.get("/api/v1/auth/me").json()["id"])

    # Seed two extra active sessions (simulating other devices)
    with database.begin() as db:
        other1 = UserSession(
            user_id=user_id,
            token_hash="a" * 64,
            expires_at=datetime.now(UTC) + timedelta(days=7),
        )
        other2 = UserSession(
            user_id=user_id,
            token_hash="b" * 64,
            expires_at=datetime.now(UTC) + timedelta(days=7),
        )
        db.add_all([other1, other2])
        db.flush()
        other1_id = str(other1.id)

    sessions = client.get("/api/v1/auth/sessions")
    assert sessions.status_code == 200, sessions.text
    rows = sessions.json()
    assert len(rows) == 3
    assert sum(1 for r in rows if r["is_current"]) == 1

    # Revoke single other session
    del_res = client.delete(f"/api/v1/auth/sessions/{other1_id}")
    assert del_res.status_code == 204, del_res.text

    # Revoke remaining other sessions
    rev_res = client.post("/api/v1/auth/sessions/revoke-others")
    assert rev_res.status_code == 200, rev_res.text
    assert rev_res.json()["revoked_count"] == 1

    # Current session remains active
    remaining = client.get("/api/v1/auth/sessions").json()
    assert len(remaining) == 1
    assert remaining[0]["is_current"] is True
