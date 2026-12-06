"""iOS device bridge for the rea-ios-device MCP server.

Each invocation runs one command and prints exactly one JSON document on
stdout: {"ok": true, "data": ...} or {"ok": false, "error": {...}}.
It talks to devices through usbmuxd (Apple Mobile Device Service on
Windows, usbmuxd on Linux/macOS) using pymobiledevice3. Commands in
WRITE_COMMANDS change the device and refuse to run without --confirm.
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


# ---------------------------------------------------------------- phase 2


def _require_absolute(path: str, what: str) -> str:
    import os

    if not os.path.isabs(path):
        raise BridgeError("INVALID_ARGUMENT", f"{what} must be an absolute local path: {path}")
    return path


async def _afc(lockdown, app: str | None, documents_only: bool = False):
    """AFC on the media partition, or on one app's container through house_arrest."""
    if app:
        from pymobiledevice3.services.house_arrest import HouseArrestService

        return await HouseArrestService.create(lockdown, bundle_id=app, documents_only=documents_only)
    from pymobiledevice3.services.afc import AfcService

    return AfcService(lockdown=lockdown)


async def _with_lockdown(udid: str | None, action):
    lockdown = await _lockdown(udid)
    try:
        return await action(lockdown)
    finally:
        await lockdown.close()


async def cmd_files_list(args: argparse.Namespace) -> Any:
    async def run(lockdown):
        afc = await _afc(lockdown, args.app, args.documents_only)
        try:
            names = sorted(await afc.listdir(args.path))
            entries = []
            for name in names[: args.limit]:
                full = args.path.rstrip("/") + "/" + name
                try:
                    st = await afc.stat(full)
                    entries.append(
                        {
                            "name": name,
                            "type": st.get("st_ifmt"),
                            "size": st.get("st_size"),
                            "mtime": st.get("st_mtime"),
                        }
                    )
                except Exception as exc:  # noqa: BLE001 - keep partial listing
                    entries.append({"name": name, "error": type(exc).__name__})
            return {"path": args.path, "total": len(names), "truncated": len(names) > args.limit, "entries": entries}
        finally:
            await afc.close()

    return await _with_lockdown(args.udid, run)


async def cmd_files_pull(args: argparse.Namespace) -> Any:
    import os

    dest = _require_absolute(args.dest, "dest")
    os.makedirs(dest, exist_ok=True)
    written: list[str] = []

    async def run(lockdown):
        afc = await _afc(lockdown, args.app, args.documents_only)
        try:
            await afc.pull(args.path, dest, callback=lambda _s, d: written.append(d), progress_bar=False)
        finally:
            await afc.close()
        return {"dest": dest, "files": written, "count": len(written)}

    return await _with_lockdown(args.udid, run)


async def cmd_files_push(args: argparse.Namespace) -> Any:
    src = _require_absolute(args.src, "src")

    async def run(lockdown):
        afc = await _afc(lockdown, args.app, args.documents_only)
        try:
            await afc.push(src, args.path, progress_bar=False)
        finally:
            await afc.close()
        return {"pushed": src, "to": args.path}

    return await _with_lockdown(args.udid, run)


async def cmd_files_delete(args: argparse.Namespace) -> Any:
    if args.path.strip("/") == "":
        raise BridgeError("INVALID_ARGUMENT", "Refusing to delete the AFC root")

    async def run(lockdown):
        afc = await _afc(lockdown, args.app, args.documents_only)
        try:
            failed = await afc.rm(args.path)
        finally:
            await afc.close()
        return {"deleted": args.path, "failed": failed}

    return await _with_lockdown(args.udid, run)


async def cmd_screenshot(args: argparse.Namespace) -> Any:
    from pymobiledevice3.services.screenshot import ScreenshotService

    dest = _require_absolute(args.dest, "dest")

    async def run(lockdown):
        service = ScreenshotService(lockdown=lockdown)
        try:
            png = await service.take_screenshot()
        finally:
            await service.close()
        with open(dest, "wb") as f:
            f.write(png)
        return {"file": dest, "bytes": len(png)}

    return await _with_lockdown(args.udid, run)


async def cmd_crash_list(args: argparse.Namespace) -> Any:
    from pymobiledevice3.services.crash_reports import CrashReportsManager

    async def run(lockdown):
        manager = CrashReportsManager(lockdown)
        try:
            entries = await manager.ls("/", depth=args.depth)
        finally:
            await manager.close()
        if args.grep:
            entries = [e for e in entries if args.grep.lower() in e.lower()]
        entries = sorted(entries)
        return {"total": len(entries), "entries": entries[: args.limit], "truncated": len(entries) > args.limit}

    return await _with_lockdown(args.udid, run)


async def cmd_crash_pull(args: argparse.Namespace) -> Any:
    import os

    from pymobiledevice3.services.crash_reports import CrashReportsManager

    dest = _require_absolute(args.dest, "dest")
    os.makedirs(dest, exist_ok=True)

    async def run(lockdown):
        manager = CrashReportsManager(lockdown)
        try:
            await manager.pull(dest, entry="/", erase=False, match=args.match, progress_bar=False)
        finally:
            await manager.close()
        files = sorted(
            os.path.relpath(os.path.join(r, f), dest) for r, _d, fs in os.walk(dest) for f in fs
        )
        return {"dest": dest, "count": len(files), "files": files[:500]}

    return await _with_lockdown(args.udid, run)


async def cmd_profiles(args: argparse.Namespace) -> Any:
    from pymobiledevice3.services.misagent import MisagentService
    from pymobiledevice3.services.mobile_config import MobileConfigService

    async def run(lockdown):
        mc = MobileConfigService(lockdown=lockdown)
        try:
            config = await mc.get_profile_list()
        finally:
            await mc.close()
        mis = MisagentService(lockdown=lockdown)
        try:
            provisioning = await mis.copy_all()
        finally:
            await mis.close()
        prov = [
            pick(
                p.plist,
                ("UUID", "Name", "AppIDName", "TeamName", "TeamIdentifier", "CreationDate", "ExpirationDate"),
            )
            for p in provisioning
        ]
        return {"configuration_profiles": config, "provisioning_profiles": prov}

    return await _with_lockdown(args.udid, run)


async def cmd_app_icon(args: argparse.Namespace) -> Any:
    from pymobiledevice3.services.springboard import SpringBoardServicesService

    dest = _require_absolute(args.dest, "dest")

    async def run(lockdown):
        service = SpringBoardServicesService(lockdown=lockdown)
        try:
            png = await (
                service.get_wallpaper_pngdata() if args.bundle == "wallpaper" else service.get_icon_pngdata(args.bundle)
            )
        finally:
            await service.close()
        with open(dest, "wb") as f:
            f.write(png)
        return {"file": dest, "bytes": len(png)}

    return await _with_lockdown(args.udid, run)


async def cmd_app_install(args: argparse.Namespace) -> Any:
    from pymobiledevice3.services.installation_proxy import InstallationProxyService

    src = _require_absolute(args.src, "src")

    async def run(lockdown):
        service = InstallationProxyService(lockdown=lockdown)
        try:
            await service.install_from_local(src, cmd="Upgrade" if args.upgrade else "Install")
        finally:
            await service.close()
        return {"installed": src}

    return await _with_lockdown(args.udid, run)


async def cmd_app_uninstall(args: argparse.Namespace) -> Any:
    from pymobiledevice3.services.installation_proxy import InstallationProxyService

    async def run(lockdown):
        service = InstallationProxyService(lockdown=lockdown)
        try:
            await service.uninstall(args.bundle)
        finally:
            await service.close()
        return {"uninstalled": args.bundle}

    return await _with_lockdown(args.udid, run)


async def cmd_profile_install(args: argparse.Namespace) -> Any:
    from pymobiledevice3.services.mobile_config import MobileConfigService

    src = _require_absolute(args.src, "src")
    with open(src, "rb") as f:
        payload = f.read()

    async def run(lockdown):
        service = MobileConfigService(lockdown=lockdown)
        try:
            await service.install_profile(payload)
        finally:
            await service.close()
        return {"installed": src, "note": "Finish the installation in Settings on the device."}

    return await _with_lockdown(args.udid, run)


async def cmd_profile_remove(args: argparse.Namespace) -> Any:
    from pymobiledevice3.services.mobile_config import MobileConfigService

    async def run(lockdown):
        service = MobileConfigService(lockdown=lockdown)
        try:
            await service.remove_profile(args.identifier)
        finally:
            await service.close()
        return {"removed": args.identifier}

    return await _with_lockdown(args.udid, run)


async def cmd_set_name(args: argparse.Namespace) -> Any:
    async def run(lockdown):
        await lockdown.set_value(args.name, key="DeviceName")
        return {"DeviceName": args.name}

    return await _with_lockdown(args.udid, run)


async def cmd_power(args: argparse.Namespace) -> Any:
    from pymobiledevice3.services.diagnostics import DiagnosticsService

    async def run(lockdown):
        if args.action == "recovery":
            await lockdown.enter_recovery()
            return {"action": "recovery"}
        service = DiagnosticsService(lockdown=lockdown)
        try:
            await (service.restart() if args.action == "restart" else service.shutdown())
        finally:
            await service.close()
        return {"action": args.action}

    return await _with_lockdown(args.udid, run)


COMMANDS = {
    "list": cmd_list,
    "info": cmd_info,
    "battery": cmd_battery,
    "storage": cmd_storage,
    "apps": cmd_apps,
    "syslog": cmd_syslog,
    "files-list": cmd_files_list,
    "files-pull": cmd_files_pull,
    "files-push": cmd_files_push,
    "files-delete": cmd_files_delete,
    "screenshot": cmd_screenshot,
    "crash-list": cmd_crash_list,
    "crash-pull": cmd_crash_pull,
    "profiles": cmd_profiles,
    "app-icon": cmd_app_icon,
    "app-install": cmd_app_install,
    "app-uninstall": cmd_app_uninstall,
    "profile-install": cmd_profile_install,
    "profile-remove": cmd_profile_remove,
    "set-name": cmd_set_name,
    "power": cmd_power,
}

# Commands that change the device. The bridge refuses them without --confirm.
WRITE_COMMANDS = frozenset(
    {"files-push", "files-delete", "app-install", "app-uninstall", "profile-install", "profile-remove", "set-name", "power"}
)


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

    def device(name: str) -> argparse.ArgumentParser:
        q = sub.add_parser(name)
        q.add_argument("--udid")
        if name in WRITE_COMMANDS:
            q.add_argument("--confirm", action="store_true")
        return q

    def afc_target(q: argparse.ArgumentParser) -> None:
        q.add_argument("--app", help="bundle id: use this app's container instead of the media partition")
        q.add_argument("--documents-only", action="store_true")

    q = device("files-list")
    afc_target(q)
    q.add_argument("--path", default="/")
    q.add_argument("--limit", type=int, default=500)
    q = device("files-pull")
    afc_target(q)
    q.add_argument("--path", required=True)
    q.add_argument("--dest", required=True)
    q = device("files-push")
    afc_target(q)
    q.add_argument("--src", required=True)
    q.add_argument("--path", required=True)
    q = device("files-delete")
    afc_target(q)
    q.add_argument("--path", required=True)
    q = device("screenshot")
    q.add_argument("--dest", required=True)
    q = device("crash-list")
    q.add_argument("--depth", type=int, default=1)
    q.add_argument("--grep")
    q.add_argument("--limit", type=int, default=500)
    q = device("crash-pull")
    q.add_argument("--dest", required=True)
    q.add_argument("--match")
    device("profiles")
    q = device("app-icon")
    q.add_argument("--bundle", required=True, help="bundle id, or 'wallpaper'")
    q.add_argument("--dest", required=True)
    q = device("app-install")
    q.add_argument("--src", required=True)
    q.add_argument("--upgrade", action="store_true")
    q = device("app-uninstall")
    q.add_argument("--bundle", required=True)
    q = device("profile-install")
    q.add_argument("--src", required=True)
    q = device("profile-remove")
    q.add_argument("--identifier", required=True)
    q = device("set-name")
    q.add_argument("--name", required=True)
    q = device("power")
    q.add_argument("--action", choices=("restart", "shutdown", "recovery"), required=True)
    return parser


def classify(exc: BaseException) -> BridgeError:
    name = type(exc).__name__
    if isinstance(exc, BridgeError):
        return exc
    if isinstance(exc, (FileNotFoundError, IsADirectoryError, PermissionError)):
        return BridgeError("LOCAL_FILE_ERROR", f"{name}: {exc}")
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
        "AfcFileNotFoundError": "NOT_FOUND",
        "AfcException": "DEVICE_ERROR",
        "AppInstallError": "INSTALL_FAILED",
        "DeveloperModeIsNotEnabledError": "DEVELOPER_MODE_REQUIRED",
        "DeveloperDiskImageNotFoundError": "DEVELOPER_IMAGE_REQUIRED",
    }
    return BridgeError(known.get(name, "DEVICE_ERROR"), f"{name}: {exc}")


def emit(payload: dict[str, Any]) -> None:
    # ASCII-only JSON: a Windows pipe defaults to cp1252, and app names can
    # carry characters such as U+200E (seen on a real device, 06/12/2026).
    sys.stdout.write(json.dumps(payload, ensure_ascii=True))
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
    if args.command in WRITE_COMMANDS and not args.confirm:
        emit({"ok": False, "error": {"code": "CONFIRMATION_REQUIRED", "message": f"{args.command} changes the device; pass --confirm"}})
        return 1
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
