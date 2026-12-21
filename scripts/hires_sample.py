#!/usr/bin/env python3
"""Pick the stratified validation sample of hosted CGM bundles (stdlib only, deterministic).

Input: a catalog json (list of {repo, oid, bytes, sha}) built from the upload manifests.
Rule: bundles at or below the in-memory cap only; the 3 smallest and 3 largest overall are always in;
every suite gets its quota, spread over size quantiles; 488530 is always in."""

import json
import sys

CAP = 512 * 2**20
QUOTA = {
    "TNG50-1": 8,
    "Auriga": 5,
    "FIRE-2": 5,
    "SIMBA": 5,
    "TNG100-1": 3,
    "TNG300-1": 3,
    "Illustris-1": 3,
    "CAMELS": 6,
    "AGORA": 1,
}


def suite(r):
    o, p = r["oid"], r["repo"]
    if p.startswith("tng50"):
        return "TNG50-1"
    if p.startswith("auriga"):
        return "Auriga"
    if p.startswith("fire2"):
        return "FIRE-2"
    if p.startswith("simba"):
        return "SIMBA"
    if p.startswith("tng-ill"):
        return "TNG100-1" if o.startswith("tng100") else "TNG300-1" if o.startswith("tng300") else "Illustris-1"
    if o.startswith("camels"):
        return "CAMELS"
    return "AGORA"


def pick(cat, total=40):
    cat = [dict(r, suite=suite(r)) for r in cat if r["bytes"] <= CAP]
    if not cat:
        return []
    cat.sort(key=lambda r: (r["bytes"], r["oid"]))
    chosen = {r["oid"]: r for r in cat[:3] + cat[-3:]}
    for r in cat:
        if r["oid"] == "488530" or (r["suite"] == "TNG50-1" and r["oid"] == "488530"):
            chosen[r["oid"]] = r
    for s, q in QUOTA.items():
        L = [r for r in cat if r["suite"] == s]
        if not L:
            continue
        have = sum(1 for r in chosen.values() if r["suite"] == s)
        available = sum(1 for r in {x["oid"]: x for x in L}.values() if r["oid"] not in chosen)
        k = min(q - have, available)
        # evenly spaced size quantiles, skipping bundles already chosen
        for j in range(max(k, 0)):
            idx = round((j + 0.5) / k * (len(L) - 1)) if k > 1 else len(L) // 2
            while L[idx]["oid"] in chosen:
                idx = (idx + 1) % len(L)
            chosen[L[idx]["oid"]] = L[idx]
    out = sorted(chosen.values(), key=lambda r: r["bytes"])
    # trim or pad to `total` deterministically (pad with more TNG50, the dominant suite)
    L = [r for r in cat if r["suite"] == "TNG50-1" and r["oid"] not in chosen]
    while len(out) < total and L:
        r = L.pop(len(L) // 2)
        out.append(r)
    return sorted(out, key=lambda r: r["bytes"])[: max(total, len(out))]


if __name__ == "__main__":
    cat = json.load(open(sys.argv[1]))
    s = pick(cat, int(sys.argv[3]) if len(sys.argv) > 3 else 40)
    json.dump(s, open(sys.argv[2], "w"), indent=1)
    from collections import Counter

    if s:
        print(len(s), dict(Counter(r["suite"] for r in s)), "bytes", s[0]["bytes"], "..", s[-1]["bytes"])
    else:
        print(0, {}, "bytes", None)
