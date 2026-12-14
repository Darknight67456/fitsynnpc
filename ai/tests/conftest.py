import pytest


@pytest.fixture(autouse=True)
def no_real_llm_keys(monkeypatch: pytest.MonkeyPatch):
    """The server loads ai/service/.env on import; tests that need a key set a fake one themselves."""
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
