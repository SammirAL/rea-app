# rea-ios-device

MCP server that lets an AI agent inspect and manage iPhones and iPads connected
to your computer: an open, agent-driven alternative to desktop iOS managers such
as 3uTools, rebuilt on open-source protocol implementations.

Read tools never change the device. Write tools are annotated as destructive
and refuse to run unless the call carries `confirm: true` (checked by both the
MCP schema and the Python bridge). The server never starts pairing on its own.

## How it works

```
Agent (Claude Code, Cursor…) ──MCP stdio──► rea-ios-device (Node/TypeScript)
                                              │ one child process per call
                                              ▼
                                  bridge/rea_ios_bridge.py (pymobiledevice3)
                                              │
                                              ▼
                          usbmuxd: Apple Mobile Device Service on Windows,
                          usbmuxd on Linux/macOS → lockdownd → device services
```

Read-only:

| Tool                     | Device service                            |
| ------------------------ | ----------------------------------------- |
| `ios_list_devices`       | usbmuxd device list                       |
| `ios_device_info`        | lockdownd `GetValue`                      |
| `ios_battery`            | `com.apple.mobile.diagnostics_relay`      |
| `ios_storage`            | lockdownd `com.apple.disk_usage` domain   |
| `ios_list_apps`          | `com.apple.mobile.installation_proxy`     |
| `ios_syslog`             | `com.apple.syslog_relay` (bounded window) |
| `ios_profiles`           | `mobile.MCInstall`, `misagent`            |
| `ios_files_list`         | `com.apple.afc`, `mobile.house_arrest`    |
| `ios_files_pull`         | AFC / house_arrest → local folder         |
| `ios_screenshot`         | `screenshotr` (developer disk image)      |
| `ios_app_icon`           | `springboardservices` (icon or wallpaper) |
| `ios_crash_reports`      | `crashreportcopymobile`                   |
| `ios_crash_reports_pull` | `crashreportcopymobile` → local folder    |

Change the device (`confirm: true` required):

| Tool                  | Effect                                     |
| --------------------- | ------------------------------------------ |
| `ios_files_push`      | upload to media partition or app container |
| `ios_files_delete`    | delete a file or folder                    |
| `ios_app_install`     | install or upgrade a signed IPA / ipcc     |
| `ios_app_uninstall`   | uninstall an app and its data              |
| `ios_profile_install` | send a `.mobileconfig`                     |
| `ios_profile_remove`  | remove a configuration profile             |
| `ios_set_name`        | rename the device                          |
| `ios_power`           | restart, shut down, or reboot to recovery  |

Errors come back as `{ error: { code, message }, hint }` with codes such as
`USBMUX_UNAVAILABLE`, `NO_DEVICE`, `NOT_PAIRED`, `DEVICE_LOCKED`,
`ENGINE_MISSING`, `PYTHON_MISSING` and `TIMEOUT`.

## Requirements

- Node.js 22.18+ and Python 3.11+.
- `pip install pymobiledevice3`
- Windows: Apple Devices (Microsoft Store) or iTunes, for the Apple Mobile
  Device Service. Linux: `usbmuxd`. macOS: nothing extra.
- The device unlocked and trusted ("Trust This Computer") once.

## Install and check

```bash
cd agents/ios-device
npm ci
npm run build
node dist/index.js --doctor   # prints Python and pymobiledevice3 versions
```

Set `REA_IOS_PYTHON` if the right interpreter is not `python` (Windows) or
`python3` (elsewhere).

## Register with an agent

Claude Code:

```bash
claude mcp add rea-ios-device -- node /absolute/path/to/agents/ios-device/dist/index.js
```

Any other MCP client: command `node`, argument the absolute path to
`dist/index.js`, transport stdio.

## Tests

```bash
npm test             # bridge runner and MCP tool contracts (fake bridge)
npm run test:python  # bridge serialization and error mapping
```

These tests do not use a real device. Real-device behaviour has to be checked
on a machine with an iPhone connected.

## Roadmap

See [docs/3utools-parity.fr.md](docs/3utools-parity.fr.md) for the full
3uTools feature map. Next: backups (mobilebackup2) and contacts/messages from
them, iOS 17+ tunnel tools (location, processes), developer mode, recovery
exit, firmware restore behind a stronger confirmation, IPA signing with your
own certificate.

Out of scope: Activation Lock or setup bypass, AppSync, private App Store
protocols, and loading or redistributing 3uTools or Apple binaries.
