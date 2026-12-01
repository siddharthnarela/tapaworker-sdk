import pytest

# A placeholder, not a credential. Tests check it never leaks into logs, errors or output.
FAKE_API_KEY = "fd-placeholder-key-for-tests"


@pytest.fixture
def tapaworker_secrets():
    return {"freshdesk_api_key": FAKE_API_KEY}


@pytest.fixture
def tapaworker_config():
    return {"freshdesk_domain": "acme"}
