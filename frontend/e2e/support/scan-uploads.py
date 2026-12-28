"""Run the worker's virus check once on the isolated E2E stack, which has no worker."""

import asyncio
import runpy
import sys
from pathlib import Path

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))


async def main() -> None:
    from app.core.config import get_settings
    from app.jobs.file_scanning import scan_pending_files

    guard = runpy.run_path(str(Path(__file__).with_name("prepare-account-setup-application.py")))
    settings = guard["validate_isolated_e2e_settings"](get_settings())
    assert settings.database_url is not None
    engine = create_async_engine(settings.database_url)
    try:
        sessionmaker = async_sessionmaker(engine, expire_on_commit=False)
        counts = await scan_pending_files({"settings": settings, "sessionmaker": sessionmaker})
    finally:
        await engine.dispose()
    if not counts["clean"]:
        raise RuntimeError(f"No upload passed the virus check: {counts}")


if __name__ == "__main__":
    asyncio.run(main())
