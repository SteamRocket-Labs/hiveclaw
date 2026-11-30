import re
from pathlib import Path


def test_operator_preview_sql_has_no_write_statements():
    sql = (Path(__file__).resolve().parents[1] / "app/ops/runtime_retention_dry_run.sql").read_text()
    assert not re.search(r"\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER|VACUUM)\b", sql, re.IGNORECASE)
    from app.ops.runtime_retention import PREVIEW_SQL

    assert sql.split(";", 1)[1].strip() == PREVIEW_SQL.replace(":days", ":'days'") + ";"
