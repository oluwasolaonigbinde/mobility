"""The database's own protection rules (guard triggers and their functions) for test schemas.

Only the migrations create them, so `Base.metadata.create_all` alone builds a database that
allows what the real one refuses. `fixtures/database_guards.sql` is generated from a migrated
database and test_database_baseline.py fails when the two differ. After a migration changes a
guard, from the repository root with TEST_DATABASE_URL set:

    PYTHONPATH=. python tests/database_guards.py > tests/fixtures/database_guards.sql
"""

import asyncio
import functools
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession, create_async_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool

GUARDS_FILE = Path(__file__).parent / "fixtures" / "database_guards.sql"

FUNCTIONS = """
    SELECT pg_get_functiondef(p.oid) FROM pg_proc p
    WHERE p.pronamespace = CAST(:schema AS regnamespace) AND p.prorettype = 'trigger'::regtype
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'
      )
    ORDER BY p.proname
"""
# A partition's copy of its parent's trigger is made by PostgreSQL itself.
TRIGGERS = """
    SELECT c.relname, t.tgname, pg_get_triggerdef(t.oid), t.tgenabled::text
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE c.relnamespace = CAST(:schema AS regnamespace)
      AND NOT t.tgisinternal AND t.tgparentid = 0
    ORDER BY c.relname, t.tgname
"""
ENABLED = {"O": None, "A": "ENABLE ALWAYS", "R": "ENABLE REPLICA", "D": "DISABLE"}


@functools.cache
def guards_sql() -> str:
    """Names are unqualified, so the caller's search_path picks the schema."""
    return GUARDS_FILE.read_text()


async def lift_guards(session: AsyncSession, *tables: Any) -> None:
    """Let this transaction seed a past the app itself could never write; the guards of
    the named models or tables are back before it commits. For a test's setup only."""
    names = [getattr(table, "__tablename__", None) or table.name for table in tables]
    await session.run_sync(_settle_waiting_checks)
    for name in names:
        await session.execute(text(f"ALTER TABLE {name} DISABLE TRIGGER USER"))

    def restore(sync_session) -> None:
        _restore_guards(sync_session, names)

    event.listen(session.sync_session, "before_commit", restore, once=True)


@asynccontextmanager
async def guards_lifted(session: AsyncSession, *tables: Any) -> AsyncIterator[None]:
    """The same for one block, when the app's own code runs later in the transaction."""
    await lift_guards(session, *tables)
    yield
    names = [getattr(table, "__tablename__", None) or table.name for table in tables]
    await session.run_sync(_restore_guards, names)


def _settle_waiting_checks(session: Session) -> None:
    """A table with a check still waiting for the commit cannot be altered."""
    session.flush()
    session.execute(text("SET CONSTRAINTS ALL IMMEDIATE"))
    session.execute(text("SET CONSTRAINTS ALL DEFERRED"))


def _restore_guards(session: Session, tables: list[str]) -> None:
    _settle_waiting_checks(session)
    for table in tables:
        session.execute(text(f"ALTER TABLE {table} ENABLE TRIGGER USER"))
        for line in guards_sql().splitlines():
            if line.startswith(f"ALTER TABLE {table} "):
                session.execute(text(line))


async def read_guards(connection: AsyncConnection, schema: str) -> str:
    """The guards one schema really has, in the form of the generated file."""
    parameters = {"schema": schema}
    statements = [
        definition.strip() + ";"
        for definition in (await connection.scalars(text(FUNCTIONS), parameters)).all()
    ]
    for table, trigger, definition, enabled in await connection.execute(text(TRIGGERS), parameters):
        statements.append(f"{definition};")
        if mode := ENABLED[enabled]:
            statements.append(f"ALTER TABLE {table} {mode} TRIGGER {trigger};")
    return "\n".join(statements).replace(f"{schema}.", "") + "\n"


async def read_migrated_guards(migrated_url: str) -> str:
    engine = create_async_engine(migrated_url, poolclass=NullPool)
    try:
        async with engine.connect() as connection:
            return await read_guards(connection, "public")
    finally:
        await engine.dispose()


def main() -> None:
    from alembic.config import Config
    from database_helpers import configured_postgres_url, create_database_from_url, drop_database

    from alembic import command
    from app.core.config import get_settings

    url = asyncio.run(create_database_from_url(configured_postgres_url()))
    try:
        os.environ["DATABASE_URL"] = url
        get_settings.cache_clear()
        command.upgrade(Config("alembic.ini"), "head")
        print(asyncio.run(read_migrated_guards(url)), end="")
    finally:
        asyncio.run(drop_database(url))


if __name__ == "__main__":
    main()
