import pytest

FAKE_TOKEN = "github_pat_test_0000000000"


@pytest.fixture
def tapaworker_secrets():
    return {"github_token": FAKE_TOKEN}


@pytest.fixture
def tapaworker_config():
    return {"default_repository": "acme/website"}
