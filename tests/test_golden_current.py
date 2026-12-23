import importlib.util, json, unittest
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("generate_golden", ROOT / "tests/golden/generate_golden.py")
gen = importlib.util.module_from_spec(spec); spec.loader.exec_module(gen)

class TestGoldenCurrent(unittest.TestCase):
    def test_golden_file_matches_reference_engine(self):
        stored = json.loads((ROOT / "tests/golden/golden.json").read_text())
        fresh = json.loads(json.dumps(gen.build(), sort_keys=True))
        self.assertEqual(stored, fresh, "golden.json is stale: run python3 tests/golden/generate_golden.py")
