"""Copy the canonical spec files into the Python packages (they ship inside the wheels), and the repository LICENSE
into each Python package (hatchling only packs files inside the package directory; PyPI distributions must carry it).

Run from anywhere: python packages/python-sdk/scripts/sync_spec.py [--check]
--check exits 1 when a packaged copy differs from spec/ (used by tests and CI).
"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
SPEC = REPO / "spec"
SDK_SPEC = REPO / "packages/python-sdk/src/tapaworker/_spec"
TESTING_FIXTURES = REPO / "packages/python-testing/src/tapaworker_testing/_conformance"

SPEC_FILES = [
    "VERSION",
    "manifest.schema.json",
    "permissions.yaml",
    "error-codes.yaml",
    "invoke-request.schema.json",
    "invoke-response.schema.json",
    "describe.schema.json",
    "platform-gateway.schema.json",
]


def pairs() -> list[tuple[Path, Path]]:
    out = [(SPEC / name, SDK_SPEC / name) for name in SPEC_FILES]
    for src in sorted((SPEC / "conformance/invoke/generic").glob("*.json")):
        out.append((src, TESTING_FIXTURES / "generic" / src.name))
    for src in sorted((SPEC / "conformance/platform").glob("*.json")):
        out.append((src, TESTING_FIXTURES / "platform" / src.name))
    out.append((SPEC / "conformance/workflow/templates.json", TESTING_FIXTURES / "workflow" / "templates.json"))
    for pkg in ("python-sdk", "python-testing"):
        out.append((REPO / "LICENSE", REPO / "packages" / pkg / "LICENSE"))
    return out


def main() -> int:
    check = "--check" in sys.argv
    stale = []
    for src, dst in pairs():
        if not dst.exists() or dst.read_bytes() != src.read_bytes():
            stale.append(dst)
            if not check:
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(src, dst)
    if check and stale:
        print("out of sync with spec/:", *[str(p.relative_to(REPO)) for p in stale], sep="\n  ")
        return 1
    print("in sync" if check else f"synced {len(pairs())} files ({len(stale)} changed)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
