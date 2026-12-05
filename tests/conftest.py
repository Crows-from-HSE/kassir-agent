from __future__ import annotations

from dataclasses import dataclass

import httpx
import pytest
from fastapi.testclient import TestClient

from kassir_agent.api.app import build_concierge, create_app
from kassir_agent.payments.gateway import FakeGateway
from kassir_agent.service import Concierge
from kassir_agent.settings import Settings
from kassir_agent.store import Store
from tests.fakes import ROOT, FakeCatalog, OpenApi, ScriptedLLM


@dataclass
class Env:
    client: TestClient
    concierge: Concierge
    catalog: FakeCatalog
    llm: ScriptedLLM
    gateway: FakeGateway
    api: OpenApi

    def guest(self) -> dict:
        body = self.api.check(self.client.post("/api/v1/auth/guest"), "POST", "/auth/guest")
        self.client.headers["Authorization"] = f"Bearer {body['access_token']}"
        return body

    def call(self, method: str, path: str, template: str | None = None, **kwargs):
        response = self.client.request(method, "/api/v1" + path, **kwargs)
        return response, self.api.check(response, method, template or path)


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(scope="session")
def api() -> OpenApi:
    return OpenApi()


@pytest.fixture
def env(api: OpenApi):
    settings = Settings(
        _env_file=None,
        payments_backend="fake",
        database_path=":memory:",
        merchants_dir=ROOT / "merchants",
        catalog_base_url="http://catalog.test/catalog/v1",
        catalog_service_token="test-token",
        public_base_url="http://testserver",
        secrets_env_file=None,
    )
    catalog = FakeCatalog()
    llm = ScriptedLLM()
    gateway = FakeGateway("http://testserver")
    concierge = build_concierge(
        settings,
        llm=llm,
        gateway=gateway,
        store=Store(":memory:"),
        catalog_http=httpx.AsyncClient(transport=httpx.MockTransport(catalog.handler)),
    )
    app = create_app(settings, concierge=concierge, watch_payments=False)
    with TestClient(app) as client:
        yield Env(client, concierge, catalog, llm, gateway, api)
