# rea-ios-device

Read-only MCP server that lets an AI agent inspect iPhones and iPads connected
to your computer. It is the first step of an open, agent-driven alternative to
desktop iOS managers such as 3uTools.

It never writes to the device and never starts pairing on its own.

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

| Tool               | Device service                            |
| ------------------ | ----------------------------------------- |
| `ios_list_devices` | usbmuxd device list                       |
| `ios_device_info`  | lockdownd `GetValue`                      |
| `ios_battery`      | `com.apple.mobile.diagnostics_relay`      |
| `ios_storage`      | lockdownd `com.apple.disk_usage` domain   |
| `ios_list_apps`    | `com.apple.mobile.installation_proxy`     |
| `ios_syslog`       | `com.apple.syslog_relay` (bounded window) |

Errors come back as `{ error: { code, message }, hint }` with codes such as
`USBMUX_UNAVAILABLE`, `NO_DEVICE`, `NOT_PAIRED`, `DEVICE_LOCKED`,
`ENGINE_MISSING`, `PYTHON_MISSING` and `TIMEOUT`.

## Requirements

- Node.js 22.18+ and Python 3.10+.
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

1. Read-only inventory (this package).
2. Files (AFC, app containers), app install/uninstall, screenshots.
3. Backups (mobilebackup2) and reading contacts/messages/notes from them.
4. iOS 17+ tunnel tools: simulated location, process list.
5. Firmware restore through idevicerestore, behind explicit confirmation.

Write operations will be separate tools marked `destructiveHint` and will
require an explicit confirmation argument.

Out of scope: Activation Lock or iCloud bypass, and redistributing Apple or
third-party binaries.
