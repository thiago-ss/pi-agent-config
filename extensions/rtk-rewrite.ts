import { spawnSync } from "node:child_process";
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { isToolCallEventType } from "@mariozechner/pi-coding-agent";

type RtkStatus = {
  checked: boolean;
  available: boolean;
  path?: string;
  version?: string;
  lastError?: string;
};

const rtkStatus: RtkStatus = {
  checked: false,
  available: false,
};

function runRtk(args: string[], timeout = 3000) {
  return spawnSync("rtk", args, {
    encoding: "utf8",
    timeout,
  });
}

function probeRtk(): RtkStatus {
  if (rtkStatus.checked) return rtkStatus;

  const version = runRtk(["--version"]);
  const gain = runRtk(["gain"]);

  const versionText = version.stdout?.trim();
  const gainOk = gain.status === 0;

  rtkStatus.checked = true;
  rtkStatus.available = Boolean(versionText) && gainOk;
  rtkStatus.version = versionText || undefined;
  rtkStatus.path = undefined;
  rtkStatus.lastError = rtkStatus.available
    ? undefined
    : version.error?.message || gain.error?.message || gain.stderr?.trim() || "rtk not available or not the Token Killer build";

  if (rtkStatus.available) {
    const which = spawnSync("which", ["rtk"], { encoding: "utf8", timeout: 1000 });
    const path = which.stdout?.trim();
    if (path) rtkStatus.path = path;
  }

  return rtkStatus;
}

function rewriteCommand(command: string): string | null {
  const result = runRtk(["rewrite", command], 2000);
  const rewritten = result.stdout?.trim();

  if (!rewritten || rewritten === command) return null;
  return rewritten;
}

export default function (pi: ExtensionAPI) {
  let missingWarned = false;

  pi.on("session_start", async (_event, ctx) => {
    const status = probeRtk();

    if (status.available) {
      if (ctx.hasUI) {
        ctx.ui.setStatus("rtk", ctx.ui.theme.fg("accent", `RTK: on`));
      }
      return;
    }

    if (!missingWarned && ctx.hasUI) {
      missingWarned = true;
      ctx.ui.notify(`RTK rewrite disabled: ${status.lastError ?? "rtk not found"}`, "warning");
    }
  });

  pi.on("tool_call", async (event) => {
    if (!probeRtk().available) return;
    if (!isToolCallEventType("bash", event)) return;

    const rewritten = rewriteCommand(event.input.command);
    if (!rewritten) return;

    event.input.command = rewritten;
  });

  pi.registerCommand("rtk-status", {
    description: "Show RTK integration status for Pi",
    handler: async (_args, ctx) => {
      const status = probeRtk();

      const message = status.available
        ? [
            `RTK is active for Pi bash tool calls.`,
            status.version ? `Version: ${status.version}` : undefined,
            status.path ? `Path: ${status.path}` : undefined,
            `Behavior: Pi rewrites bash commands through \`rtk rewrite\` before execution.`,
          ]
            .filter(Boolean)
            .join("\n")
        : `RTK unavailable: ${status.lastError ?? "unknown error"}`;

      if (!ctx.hasUI) {
        console.log(message);
        return;
      }

      ctx.ui.notify(message, status.available ? "info" : "warning");
    },
  });
}
