import asyncio
import os
from contextlib import asynccontextmanager
from pathlib import Path

from dotenv import load_dotenv
from psycopg import InterfaceError, OperationalError
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from backend.activity import mirror_activity, router as activity_router
from backend.account_workspace import ACCOUNT_PAGES, router as workspace_router
from backend.auth import Identity, router as auth_router
from backend.consumer import Consumer
from backend.research import Research, router as research_router
from backend.service import ForecastService
from database.store import Store

ROOT = Path(__file__).resolve().parents[1]
FRONTEND = ROOT / "frontend"
SOURCE = "beijing-observation-simulator.onrender.com"
load_dotenv(ROOT / ".env")


def create_app(store=None, service=None, consume=True, identity=None):
    @asynccontextmanager
    async def lifespan(app):
        artifacts = Path(os.getenv("ARTIFACTS_DIR", str(ROOT / "artifacts")))
        app.state.store = store if store is not None else Store(
            os.getenv("DATABASE_URL"), os.getenv("SQLITE_PATH", str(ROOT / "observations.sqlite3")),
        )
        app.state.service = service if service is not None else ForecastService(
            artifacts,
            os.getenv("MODEL_NAME"),
        )
        app.state.research = Research(artifacts)
        await asyncio.to_thread(app.state.store.initialize)
        app.state.auth = identity or Identity.from_env(app.state.store, FRONTEND)
        app.state.consumer = Consumer(
            app.state.store, app.state.service,
            os.getenv("OBSERVATION_HTTP_URL", f"https://{SOURCE}").rstrip("/"),
            os.getenv("OBSERVATION_WS_URL", f"wss://{SOURCE}").rstrip("/"),
        )
        tasks = [asyncio.create_task(app.state.consumer.run())] if consume else []
        if consume and app.state.auth.enabled and len(app.state.auth.secret) >= 32:
            tasks.append(asyncio.create_task(mirror_activity(app.state.auth)))
        try:
            yield
        finally:
            for task in tasks:
                task.cancel()
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)

    app = FastAPI(title="Beijing Air Quality Forecast", version="1.0.0", lifespan=lifespan)
    app.mount("/static", StaticFiles(directory=FRONTEND / "assets"), name="static")
    app.include_router(auth_router)
    app.include_router(workspace_router)
    app.include_router(activity_router)
    app.include_router(research_router, prefix="/api/v1/research")
    app.include_router(research_router, prefix="/guest/data/research", include_in_schema=False)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, error: RequestValidationError):
        if request.url.path.startswith("/auth/"):
            return JSONResponse({"detail": "Thông tin đăng nhập không hợp lệ."}, status_code=422,
                                headers={"Cache-Control": "no-store"})
        return await request_validation_exception_handler(request, error)

    @app.middleware("http")
    async def protect_dashboard(request, call_next):
        auth = request.app.state.auth
        dashboard_page = request.url.path in {"/dashboard", "/nghien-cuu"}
        is_page = (
            dashboard_page or request.url.path in ACCOUNT_PAGES
            or request.url.path in {"/docs", "/redoc", "/openapi.json", "/docs/oauth2-redirect"}
        )
        protected = is_page or request.url.path.startswith("/api/")
        if auth.enabled and protected:
            if dashboard_page:
                fetch_site = request.headers.get("sec-fetch-site")
                internal = fetch_site == "same-origin" if fetch_site else (
                    request.headers.get("referer", "").startswith(auth.origin + "/")
                )
                if not internal and os.getenv("DA3_KEEP_LOCAL_SESSION", "") != "true":
                    return await run_in_threadpool(auth.login_page, request)
            request.state.da3_user = await run_in_threadpool(auth.user, request)
            if not request.state.da3_user:
                if is_page:
                    return auth.page("login.html")
                return JSONResponse({"detail": "Vui lòng đăng nhập qua Identity Center."}, status_code=401,
                                    headers={"Cache-Control": "no-store"})
            response = await call_next(request)
            response.headers["Cache-Control"] = "no-store"
            if dashboard_page:
                response.headers["Referrer-Policy"] = "same-origin"
            return response
        return await call_next(request)

    @app.middleware("http")
    async def handle_database_outage(request, call_next):
        try:
            return await call_next(request)
        except (OperationalError, InterfaceError):
            headers = {"Cache-Control": "no-store", "Retry-After": "5"}
            path = request.url.path
            if request.method in {"GET", "HEAD"} and not (path.startswith("/api/") or path in {"/health", "/auth/me"}):
                return FileResponse(FRONTEND / "database-unavailable.html", status_code=503, headers=headers)
            return JSONResponse(
                {"detail": "Cơ sở dữ liệu dự báo tạm thời không khả dụng. Vui lòng thử lại."},
                status_code=503, headers=headers,
            )

    def latest(state):
        session = state.consumer.session
        return state.store.latest_event(session) if session else None

    def status(state, event, forecasts):
        return {
            "consumer_state": state.consumer.state,
            "consumer_connected": state.consumer.state == "live",
            "model_loaded": state.service.model is not None,
            "source_session_id": state.consumer.session,
            "last_sequence": event["sequence"] if event else None,
            "source_datetime": event["source_time"] if event else None,
            "buffer_ready_stations": len(forecasts),
            "latest_forecast_at": forecasts[0]["origin_time"] if forecasts else None,
        }

    def current(state):
        event = latest(state)
        forecasts = (
            state.store.forecasts(event["session_id"], event["sequence"], state.service.version)
            if event else []
        )
        return event, forecasts

    @app.get("/", include_in_schema=False)
    def entry(request: Request):
        auth = request.app.state.auth
        if auth.enabled:
            if os.getenv("DA3_KEEP_LOCAL_SESSION", "") == "true" and auth.user(request):
                return RedirectResponse("/dashboard", status_code=303)
            return auth.login_page(request)
        return dashboard(request)

    @app.get("/dashboard", include_in_schema=False)
    def dashboard(request: Request):
        return request.app.state.auth.workspace_page(request, "index.html")

    @app.get("/nghien-cuu", include_in_schema=False)
    def research_page(request: Request):
        return request.app.state.auth.workspace_page(request, "research.html")

    @app.get("/health")
    @app.get("/api/v1/status")
    def health(request: Request):
        state = request.app.state
        event, forecasts = current(state)
        return status(state, event, forecasts)

    @app.get("/guest/data/model", include_in_schema=False)
    @app.get("/api/v1/model")
    def model(request: Request):
        metadata = request.app.state.service.metadata
        return {key: value for key, value in metadata.items() if key != "cleaning"}

    @app.get("/api/v1/observations/latest")
    def observations(request: Request):
        state = request.app.state
        event = latest(state)
        rows = state.store.observations(event["session_id"], event["sequence"]) if event else []
        return {"count": len(rows), "observations": rows}

    @app.get("/api/v1/forecasts/latest")
    def forecasts_latest(request: Request):
        _, forecasts = current(request.app.state)
        return {"count": len(forecasts), "forecasts": forecasts}

    @app.get("/api/v1/forecasts/{station}")
    def forecast_station(station: str, request: Request):
        _, forecasts = current(request.app.state)
        for row in forecasts:
            if row["station"].casefold() == station.casefold():
                return row
        raise HTTPException(404, "No current forecast for this station")

    @app.get("/guest/history/{station}", include_in_schema=False)
    @app.get("/api/v1/history/{station}")
    def history(station: str, request: Request, limit: int = Query(48, ge=1, le=168)):
        state = request.app.state
        event = latest(state)
        rows = state.store.history(
            event["session_id"], event["cycle"], station, state.service.version, limit,
        ) if event else []
        for row in rows:
            actual = row["actual_for_forecast"]
            row["absolute_error"] = abs(actual - row["predicted"]) if actual is not None else None
        return {"station": station, "rows": rows}

    @app.get("/guest", include_in_schema=False)
    def guest_page():
        return FileResponse(FRONTEND / "index.html")

    @app.get("/guest/page/{page}", include_in_schema=False)
    def guest_workspace(page: str):
        if page not in {"research", "profile", "author", "admin"}:
            raise HTTPException(404)
        return FileResponse(FRONTEND / (page + ".html"))

    @app.get("/guest/snapshot", include_in_schema=False)
    def guest_snapshot(request: Request):
        return {"observations": snapshot(request)["observations"]}

    @app.get("/guest/dashboard", include_in_schema=False)
    @app.get("/api/v1/dashboard")
    def snapshot(request: Request):
        state = request.app.state
        event, forecasts = current(state)
        observations = state.store.observations(event["session_id"], event["sequence"]) if event else []
        return {"status": status(state, event, forecasts), "forecasts": forecasts, "observations": observations}

    return app


app = create_app()
