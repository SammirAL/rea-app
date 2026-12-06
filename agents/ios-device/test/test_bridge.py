import datetime
import sys
import unittest
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "bridge"))

import rea_ios_bridge as bridge  # noqa: E402


class ToJsonable(unittest.TestCase):
    def test_plist_values(self):
        value = {
            "b": b"\x00\x01",
            "d": datetime.datetime(2026, 12, 6, 1, 0, 0),
            "u": uuid.UUID(int=1),
            "n": [1, 2.5, True, None],
        }
        self.assertEqual(
            bridge.to_jsonable(value),
            {
                "b": {"$bytes_base64": "AAE="},
                "d": "2026-12-06T01:00:00",
                "u": "00000000-0000-0000-0000-000000000001",
                "n": [1, 2.5, True, None],
            },
        )


class Classify(unittest.TestCase):
    def test_known_and_unknown(self):
        NotPairedError = type("NotPairedError", (Exception,), {})
        self.assertEqual(bridge.classify(NotPairedError()).code, "NOT_PAIRED")
        self.assertEqual(bridge.classify(ValueError("x")).code, "DEVICE_ERROR")
        self.assertEqual(bridge.classify(ModuleNotFoundError("pymobiledevice3")).code, "ENGINE_MISSING")


class Parser(unittest.TestCase):
    def test_apps_defaults(self):
        args = bridge.build_parser().parse_args(["apps"])
        self.assertEqual((args.type, args.sizes, args.udid), ("User", False, None))

    def test_pick(self):
        self.assertEqual(bridge.pick({"DeviceName": "x", "Other": 1}, bridge.INFO_FIELDS), {"DeviceName": "x"})


if __name__ == "__main__":
    unittest.main()
