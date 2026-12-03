"""Exercise the application against the public Project 3-0 source."""

import asyncio
import os
import tempfile
from pathlib import Path

from httpx import ASGITransport, AsyncClient

from backend.main import create_app
from database.store import Store


async def smoke():
    with tempfile.TemporaryDirectory() as temp:
        store = Store(os.getenv("DA3_SMOKE_DATABASE_URL"), Path(temp) / "smoke.sqlite3")
        app = create_app(store=store)
        async with app.router.lifespan_context(app):
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test.local") as client:
                async with asyncio.timeout(85):
                    while True:
                        response = await client.get("/api/v1/dashboard")
                        response.raise_for_status()
                        snapshot = response.json()
                        status = snapshot["status"]
                        if not status["model_loaded"]:
                            raise RuntimeError("Train the final model before running the smoke test")
                        if status["consumer_connected"] and len(snapshot["forecasts"]) == 12:
                            break
                        await asyncio.sleep(1)
                    assert len(snapshot["observations"]) == 12
                    while True:
                        later = (await client.get("/health")).json()
                        if later["last_sequence"] > status["last_sequence"]:
                            break
                        await asyncio.sleep(1)
                    history = (await client.get("/api/v1/history/Dongsi")).json()["rows"]
                    matched = [row for row in history if row["absolute_error"] is not None]
                    assert matched, "Expected stored predictions to match target-hour observations"
                    assert (await client.get("/")).status_code == 200
                    assert (await client.get("/static/vendor/chart.umd.min.js")).status_code == 200
                    print(f"{len(snapshot['observations'])} observations, {len(snapshot['forecasts'])} forecasts")
                    print(f"WebSocket sequence {status['last_sequence']} -> {later['last_sequence']}")
                    print(f"Dongsi: {len(matched)} matched forecasts. Latest: {matched[-1]}")


if __name__ == "__main__":
    asyncio.run(smoke())
