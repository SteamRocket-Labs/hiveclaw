"""Who gets the owner read of an older file version (UI v3 wave 3 round 2), without a database.

The decision opens the older version for its private owner only. Every other reader, and every file whose private
ownership cannot be shown from the file's own records, keeps the source walk.
"""

from __future__ import annotations

from types import SimpleNamespace
from uuid import uuid4

import pytest

TENANT, READER = uuid4(), uuid4()


class _Db:
    """Counts reads: a refusal that needs no session must not look one up."""

    def __init__(self, *sessions):
        self.sessions = {session.id: session for session in sessions}
        self.gets = 0

    async def get(self, _model, identity):
        self.gets += 1
        return self.sessions.get(identity)


def _session(*, user=READER, tenant=TENANT, audience=None, root="self", identity=None):
    identity = identity or uuid4()
    return SimpleNamespace(id=identity, user_id=user, tenant_id=tenant, audience_kind=audience,
        root_session_id=identity if root == "self" else root)


def _decision(source="resource_owner", root=None, audience=None, manifest=True):
    return SimpleNamespace(authority_source=source, root_session_id=root,
        manifest=SimpleNamespace(audience_kind=audience) if manifest else None)


async def _read(db, decision, tenant=TENANT):
    from app.api.files import _owner_private_version_read

    return await _owner_private_version_read(db, SimpleNamespace(id=READER), decision, tenant)


@pytest.mark.parametrize("source", ["scoped_business_admin", "resource_grant", "operator_inspection", "new_resource_owner",
    "session_owner", "runtime_principal"])
async def test_only_the_file_owner_authority_sources_can_be_an_owner_read(source):
    mine = _session()
    db = _Db(mine)
    assert await _read(db, _decision(source=source, root=mine.id)) is False
    assert await _read(db, _decision(source=source, root=None)) is False
    assert db.gets == 0  # refused before any read


@pytest.mark.parametrize("decision", [_decision(manifest=False), _decision(audience="group"),
    _decision(audience="business_team")])
async def test_a_file_that_is_not_provably_private_is_not_an_owner_read(decision):
    db = _Db()
    assert await _read(db, decision) is False
    assert db.gets == 0


@pytest.mark.parametrize("audience", [None, "private"])
async def test_a_file_with_no_root_conversation_is_the_owners_only_when_they_own_the_file_itself(audience):
    db = _Db()
    assert await _read(db, _decision(source="resource_owner", audience=audience)) is True
    # A root-session owner needs a root session; without one the claim cannot be true.
    assert await _read(db, _decision(source="root_session_owner", audience=audience)) is False
    assert db.gets == 0


@pytest.mark.parametrize("source", ["resource_owner", "root_session_owner"])
@pytest.mark.parametrize("audience", [None, "private"])
async def test_the_readers_own_private_root_conversation_is_an_owner_read(source, audience):
    mine = _session(audience=audience, root=None)
    assert await _read(_Db(mine), _decision(source=source, root=mine.id)) is True
    own_root = _session(audience=audience)  # a root whose root_session_id points at itself
    assert await _read(_Db(own_root), _decision(source=source, root=own_root.id)) is True


@pytest.mark.parametrize("session", [
    _session(user=uuid4()),  # somebody else's conversation
    _session(user=None),  # no person at all
    _session(tenant=uuid4()),  # another tenant, even when nothing but Python checks it
    _session(audience="group"),
    _session(audience="business_team"),
    _session(audience="something_new"),  # an allowlist, not "anything but group"
    _session(root=uuid4()),  # a child conversation is refused, not walked up to its root
], ids=["other_user", "no_user", "other_tenant", "group", "business_team", "unknown_audience", "child"])
async def test_a_root_conversation_that_is_not_the_readers_own_private_root_is_refused(session):
    for source in ("resource_owner", "root_session_owner"):
        assert await _read(_Db(session), _decision(source=source, root=session.id)) is False


async def test_a_root_conversation_that_cannot_be_loaded_is_refused():
    assert await _read(_Db(), _decision(root=uuid4())) is False
