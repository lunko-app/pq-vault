#!/usr/bin/env python3
"""Check the signer CLI (signer/mldsa44) against NIST ACVP vectors for ML-DSA-44 (FIPS 204).

keyGen: every ML-DSA-44 case, key pair from the 32-byte seed, public and secret key compared
        (the CLI compares and prints only match/mismatch; no key is printed).
sigVer: every ML-DSA-44 case of the external, pure interface (the one Vector verifies),
        with and without context; the CLI must accept exactly the cases ACVP marks as passed.

Usage: run-cli-kat.py <mldsa44 binary> <ACVP files dir>  (the files mldsa-native's own ACVP run fetched)
"""
import json
import subprocess
import sys
from pathlib import Path

binary, files = sys.argv[1], Path(sys.argv[2])


def load(name):
    prompt = json.loads((files / name / "prompt.json").read_text())
    expected = json.loads((files / name / "expectedResults.json").read_text())
    results = {(g["tgId"], t["tcId"]): t for g in expected["testGroups"] for t in g["tests"]}
    return prompt, results


failures = 0

prompt, results = load("ML-DSA-keyGen-FIPS204")
n = ok = 0
for group in prompt["testGroups"]:
    if group["parameterSet"] != "ML-DSA-44":
        continue
    for test in group["tests"]:
        want = results[(group["tgId"], test["tcId"])]
        out = subprocess.run([binary, "kat-keygen", test["seed"], want["pk"], want["sk"]], capture_output=True, text=True)
        n += 1
        ok += out.stdout.strip() == "match"
print(f"keyGen  ML-DSA-44 (seed -> pk, sk): {ok}/{n} match  [ACVP vsId {prompt['vsId']}, {prompt['revision']}]")
failures += n - ok

prompt, results = load("ML-DSA-sigVer-FIPS204")
lines, expect = [], []
for group in prompt["testGroups"]:
    if group["parameterSet"] != "ML-DSA-44" or group.get("signatureInterface") != "external" or group.get("preHash") != "pure":
        continue
    for test in group["tests"]:
        lines.append(f"{test['pk']} {test['message']} {test['signature']} {test.get('context', '')}".rstrip())
        expect.append(results[(group["tgId"], test["tcId"])]["testPassed"])
out = subprocess.run([binary, "verify"], input="\n".join(lines) + "\n", capture_output=True, text=True).stdout.split()
got = [x == "1" for x in out]
agree = sum(g == e for g, e in zip(got, expect)) if len(got) == len(expect) else 0
print(
    f"sigVer  ML-DSA-44 external/pure: {agree}/{len(expect)} agree with ACVP "
    f"({sum(expect)} valid accepted, {len(expect) - sum(expect)} invalid rejected)  [ACVP vsId {prompt['vsId']}]"
)
failures += len(expect) - agree

print("RESULT:", "PASS" if failures == 0 else f"FAIL ({failures})")
sys.exit(1 if failures else 0)
