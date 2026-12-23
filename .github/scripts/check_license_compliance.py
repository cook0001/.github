#!/usr/bin/env python3
# SPDX-License-Identifier: BSD-3-Clause
# Copyright (c) 2026 Daniel Cook (cook0001). All Rights Reserved.
"""check_license_compliance.py: verify license, CMI NOTICE, trademark, and SPDX invariants.

Modes:
  cpal-dual    CPAL-1.0 + COMMERCIAL-LICENSE.md + NOTICE (17 U.S.C. § 1202) + TRADEMARKS.md
               + DISCLAIMER.md (or docs/DISCLAIMER.md) + CONTRIBUTING.md + per-file CPAL-1.0 headers.
  bsd-3        Pure BSD 3-Clause LICENSE + NOTICE (17 U.S.C. § 1202) + TRADEMARKS.md
               + per-file BSD-3-Clause SPDX headers.
  proprietary  Proprietary LICENSE (Florida law + 17 U.S.C. § 1202) + third-party notices.
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

SOURCE_EXTS = frozenset({
    ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs",
    ".rs", ".swift", ".py", ".sh", ".command",
    ".c", ".cpp", ".cc", ".h", ".hpp", ".m", ".mm",
})

EXCLUDED_DIRS = frozenset({
    ".git", "vendor", "third_party", "node_modules",
    "dist", "build", "target", "extern", "external",
    ".venv", "__pycache__", ".staging", "release",
})

FORBIDDEN_CPAL_OPT_OUT = "Alternatively, the contents of this file may be used under"
EXHIB_B_PHRASE_RE = re.compile(r"Attribution Phrase \(not exceeding 10 words\):\s*(.+)")


def _has_symlink(root: Path, rel_path: str) -> bool:
    cur = root
    for part in Path(rel_path).parts:
        cur = cur / part
        if cur.is_symlink():
            return True
    return False


def _read_regular_utf8(root: Path, rel_path: str) -> tuple[str | None, str | None]:
    if _has_symlink(root, rel_path):
        return None, "must be a regular file with no symlink path components"
    p = root / rel_path
    if not p.is_file():
        return None, "file is missing"
    try:
        if not p.resolve().is_relative_to(root.resolve()):
            return None, "resolved path escapes repository root"
        txt = p.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        return None, f"unreadable UTF-8 file: {exc}"
    if not txt.strip():
        return None, "file is empty"
    return txt, None


def _iter_source_files(root: Path) -> list[str]:
    git_res = subprocess.run(
        ["git", "-C", str(root), "ls-files"],
        capture_output=True,
        text=True,
        check=False,
    )
    if git_res.returncode == 0 and git_res.stdout.strip():
        candidates = git_res.stdout.splitlines()
    else:
        candidates = []
        for dp, dns, fns in os.walk(root):
            dns[:] = sorted(d for d in dns if d not in EXCLUDED_DIRS)
            cur = Path(dp)
            for fn in sorted(fns):
                candidates.append((cur / fn).relative_to(root).as_posix())

    out: list[str] = []
    for rel in sorted(candidates):
        posix = rel.replace("\\", "/")
        parts = Path(posix).parts
        if any(seg in EXCLUDED_DIRS for seg in parts):
            continue
        if posix.startswith(".github/scripts/"):
            continue
        if posix.endswith(".min.js") or posix.endswith(".d.ts"):
            continue
        if Path(posix).suffix.lower() in SOURCE_EXTS and (root / posix).is_file():
            out.append(posix)
    return out


def check_repo(root: Path, mode: str) -> list[dict[str, str]]:
    problems: list[dict[str, str]] = []

    def require_file(rel: str, markers: tuple[str, ...], forbidden: tuple[str, ...] = ()) -> str | None:
        txt, err = _read_regular_utf8(root, rel)
        if err is not None:
            problems.append({"rule": "file-missing", "path": rel, "message": err})
            return None
        assert txt is not None
        missing = [m for m in markers if m not in txt]
        if missing:
            problems.append({
                "rule": "notice-weakened",
                "path": rel,
                "message": "missing required marker(s): " + ", ".join(missing),
            })
        for bad in forbidden:
            if bad in txt:
                problems.append({
                    "rule": "forbidden-clause",
                    "path": rel,
                    "message": f"contains forbidden text: {bad}",
                })
        return txt

    if mode == "cpal-dual":
        lic = require_file(
            "LICENSE",
            (
                "Common Public Attribution License Version 1.0 (CPAL)",
                "EXHIBIT A.",
                "EXHIBIT B.",
                "https://opensource.org/license/CPAL-1.0",
                "Daniel Cook (cook0001)",
                "Display of Attribution Information is required in Larger Works",
            ),
            forbidden=(FORBIDDEN_CPAL_OPT_OUT,),
        )
        if lic is not None:
            m = EXHIB_B_PHRASE_RE.search(lic)
            if not m or not (1 <= len(m.group(1).strip().split()) <= 10):
                problems.append({
                    "rule": "exhibit-b-phrase",
                    "path": "LICENSE",
                    "message": "Exhibit B Attribution Phrase must be 1 to 10 words",
                })
        require_file("COMMERCIAL-LICENSE.md", ("patchcraft.dev/licensing/", "support@patchcraft.dev", "CPAL-1.0"))
        require_file("NOTICE", ("17 U.S.C. § 1202", "TRADEMARKS.md", "COMMERCIAL-LICENSE.md"))
        require_file("TRADEMARKS.md", ("PatchCraft", "LICENSE"))
        require_file("CONTRIBUTING.md", ("Developer Certificate of Origin", "CPAL-1.0"))

        if not (root / "DISCLAIMER.md").is_file() and not (root / "docs/DISCLAIMER.md").is_file():
            problems.append({
                "rule": "file-missing",
                "path": "DISCLAIMER.md",
                "message": "DISCLAIMER.md (or docs/DISCLAIMER.md) is missing",
            })

        for rel in _iter_source_files(root):
            txt, err = _read_regular_utf8(root, rel)
            if err is not None or txt is None:
                continue
            head = "\n".join(txt.splitlines()[:30])
            if FORBIDDEN_CPAL_OPT_OUT in head:
                problems.append({
                    "rule": "forbidden-clause",
                    "path": rel,
                    "message": "source file must not contain Exhibit A alternative-license opt-out",
                })
            if "SPDX-License-Identifier: CPAL-1.0" not in head or "Daniel Cook (cook0001)" not in head:
                problems.append({
                    "rule": "spdx-header-missing",
                    "path": rel,
                    "message": "source file must carry SPDX-License-Identifier: CPAL-1.0 and copyright header",
                })

    elif mode == "bsd-3":
        require_file(
            "LICENSE",
            (
                "BSD 3-Clause License",
                "Redistribution and use in source and binary forms",
                "THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS",
            ),
            forbidden=("Third-party notices", "Third-Party Notices"),
        )
        require_file("NOTICE", ("17 U.S.C. § 1202", "TRADEMARKS.md"))
        require_file("TRADEMARKS.md", ("PatchCraft", "BSD 3-Clause"))

        for rel in _iter_source_files(root):
            txt, err = _read_regular_utf8(root, rel)
            if err is not None or txt is None:
                continue
            head = "\n".join(txt.splitlines()[:20])
            if "SPDX-License-Identifier: BSD-3-Clause" not in head:
                problems.append({
                    "rule": "spdx-header-missing",
                    "path": rel,
                    "message": "source file must carry SPDX-License-Identifier: BSD-3-Clause header",
                })

    elif mode == "proprietary":
        require_file(
            "LICENSE",
            ("17 U.S.C. § 1202", "State of Florida", "Daniel Cook"),
        )
        if not (root / "THIRD-PARTY-NOTICES.txt").is_file() and not (root / "THIRD_PARTY_LICENSES.txt").is_file():
            problems.append({
                "rule": "file-missing",
                "path": "THIRD-PARTY-NOTICES.txt",
                "message": "THIRD-PARTY-NOTICES.txt (or THIRD_PARTY_LICENSES.txt) is missing",
            })

    else:
        raise ValueError(f"Unsupported mode: {mode}")

    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True, help="Repository root to inspect")
    parser.add_argument(
        "--mode",
        choices=("cpal-dual", "bsd-3", "proprietary"),
        default="cpal-dual",
        help="Compliance profile to enforce",
    )
    args = parser.parse_args()
    root = args.root.resolve()
    if not root.is_dir():
        print(f"::error::{root} is not a directory", file=sys.stderr)
        return 2

    problems = check_repo(root, args.mode)
    if problems:
        for prob in problems:
            print(f"PROBLEM [{prob['rule']}] {prob['path']}: {prob['message']}")
        return 1

    print(f"OK - license compliance ({args.mode}) checks passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
