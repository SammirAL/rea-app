import { z } from "zod";

// ------------------------------------------------------------------ schemas

const udid = z
  .string()
  .regex(
    /^[0-9A-Fa-f-]{24,40}$/,
    "UDID: 24 to 40 hex digits, optionally with a dash",
  )
  .optional()
  .describe(
    "Target device UDID from ios_list_devices. Omit when exactly one device is connected.",
  );

const bundleId = z
  .string()
  .regex(/^[A-Za-z0-9.-]{1,255}$/, "Bundle identifier such as com.example.app")
  .describe("App bundle identifier, from ios_list_apps");

const devicePath = z
  .string()
  .min(1)
  .max(1024)
  .refine((p) => !p.split("/").includes(".."), "`..` is not allowed")
  .describe(
    "Path on the device, relative to the AFC root (media partition) or to the app container",
  );

const localPath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (p) => /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(p),
    "Must be an absolute path on this computer",
  )
  .describe("Absolute path on the computer running this server");

const afcTarget = {
  app: bundleId
    .optional()
    .describe(
      "Use this app's container (house_arrest) instead of the media partition",
    ),
  documents_only: z
    .boolean()
    .default(false)
    .describe("With app: expose only the Documents folder"),
};

const confirm = z
  .literal(true)
  .describe(
    "Must be true. Set it only after the user explicitly approved this change to the device.",
  );

// --------------------------------------------------------------- tool table

export type Shape = z.ZodRawShape;
export type Args<S extends Shape> = z.infer<z.ZodObject<S>>;

export interface ToolSpec<S extends Shape = Shape> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly input: S;
  /** Changes the device: adds destructive annotations and --confirm. */
  readonly write?: boolean;
  /** Seconds allowed beyond the default 30 s. */
  readonly extraSeconds?: (args: Args<S>) => number;
  readonly toArgs: (args: Args<S>) => string[];
}

function tool<S extends Shape>(spec: ToolSpec<S>): ToolSpec {
  return spec as unknown as ToolSpec;
}

const flag = (on: boolean | undefined, name: string): string[] =>
  on === true ? [name] : [];
const opt = (value: string | number | undefined, name: string): string[] =>
  value === undefined ? [] : [name, String(value)];
const device = (args: { udid?: string | undefined }): string[] =>
  opt(args.udid, "--udid");
const afc = (args: {
  app?: string | undefined;
  documents_only?: boolean | undefined;
}): string[] => [
  ...opt(args.app, "--app"),
  ...flag(args.documents_only, "--documents-only"),
];

const INVENTORY_TOOLS: readonly ToolSpec[] = [
  tool({
    name: "ios_list_devices",
    title: "List iOS devices",
    description:
      "List iOS/iPadOS devices visible to usbmuxd (USB and Wi-Fi sync). Returns [{udid, connection}]. Call first to get a UDID.",
    input: {},
    toArgs: () => ["list"],
  }),
  tool({
    name: "ios_device_info",
    title: "Device information",
    description:
      "Read lockdown identity: name, model, iOS version and build, serial, UDID, IMEI, activation state, Wi-Fi/Bluetooth MAC. full=true returns every lockdown value (large).",
    input: {
      udid,
      full: z.boolean().default(false).describe("Return all lockdown values"),
    },
    toArgs: (a) => ["info", ...device(a), ...flag(a.full, "--full")],
  }),
  tool({
    name: "ios_battery",
    title: "Battery health",
    description:
      "Battery state through diagnostics_relay: charge, cycle count, design and full-charge capacity, temperature, charging. full=true adds raw IORegistry data.",
    input: {
      udid,
      full: z
        .boolean()
        .default(false)
        .describe("Include raw IORegistry battery entry"),
    },
    toArgs: (a) => ["battery", ...device(a), ...flag(a.full, "--full")],
  }),
  tool({
    name: "ios_storage",
    title: "Storage usage",
    description:
      "Disk capacity and usage from the lockdown com.apple.disk_usage domain (bytes).",
    input: { udid },
    toArgs: (a) => ["storage", ...device(a)],
  }),
  tool({
    name: "ios_list_apps",
    title: "Installed apps",
    description:
      "Installed apps via installation_proxy, sorted by bundle id: bundle id, name, version, type, signer. sizes=true adds disk usage but is slower.",
    input: {
      udid,
      type: z
        .enum(["User", "System", "Any"])
        .default("User")
        .describe("Which apps to list"),
      sizes: z.boolean().default(false).describe("Compute app and data sizes"),
    },
    extraSeconds: (a) => (a.sizes ? 60 : 0),
    toArgs: (a) => [
      "apps",
      ...device(a),
      "--type",
      a.type,
      ...flag(a.sizes, "--sizes"),
    ],
  }),
  tool({
    name: "ios_syslog",
    title: "Read device syslog",
    description:
      "Capture live syslog lines for a bounded window, optionally filtered by a case-insensitive substring. Stops at `lines` matches or after `seconds`.",
    input: {
      udid,
      lines: z
        .number()
        .int()
        .min(1)
        .max(2000)
        .default(200)
        .describe("Maximum matching lines to return"),
      seconds: z
        .number()
        .min(0.5)
        .max(60)
        .default(5)
        .describe("Capture window in seconds"),
      grep: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe("Keep only lines containing this text"),
    },
    extraSeconds: (a) => a.seconds,
    toArgs: (a) => [
      "syslog",
      ...device(a),
      "--lines",
      String(a.lines),
      "--seconds",
      String(a.seconds),
      ...opt(a.grep, "--grep"),
    ],
  }),
  tool({
    name: "ios_profiles",
    title: "Profiles",
    description:
      "List installed configuration profiles (MDM, VPN, certificates) and provisioning profiles (name, team, expiry).",
    input: { udid },
    toArgs: (a) => ["profiles", ...device(a)],
  }),
];

const FILE_TOOLS: readonly ToolSpec[] = [
  tool({
    name: "ios_files_list",
    title: "List device files",
    description:
      "List a directory over AFC: the media partition (DCIM, Downloads, Books…) or, with app, an app's container. Returns name, type, size, mtime.",
    input: {
      udid,
      ...afcTarget,
      path: devicePath.default("/"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(5000)
        .default(500)
        .describe("Maximum entries to return"),
    },
    toArgs: (a) => [
      "files-list",
      ...device(a),
      ...afc(a),
      "--path",
      a.path,
      "--limit",
      String(a.limit),
    ],
  }),
  tool({
    name: "ios_files_pull",
    title: "Copy files to the computer",
    description:
      "Copy a device file or folder (recursively) to a local folder. Use DCIM to export photos and videos. Returns the written files.",
    input: {
      udid,
      ...afcTarget,
      path: devicePath,
      dest: localPath.describe("Local destination folder (created)"),
    },
    extraSeconds: () => 1800,
    toArgs: (a) => [
      "files-pull",
      ...device(a),
      ...afc(a),
      "--path",
      a.path,
      "--dest",
      a.dest,
    ],
  }),
  tool({
    name: "ios_screenshot",
    title: "Take a screenshot",
    description:
      "Save a PNG screenshot of the device screen. Needs the developer disk image (and the tunnel on iOS 17+).",
    input: { udid, dest: localPath.describe("Local .png file to write") },
    toArgs: (a) => ["screenshot", ...device(a), "--dest", a.dest],
  }),
  tool({
    name: "ios_app_icon",
    title: "Save app icon or wallpaper",
    description:
      "Save an app's home-screen icon, or the wallpaper with bundle='wallpaper', as PNG.",
    input: {
      udid,
      bundle: z.union([bundleId, z.literal("wallpaper")]),
      dest: localPath.describe("Local .png file to write"),
    },
    toArgs: (a) => [
      "app-icon",
      ...device(a),
      "--bundle",
      a.bundle,
      "--dest",
      a.dest,
    ],
  }),
  tool({
    name: "ios_crash_reports",
    title: "List crash reports",
    description:
      "List crash and diagnostic logs on the device, optionally filtered by a substring.",
    input: {
      udid,
      grep: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe("Keep only entries containing this text"),
      depth: z
        .number()
        .int()
        .min(1)
        .max(5)
        .default(2)
        .describe("Directory depth"),
      limit: z.number().int().min(1).max(5000).default(500),
    },
    toArgs: (a) => [
      "crash-list",
      ...device(a),
      "--depth",
      String(a.depth),
      "--limit",
      String(a.limit),
      ...opt(a.grep, "--grep"),
    ],
  }),
  tool({
    name: "ios_crash_reports_pull",
    title: "Copy crash reports",
    description:
      "Copy crash reports to a local folder without deleting them from the device.",
    input: {
      udid,
      dest: localPath.describe("Local destination folder (created)"),
      match: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe("Regex on file names"),
    },
    extraSeconds: () => 600,
    toArgs: (a) => [
      "crash-pull",
      ...device(a),
      "--dest",
      a.dest,
      ...opt(a.match, "--match"),
    ],
  }),
];

const WRITE_TOOLS: readonly ToolSpec[] = [
  tool({
    name: "ios_files_push",
    title: "Copy a file to the device",
    description:
      "Upload a local file or folder to a device path (media partition or app container).",
    input: {
      udid,
      ...afcTarget,
      src: localPath.describe("Local file or folder"),
      path: devicePath,
      confirm,
    },
    write: true,
    extraSeconds: () => 1800,
    toArgs: (a) => [
      "files-push",
      ...device(a),
      ...afc(a),
      "--src",
      a.src,
      "--path",
      a.path,
    ],
  }),
  tool({
    name: "ios_files_delete",
    title: "Delete device files",
    description:
      "Delete a file or folder (recursively) on the media partition or in an app container.",
    input: { udid, ...afcTarget, path: devicePath, confirm },
    write: true,
    toArgs: (a) => ["files-delete", ...device(a), ...afc(a), "--path", a.path],
  }),
  tool({
    name: "ios_app_install",
    title: "Install an app",
    description:
      "Install a signed .ipa (or a .ipcc carrier bundle) from this computer. The IPA must be signed for this device.",
    input: {
      udid,
      src: localPath.describe("Local .ipa or .ipcc"),
      upgrade: z
        .boolean()
        .default(false)
        .describe("Upgrade an existing install, keeping its data"),
      confirm,
    },
    write: true,
    extraSeconds: () => 900,
    toArgs: (a) => [
      "app-install",
      ...device(a),
      "--src",
      a.src,
      ...flag(a.upgrade, "--upgrade"),
    ],
  }),
  tool({
    name: "ios_app_uninstall",
    title: "Uninstall an app",
    description: "Uninstall an app and its data.",
    input: { udid, bundle: bundleId, confirm },
    write: true,
    extraSeconds: () => 120,
    toArgs: (a) => ["app-uninstall", ...device(a), "--bundle", a.bundle],
  }),
  tool({
    name: "ios_profile_install",
    title: "Install a configuration profile",
    description:
      "Send a .mobileconfig to the device. The user finishes the install in Settings.",
    input: { udid, src: localPath.describe("Local .mobileconfig"), confirm },
    write: true,
    toArgs: (a) => ["profile-install", ...device(a), "--src", a.src],
  }),
  tool({
    name: "ios_profile_remove",
    title: "Remove a configuration profile",
    description:
      "Remove a configuration profile by its PayloadIdentifier (from ios_profiles).",
    input: { udid, identifier: z.string().min(1).max(255), confirm },
    write: true,
    toArgs: (a) => [
      "profile-remove",
      ...device(a),
      "--identifier",
      a.identifier,
    ],
  }),
  tool({
    name: "ios_set_name",
    title: "Rename the device",
    description: "Change the device name shown in Settings > General > About.",
    input: { udid, name: z.string().min(1).max(64), confirm },
    write: true,
    toArgs: (a) => ["set-name", ...device(a), "--name", a.name],
  }),
  tool({
    name: "ios_power",
    title: "Restart, shut down or enter recovery",
    description:
      "Restart or shut down the device, or reboot it into recovery mode.",
    input: {
      udid,
      action: z.enum(["restart", "shutdown", "recovery"]),
      confirm,
    },
    write: true,
    toArgs: (a) => ["power", ...device(a), "--action", a.action],
  }),
];

export const TOOLS: readonly ToolSpec[] = [
  ...INVENTORY_TOOLS,
  ...FILE_TOOLS,
  ...WRITE_TOOLS,
];
