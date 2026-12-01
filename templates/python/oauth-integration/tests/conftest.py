import pytest

FAKE_ACCESS_TOKEN = "ya29.test-access-token"


@pytest.fixture
def tapaworker_secrets():
    # Injected by the platform after the OAuth flow; tests use a fake one.
    return {"oauth_access_token": FAKE_ACCESS_TOKEN}
