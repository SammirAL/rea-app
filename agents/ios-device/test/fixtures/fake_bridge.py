"""Stand-in for rea_ios_bridge.py used by bridge.test.ts."""
import json
import sys
import time

mode = sys.argv[1]
if mode == "ok":
    print(json.dumps({"ok": True, "data": {"args": sys.argv[2:], "name": "iPhone de test é"}}))
elif mode == "fail":
    print(json.dumps({"ok": False, "error": {"code": "NOT_PAIRED", "message": "NotPairedError"}}))
    sys.exit(1)
elif mode == "weird-code":
    print(json.dumps({"ok": False, "error": {"code": "SOMETHING_NEW", "message": "x"}}))
elif mode == "garbage":
    print("Traceback: not json")
elif mode == "silent":
    sys.stderr.write("boom on stderr")
elif mode == "sleep":
    time.sleep(10)
