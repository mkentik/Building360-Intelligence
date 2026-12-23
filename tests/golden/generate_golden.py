"""Generates tests/golden/golden.json from reference/engine.py (the executable spec).
The TypeScript domain package must reproduce every value here exactly.
Run from the repository root:  python3 tests/golden/generate_golden.py
"""
import json, random, sys
from datetime import date
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from reference.engine import allocate, manager_fee, payment_allocate, Charge, funding_schedule, next_candidate  # noqa: E402

def build():
    rng = random.Random(20261220)
    out = {"allocate": [], "managerFee": [], "payment": [], "funding": [], "nextCandidate": []}
    for _ in range(300):
        n = rng.randint(1, 12)
        w = {f"K{i:02d}": rng.choice([0, 0, 1, 2, 3, 7, 50, 300, 1000, rng.randint(1, 10**6)]) for i in range(n)}
        if sum(w.values()) == 0:
            w["K00"] = 1
        a = rng.choice([0, 1, 2, 7, 100, 6000, 12345, rng.randint(0, 10**9)])
        order = sorted(w)
        rng.shuffle(order)
        out["allocate"].append({"amount": a, "weights": w, "tieOrder": order, "expected": allocate(a, w, tie_order=order)})
        out["allocate"].append({"amount": a, "weights": w, "tieOrder": None, "expected": allocate(a, w)})
    units = [f"U{i}" for i in range(1, 9)]
    for amount in (1, 7, 6000, 6001, 12345):
        for excl in ([], ["U1"], ["U3"], ["U1", "U2"]):
            for off in (0, 1, 5):
                out["managerFee"].append({"amount": amount, "units": units, "excluded": excl, "offset": off,
                                          "expected": manager_fee(amount, units, excl, rotation_offset=off)})
    ch = [("oct", date(2026, 10, 1), 8500), ("nov", date(2026, 11, 1), 9500), ("dec", date(2026, 12, 1), 12000), ("extra", date(2026, 12, 2), 8000)]
    for pay in (0, 1, 8500, 10000, 38000, 40000):
        for explicit in (None, ["extra"], ["dec", "oct"]):
            charges = [Charge(i, d, r) for i, d, r in ch]
            a, c = payment_allocate(pay, charges, explicit)
            out["payment"].append({"payment": pay, "explicit": explicit,
                                   "charges": [{"id": i, "due": d.isoformat(), "remaining": r} for i, d, r in ch],
                                   "applied": a, "unapplied": c})
    for goal, saved, months in ((1650000, 300000, 24), (100, 0, 3), (100, 110, 3), (1350001, 0, 24), (1, 0, 8), (999, 1, 7)):
        out["funding"].append({"goal": goal, "saved": saved, "months": months, "expected": funding_schedule(goal, saved, months)})
    for cur, skips in (("U1", ["U2"]), ("U8", []), ("U1", units[1:]), ("U1", [])):
        out["nextCandidate"].append({"sequence": units, "current": cur, "skips": skips, "expected": next_candidate(units, cur, skips)})
    return out

if __name__ == "__main__":
    (ROOT / "tests/golden/golden.json").write_text(json.dumps(build(), indent=1, sort_keys=True) + "\n")
    print("wrote tests/golden/golden.json")
