"""Read-only iOS device bridge for the rea-ios-device MCP server.

Each invocation runs one command and prints exactly one JSON document on
stdout: {"ok": true, "data": ...} or {"ok": false, "error": {...}}.
It talks to devices through usbmuxd (Apple Mobile Device Service on
Windows, usbmuxd on Linux/macOS) using pymobiledevice3. No command here
writes to the device.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import datetime as _dt
import json
import sys
import uuid
from dataclasses import asdict, is_dataclass
from enum import Enum
from typing import Any

APP_FIELDS = (
    "CFBundleIdentifier",
    "CFBundleDisplayName",
    "CFBundleName",
    "CFBundleShortVersionString",
    "CFBundleVersion",
    "ApplicationType",
    "SignerIdentity",
    "MinimumOSVersion",
)

INFO_FIELDS = (
    "DeviceName",
    "ProductType",
    "HardwareModel",
    "ModelNumber",
    "RegionInfo",
    "ProductVersion",
    "BuildVersion",
    "SerialNumber",
    "UniqueDeviceID",
    "UniqueChipID",
    "CPUArchitecture",
    "DeviceClass",
    "DeviceColor",
    "EnclosureColor",
    "ActivationState",
    "PasswordProtected",
    "TimeZone",
    "WiFiAddress",
    "BluetoothAddress",
    "InternationalMobileEquipmentIdentity",
    "InternationalMobileEquipmentIdentity2",
    "BasebandVersion",
    "FirmwareVersion",
    "TrustedHostAttached",
)


class BridgeError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def to_jsonable(value: Any) -> Any:
    """Convert plist/pymobiledevice3 values into JSON-safe values."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, dict):
        return {str(k): to_jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [to_jsonable(v) for v in value]
    if isinstance(value, (bytes, bytearray)):
        return {"$bytes_base64": base64.b64encode(bytes(value)).decode("ascii")}
    if isinstance(value, (_dt.datetime, _dt.date)):
        return value.isoformat()
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, Enum):
        return to_jsonable(value.value)
    if is_dataclass(value) and not isinstance(value, type):
        return to_jsonable(asdict(value))
    return str(value)


def pick(source: dict[str, Any], fields: tuple[str, ...]) -> dict[str, Any]:
    return {k: source[k] for k in fields if k in source}


async def _lockdown(udid: str | None):
    from pymobiledevice3.lockdown import create_using_usbmux

    # autopair=False: never trigger a pairing prompt implicitly.
    return await create_using_usbmux(serial=udid, autopair=False)


async def cmd_list(_: argparse.Namespace) -> Any:
    from pymobiledevice3.usbmux import list_devices

    devices = await list_devices()
    return [{"udid": d.serial, "connection": d.connection_type} for d in devices]


async def cmd_info(args: argparse.Namespace) -> Any:
    lockdown = await _lockdown(args.udid)
    try:
        values = lockdown.all_values
        return values if args.full else pick(values, INFO_FIELDS)
    finally:
        await lockdown.close()


async def cmd_battery(args: argparse.Namespace) -> Any:
    from pymobiledevice3.services.diagnostics import DiagnosticsService

    lockdown = await _lockdown(args.udid)
    try:
        service = DiagnosticsService(lockdown=lockdown)
        try:
            info = await service.get_battery_info()
            raw = await service.get_battery() if args.full else None
        finally:
            await service.close()
        return {"battery": info, "raw": raw} if args.full else {"battery": info}
    finally:
        await lockdown.close()


async def cmd_storage(args: argparse.Namespace) -> Any:
    lockdown = await _lockdown(args.udid)
    try:
        return await lockdown.get_value(domain="com.apple.disk_usage")
    finally:
        await lockdown.close()


async def cmd_apps(args: argparse.Namespace) -> Any:
    from pymobiledevice3.services.installation_proxy import InstallationProxyService

    lockdown = await _lockdown(args.udid)
    try:
        service = InstallationProxyService(lockdown=lockdown)
        try:
            apps = await service.get_apps(application_type=args.type, calculate_sizes=args.sizes)
        finally:
            await service.close()
        fields = APP_FIELDS + (("StaticDiskUsage", "DynamicDiskUsage") if args.sizes else ())
        result = [pick(app, fields) for app in apps.values()]
        result.sort(key=lambda a: str(a.get("CFBundleIdentifier", "")))
        return result
    finally:
        await lockdown.close()


async def cmd_syslog(args: argparse.Namespace) -> Any:
    from pymobiledevice3.services.syslog import SyslogService

    lockdown = await _lockdown(args.udid)
    lines: list[str] = []
    try:
        service = SyslogService(service_provider=lockdown)

        async def collect() -> None:
            async for line in service.watch():
                text = line.decode("utf-8", "replace") if isinstance(line, bytes) else line
                if args.grep and args.grep.lower() not in text.lower():
                    continue
                lines.append(text)
                if len(lines) >= args.lines:
                    return

        try:
            await asyncio.wait_for(collect(), timeout=args.seconds)
            truncated_by = "lines"
        except asyncio.TimeoutError:
            truncated_by = "time"
        finally:
            await service.close()
        return {"lines": lines, "stopped_by": truncated_by}
    finally:
        await lockdown.close()


COMMANDS = {
    "list": cmd_list,
    "info": cmd_info,
    "battery": cmd_battery,
    "storage": cmd_storage,
    "apps": cmd_apps,
    "syslog": cmd_syslog,
}


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="rea_ios_bridge")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("version")
    sub.add_parser("list")
    for name in ("info", "battery"):
        p = sub.add_parser(name)
        p.add_argument("--udid")
        p.add_argument("--full", action="store_true")
    p = sub.add_parser("storage")
    p.add_argument("--udid")
    p = sub.add_parser("apps")
    p.add_argument("--udid")
    p.add_argument("--type", choices=("User", "System", "Any"), default="User")
    p.add_argument("--sizes", action="store_true")
    p = sub.add_parser("syslog")
    p.add_argument("--udid")
    p.add_argument("--lines", type=int, default=200)
    p.add_argument("--seconds", type=float, default=5.0)
    p.add_argument("--grep")
    return parser


def classify(exc: BaseException) -> BridgeError:
    name = type(exc).__name__
    if isinstance(exc, ModuleNotFoundError):
        return BridgeError("ENGINE_MISSING", "pymobiledevice3 is not installed: pip install pymobiledevice3")
    known = {
        "NoDeviceConnectedError": "NO_DEVICE",
        "DeviceNotFoundError": "NO_DEVICE",
        "ConnectionFailedToUsbmuxdError": "USBMUX_UNAVAILABLE",
        "MuxException": "USBMUX_UNAVAILABLE",
        "NotPairedError": "NOT_PAIRED",
        "PairingDialogResponsePendingError": "NOT_PAIRED",
        "UserDeniedPairingError": "NOT_PAIRED",
        "PasswordRequiredError": "DEVICE_LOCKED",
        "InvalidServiceError": "SERVICE_UNAVAILABLE",
        "StartServiceError": "SERVICE_UNAVAILABLE",
    }
    return BridgeError(known.get(name, "DEVICE_ERROR"), f"{name}: {exc}")


def emit(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False))
    sys.stdout.write("\n")
    sys.stdout.flush()


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.command == "version":
        try:
            from importlib.metadata import version

            engine = version("pymobiledevice3")
        except Exception:  # noqa: BLE001 - report absence, not crash
            engine = None
        emit({"ok": True, "data": {"bridge": 1, "python": sys.version.split()[0], "pymobiledevice3": engine}})
        return 0
    try:
        data = asyncio.run(COMMANDS[args.command](args))
    except Exception as exc:  # noqa: BLE001 - every failure becomes a typed error
        err = classify(exc)
        emit({"ok": False, "error": {"code": err.code, "message": err.message}})
        return 1
    emit({"ok": True, "data": to_jsonable(data)})
    return 0


if __name__ == "__main__":
    sys.exit(main())
