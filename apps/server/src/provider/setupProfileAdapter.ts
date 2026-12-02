import type { ServerSettings, ProviderInstanceId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type * as Path from "effect/Path";

import { antigravityUserSkillDirectories } from "./Drivers/AntigravitySkills.ts";

export interface NativeSetupLayout {
  readonly driver: string;
  readonly skillDirectory: string | null;
  readonly configFiles: ReadonlyArray<string>;
  readonly mcpSupported: boolean;
  readonly workHooks?: {
    readonly harness: "claude" | "codex" | "copilot" | "opencode";
    readonly path: string;
  };
}

export function nativeSetupLayout(
  instance: ServerSettings["providerInstances"][ProviderInstanceId],
  home: string,
  path: Path.Path,
  inherited: NodeJS.ProcessEnv = {},
): NativeSetupLayout {
  const configSchema = Schema.Record(Schema.String, Schema.Unknown);
  const config = Schema.is(configSchema)(instance.config) ? instance.config : {};
  const configuredHome = typeof config.homePath === "string" ? config.homePath.trim() : "";
  const resolve = (value: string) =>
    value.startsWith("~/") ? path.join(home, value.slice(2)) : path.resolve(value);
  const variable = (name: string) => {
    const entry = instance.environment?.find((entry) => entry.name === name);
    return entry === undefined
      ? (inherited[name]?.trim() ?? "")
      : typeof entry.value === "string"
        ? entry.value.trim()
        : null;
  };
  const rootFor = (name: string, fallback: string) => {
    const value = variable(name);
    if (value === null || (value !== "" && !path.isAbsolute(value))) return null;
    return value || fallback;
  };
  switch (instance.driver) {
    case "claudeAgent": {
      const root = configuredHome
        ? resolve(configuredHome)
        : rootFor("CLAUDE_CONFIG_DIR", path.join(home, ".claude"));
      if (root === null)
        return {
          driver: instance.driver,
          skillDirectory: null,
          configFiles: [],
          mcpSupported: true,
        };
      return {
        driver: instance.driver,
        skillDirectory: path.join(root, "skills"),
        configFiles: [
          configuredHome || variable("CLAUDE_CONFIG_DIR")
            ? path.join(root, ".claude.json")
            : path.join(home, ".claude.json"),
        ],
        workHooks: { harness: "claude", path: path.join(root, "settings.json") },
        mcpSupported: true,
      };
    }
    case "antigravity": {
      const drive = variable("HOMEDRIVE");
      const directory = variable("HOMEPATH");
      const windowsHome = drive && directory ? drive + directory : home;
      const root = path.sep === "\\" ? rootFor("USERPROFILE", windowsHome) : rootFor("HOME", home);
      return {
        driver: instance.driver,
        skillDirectory:
          root && path.isAbsolute(root)
            ? antigravityUserSkillDirectories(path, path.join(root, ".gemini"))[0]
            : null,
        configFiles: [],
        mcpSupported: true,
      };
    }
    case "codex": {
      const root = configuredHome
        ? resolve(configuredHome)
        : rootFor("CODEX_HOME", path.join(home, ".codex"));
      if (root === null)
        return {
          driver: instance.driver,
          skillDirectory: null,
          configFiles: [],
          mcpSupported: true,
        };
      return {
        driver: instance.driver,
        skillDirectory: path.join(root, "skills"),
        configFiles: [],
        workHooks: { harness: "codex", path: path.join(root, "hooks.json") },
        mcpSupported: true,
      };
    }
    case "opencode": {
      const configHome = rootFor("XDG_CONFIG_HOME", path.join(home, ".config"));
      const root =
        configHome === null
          ? null
          : rootFor("OPENCODE_CONFIG_DIR", path.join(configHome, "opencode"));
      return {
        driver: instance.driver,
        skillDirectory:
          root === null || (typeof config.serverUrl === "string" && config.serverUrl.trim())
            ? null
            : path.join(root, "skills"),
        configFiles:
          root === null
            ? []
            : [path.join(root, "opencode.json"), path.join(root, "opencode.jsonc")],
        mcpSupported: !(typeof config.serverUrl === "string" && config.serverUrl.trim()),
        ...(root !== null && !(typeof config.serverUrl === "string" && config.serverUrl.trim())
          ? {
              workHooks: {
                harness: "opencode" as const,
                path: path.join(root, "plugins", "singlecomm-work.js"),
              },
            }
          : {}),
      };
    }
    case "acpRegistry": {
      const copilot =
        config.agentId === "github-copilot-cli" ||
        (typeof config.agentId === "string" && /(?:^|\/)copilot$/.test(config.agentId)) ||
        (config.source === "local" &&
          typeof config.commandPath === "string" &&
          /^copilot(?:\.exe|\.cmd|\.bat)?$/i.test(path.basename(config.commandPath)));
      return {
        driver: instance.driver,
        skillDirectory: copilot ? path.join(home, ".copilot", "skills") : null,
        configFiles: copilot ? [path.join(home, ".copilot", "mcp-config.json")] : [],
        mcpSupported: copilot,
        ...(copilot
          ? {
              workHooks: {
                harness: "copilot" as const,
                path: path.join(home, ".copilot", "hooks", "singlecomm-work.json"),
              },
            }
          : {}),
      };
    }
    default:
      return {
        driver: instance.driver,
        skillDirectory: null,
        configFiles: [],
        mcpSupported: false,
      };
  }
}
