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


class WriteGuards(unittest.TestCase):
    def run_main(self, argv):
        import contextlib
        import io
        import json

        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = bridge.main(argv)
        return code, json.loads(buf.getvalue())

    def test_every_write_command_needs_confirm(self):
        samples = {
            "files-push": ["--src", "/tmp/a", "--path", "/a"],
            "files-delete": ["--path", "/a"],
            "app-install": ["--src", "/tmp/a.ipa"],
            "app-uninstall": ["--bundle", "com.example.app"],
            "profile-install": ["--src", "/tmp/a.mobileconfig"],
            "profile-remove": ["--identifier", "x"],
            "set-name": ["--name", "x"],
            "power": ["--action", "restart"],
        }
        self.assertEqual(set(samples), set(bridge.WRITE_COMMANDS))
        for command, extra in samples.items():
            code, out = self.run_main([command, *extra])
            self.assertEqual(code, 1, command)
            self.assertEqual(out["error"]["code"], "CONFIRMATION_REQUIRED", command)

    def test_delete_refuses_afc_root(self):
        code, out = self.run_main(["files-delete", "--path", "/", "--confirm"])
        self.assertEqual((code, out["error"]["code"]), (1, "INVALID_ARGUMENT"))

    def test_read_commands_have_no_confirm_flag(self):
        with self.assertRaises(SystemExit):
            bridge.build_parser().parse_args(["files-list", "--confirm"])

    def test_relative_local_path_rejected(self):
        with self.assertRaises(bridge.BridgeError) as ctx:
            bridge._require_absolute("shot.png", "dest")
        self.assertEqual(ctx.exception.code, "INVALID_ARGUMENT")
        self.assertEqual(bridge.classify(ctx.exception).code, "INVALID_ARGUMENT")


if __name__ == "__main__":
    unittest.main()
