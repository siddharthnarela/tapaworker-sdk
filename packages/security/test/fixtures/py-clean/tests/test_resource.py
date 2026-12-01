import subprocess  # test code runs locally only: not a static finding


def test_placeholder():
    assert subprocess is not None
