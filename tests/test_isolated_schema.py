"""REQ-426: the scripted test schema equals what `metadata.create_all` builds."""

import asyncio
from uuid import uuid4

from sqlalchemy import text

from app.db.base import Base

CATALOG = {
    "columns": """
        SELECT c.relname, a.attnum, a.attname, format_type(a.atttypid, a.atttypmod),
               a.attnotnull, a.attidentity, a.attgenerated, pg_get_expr(d.adbin, d.adrelid)
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
        WHERE c.relnamespace = CAST(:schema AS regnamespace) AND c.relkind IN ('r', 'p')
          AND a.attnum > 0 AND NOT a.attisdropped
    """,
    "constraints": """
        SELECT conrelid::regclass::text, conname, contype::text, pg_get_constraintdef(oid)
        FROM pg_constraint WHERE connamespace = CAST(:schema AS regnamespace)
    """,
    "indexes": "SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = :schema",
    "triggers": """
        SELECT c.relname, t.tgname, pg_get_triggerdef(t.oid)
        FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE c.relnamespace = CAST(:schema AS regnamespace) AND NOT t.tgisinternal
    """,
    "relations": """
        SELECT relname, relkind::text FROM pg_class
        WHERE relnamespace = CAST(:schema AS regnamespace)
    """,
}


async def _catalog(connection, schema: str) -> dict[str, list[str]]:
    result = {}
    for name, query in CATALOG.items():
        rows = await connection.execute(text(query), {"schema": schema})
        result[name] = sorted(repr(tuple(row)).replace(f"{schema}.", "") for row in rows)
    return result


def test_scripted_schema_is_identical_to_metadata_create_all(postgis_db_sessionmaker) -> None:
    engine = postgis_db_sessionmaker.kw["bind"]
    reference = f"test_{uuid4().hex}"

    async def compare() -> None:
        async with engine.connect() as connection:
            scripted = await connection.scalar(text("SELECT current_schema()"))
            actual = await _catalog(connection, scripted)
            await connection.execute(text(f"CREATE SCHEMA {reference}"))
            await connection.execute(text(f"SET LOCAL search_path TO {reference}, public"))
            await connection.execution_options(schema_translate_map={None: reference})
            await connection.run_sync(Base.metadata.create_all)
            expected = await _catalog(connection, reference)
            await connection.rollback()
        assert len(expected["columns"]) > len(Base.metadata.tables)
        for name in CATALOG:
            assert actual[name] == expected[name], name

    asyncio.run(compare())
