"""Company admission through an existing invitation code."""

import uuid

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.tenant_setting import TenantSetting

_INVITE_JOIN_KEY = "invite_code_join_enabled"


async def invite_code_join_enabled(db: AsyncSession, tenant_id: uuid.UUID) -> bool:
    result = await db.execute(select(TenantSetting.value).where(
        TenantSetting.tenant_id == tenant_id, TenantSetting.key == _INVITE_JOIN_KEY))
    value = result.scalar_one_or_none()
    return value is None or value.get("enabled") is True


async def set_invite_code_join_enabled(db: AsyncSession, tenant_id: uuid.UUID, enabled: bool) -> None:
    setting = insert(TenantSetting).values(tenant_id=tenant_id, key=_INVITE_JOIN_KEY, value={"enabled": enabled})
    await db.execute(setting.on_conflict_do_update(
        index_elements=[TenantSetting.tenant_id, TenantSetting.key],
        set_={"value": setting.excluded.value, "updated_at": func.now()}))
