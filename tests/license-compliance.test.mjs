// SPDX-License-Identifier: BSD-3-Clause
// Copyright (c) 2026 Daniel Cook (cook0001). All Rights Reserved.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SCRIPT = path.join(ROOT, ".github/scripts/check_license_compliance.py");
const WF = path.join(ROOT, ".github/workflows/license-compliance.yml");

function runChecker(dir, mode) {
  return spawnSync("python3", ["-I", SCRIPT, "--root", dir, "--mode", mode], {
    encoding: "utf8",
  });
}

test("check_license_compliance passes valid cpal-dual tree and catches stripped SPDX header", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pc-lic-cpal-"));
  try {
    fs.writeFileSync(
      path.join(tmp, "LICENSE"),
      [
        "Common Public Attribution License Version 1.0 (CPAL)",
        "EXHIBIT A. https://opensource.org/license/CPAL-1.0 Daniel Cook (cook0001)",
        "EXHIBIT B.",
        "Attribution Phrase (not exceeding 10 words): Powered by DemoApp (PatchCraft)",
        "Display of Attribution Information is required in Larger Works",
      ].join("\n"),
    );
    fs.writeFileSync(path.join(tmp, "COMMERCIAL-LICENSE.md"), "CPAL-1.0 patchcraft.dev/licensing/ support@patchcraft.dev\n");
    fs.writeFileSync(path.join(tmp, "NOTICE"), "17 U.S.C. § 1202 TRADEMARKS.md COMMERCIAL-LICENSE.md\n");
    fs.writeFileSync(path.join(tmp, "TRADEMARKS.md"), "PatchCraft LICENSE\n");
    fs.writeFileSync(path.join(tmp, "CONTRIBUTING.md"), "Developer Certificate of Origin CPAL-1.0\n");
    fs.writeFileSync(path.join(tmp, "DISCLAIMER.md"), "Safety notice\n");
    fs.mkdirSync(path.join(tmp, "src"));
    fs.writeFileSync(
      path.join(tmp, "src/index.ts"),
      "// SPDX-License-Identifier: CPAL-1.0\n// Copyright (c) 2026 Daniel Cook (cook0001).\nexport const x = 1;\n",
    );

    const ok = runChecker(tmp, "cpal-dual");
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);

    // Strip SPDX header -> must fail
    fs.writeFileSync(path.join(tmp, "src/index.ts"), "export const x = 1;\n");
    const bad = runChecker(tmp, "cpal-dual");
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /spdx-header-missing/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("check_license_compliance enforces bsd-3 and proprietary profiles", () => {
  const tmpBsd = fs.mkdtempSync(path.join(os.tmpdir(), "pc-lic-bsd-"));
  const tmpProp = fs.mkdtempSync(path.join(os.tmpdir(), "pc-lic-prop-"));
  try {
    fs.writeFileSync(
      path.join(tmpBsd, "LICENSE"),
      "BSD 3-Clause License\nRedistribution and use in source and binary forms\nTHIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS\n",
    );
    fs.writeFileSync(path.join(tmpBsd, "NOTICE"), "17 U.S.C. § 1202 TRADEMARKS.md\n");
    fs.writeFileSync(path.join(tmpBsd, "TRADEMARKS.md"), "PatchCraft BSD 3-Clause\n");
    fs.writeFileSync(path.join(tmpBsd, "main.py"), "# SPDX-License-Identifier: BSD-3-Clause\nprint(1)\n");
    assert.equal(runChecker(tmpBsd, "bsd-3").status, 0);

    fs.writeFileSync(path.join(tmpProp, "LICENSE"), "Daniel Cook State of Florida 17 U.S.C. § 1202\n");
    fs.writeFileSync(path.join(tmpProp, "THIRD-PARTY-NOTICES.txt"), "MIT\n");
    assert.equal(runChecker(tmpProp, "proprietary").status, 0);
  } finally {
    fs.rmSync(tmpBsd, { recursive: true, force: true });
    fs.rmSync(tmpProp, { recursive: true, force: true });
  }
});

test("reusable license-compliance workflow stays pinned and passes security invariants", () => {
  const yaml = fs.readFileSync(WF, "utf8");
  assert.match(yaml, /workflow_call:/);
  assert.match(yaml, /permissions:\s*\{\}/);
  assert.match(yaml, /actions\/checkout@[0-9a-f]{40}/);
  assert.match(yaml, /COMPLIANCE_MODE:\s*\$\{\{\s*inputs\.mode\s*\}\}/);
});
