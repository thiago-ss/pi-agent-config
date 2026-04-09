import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";
import type { AssistantMessage } from "@mariozechner/pi-ai";
import type { ExtensionAPI, ExtensionContext, Theme } from "@mariozechner/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@mariozechner/pi-tui";

type MetricTone = "accent" | "success" | "warning" | "error" | "muted";
type ViewMode = "auto" | "full" | "compact" | "minimal";
type RenderMode = Exclude<ViewMode, "auto">;
type MetricFocus = "all" | "ctx" | "tok" | "cost";
type MetricKey = Exclude<MetricFocus, "all">;
type MemorySample = { totalBytes: number; usedBytes: number | null; percent: number | null };
type CpuSample = { percent: number | null };
type CpuSnapshot = { idle: number; total: number };
type GitSample = {
	available: boolean;
	dirty: boolean;
	staged: number;
	modified: number;
	untracked: number;
	conflicts: number;
};
type ChromePrefs = { enabled: boolean; viewMode: ViewMode; focus: MetricFocus };
type MetricBadgeSet = Record<MetricKey, string>;
type MetricsByMode = Record<RenderMode, MetricBadgeSet>;

const BUSY_FRAMES = ["◐", "◓", "◑", "◒"];
const IDLE_FRAMES = ["·", "•", "·", "•"];
const VIEW_MODES: ViewMode[] = ["auto", "full", "compact", "minimal"];
const RENDER_MODES: RenderMode[] = ["full", "compact", "minimal"];
const METRIC_KEYS: MetricKey[] = ["ctx", "tok", "cost"];
const METRIC_FOCUS_VALUES: MetricFocus[] = ["all", ...METRIC_KEYS];
const DEFAULT_PREFS: ChromePrefs = { enabled: true, viewMode: "auto", focus: "all" };
const CHROME_STATE_ENTRY = "vercel-ui-state";
const GIT_REFRESH_MS = 5_000;
const HINT_TTL_MS = 8_000;
const execFileAsync = promisify(execFile);

export default function (pi: ExtensionAPI) {
	let prefs: ChromePrefs = { ...DEFAULT_PREFS };
	let busy = false;
	let requestRender: (() => void) | null = null;
	let hintText = "";
	let hintUntil = 0;
	let sessionStartedAt = Date.now();

	function persistPrefs(): void {
		pi.appendEntry(CHROME_STATE_ENTRY, prefs);
	}

	function showHint(message: string): void {
		hintText = message;
		hintUntil = Date.now() + HINT_TTL_MS;
		requestRender?.();
	}

	function applyFooter(ctx: ExtensionContext): void {
		if (!ctx.hasUI) return;
		if (!prefs.enabled) {
			ctx.ui.setFooter(undefined);
			return;
		}
		installChrome(ctx);
	}

	function setEnabled(ctx: ExtensionContext, enabled: boolean): void {
		prefs = { ...prefs, enabled };
		persistPrefs();
		applyFooter(ctx);
		if (enabled) {
			showHint(buildHintText(prefs));
			ctx.ui.notify("Vercel chrome enabled", "success");
		} else {
			ctx.ui.notify("Vercel chrome disabled", "info");
		}
	}

	function setViewMode(ctx: ExtensionContext, viewMode: ViewMode): void {
		prefs = { ...prefs, viewMode };
		persistPrefs();
		applyFooter(ctx);
		showHint(buildHintText(prefs));
		ctx.ui.notify(`Chrome view: ${viewMode}`, "info");
	}

	function setFocus(ctx: ExtensionContext, focus: MetricFocus): void {
		prefs = { ...prefs, focus };
		persistPrefs();
		applyFooter(ctx);
		showHint(buildHintText(prefs));
		ctx.ui.notify(`Chrome focus: ${focus}`, "info");
	}

	function installChrome(ctx: ExtensionContext): void {
		if (!ctx.hasUI || !prefs.enabled) return;

		ctx.ui.setFooter((tui, theme, footerData) => {
			let frame = 0;
			let disposed = false;
			let gitPollInFlight = false;
			let gitSample: GitSample = getInitialGitSample();
			const rerender = () => tui.requestRender();
			const refreshGit = async () => {
				if (disposed || gitPollInFlight) return;
				gitPollInFlight = true;
				try {
					gitSample = await readGitSample(ctx.cwd);
				} finally {
					gitPollInFlight = false;
					if (!disposed) rerender();
				}
			};
			requestRender = rerender;

			const stopWatchingBranch = footerData.onBranchChange(() => {
				void refreshGit();
				rerender();
			});
			const frameTimer = setInterval(() => {
				frame++;
				rerender();
			}, 320);
			const gitTimer = setInterval(() => {
				void refreshGit();
			}, GIT_REFRESH_MS);
			void refreshGit();

			return {
				dispose() {
					disposed = true;
					clearInterval(frameTimer);
					clearInterval(gitTimer);
					stopWatchingBranch();
					if (requestRender === rerender) requestRender = null;
				},
				invalidate() {},
				render(width: number): string[] {
					const stats = collectStats(ctx);
					const contextUsage = ctx.getContextUsage();
					const contextWindow = contextUsage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
					const contextTokens = contextUsage?.tokens ?? null;
					const contextPercent = contextUsage?.percent ?? null;
					const contextTone = toneFromPercent(contextPercent);

					const branch = footerData.getGitBranch();
					const sessionName = pi.getSessionName();
					const cwd = compactPath(ctx.cwd);
					const branchLabel = branch ? theme.fg("muted", `(${branch})`) : "";
					const gitPill = renderGitPill(theme, gitSample);
					const leftTop = [
						theme.fg("accent", "▲"),
						theme.fg("text", cwd),
						branchLabel,
						gitPill,
						sessionName ? theme.fg("dim", `• ${sessionName}`) : "",
					]
						.filter(Boolean)
						.join(" ");

					const statusPill = renderStatusPill(theme, busy, frame, contextTone);
					const modelLine = ctx.model
						? theme.fg("muted", ctx.model.id) +
							(ctx.model.reasoning ? theme.fg("dim", ` • ${pi.getThinkingLevel()}`) : "")
						: theme.fg("dim", "no-model");
					const clock = theme.fg("dim", formatClock(new Date()));
					const sessionTimer = theme.fg("dim", formatDuration(Date.now() - sessionStartedAt));
					const rightTop = [statusPill, modelLine, clock, sessionTimer].filter(Boolean).join(" ");

					const ctxFull = badge(
						theme,
						"ctx",
						`${meter(theme, contextPercent, contextTone)} ${percentLabel(contextPercent)} ${formatMaybeTokens(contextTokens)}/${formatTokens(contextWindow)}`,
						contextTone,
					);
					const ctxCompact = badge(
						theme,
						"ctx",
						`${percentLabel(contextPercent)} ${formatMaybeTokens(contextTokens)}/${formatTokens(contextWindow)}`,
						contextTone,
					);
					const ctxTiny = badge(
						theme,
						"ctx",
						`${formatMaybeTokens(contextTokens)}/${formatTokens(contextWindow)}`,
						contextTone,
					);

					const totalTokens = stats.input + stats.output;
					const tokFull = badge(
						theme,
						"tok",
						`${formatTokens(totalTokens)} ↑${formatTokens(stats.input)} ↓${formatTokens(stats.output)}`,
						"accent",
					);
					const tokCompact = badge(theme, "tok", formatTokens(totalTokens), "accent");
					const costBadge = badge(theme, "cost", formatCost(stats.cost), "accent");

					const metricsByMode: MetricsByMode = {
						full: { ctx: ctxFull, tok: tokFull, cost: costBadge },
						compact: { ctx: ctxCompact, tok: tokCompact, cost: costBadge },
						minimal: { ctx: ctxTiny, tok: tokCompact, cost: costBadge },
					};
					const metricsLine = resolveMetricsLine(theme, width, prefs, metricsByMode);

					const lines = [alignLine(theme, leftTop, rightTop, width), metricsLine];

					if (hintUntil > Date.now() && hintText) {
						lines.push(truncateToWidth(theme.fg("dim", hintText), width, theme.fg("dim", "…")));
					}

					const extensionStatuses = Array.from(footerData.getExtensionStatuses().entries())
						.sort(([a], [b]) => a.localeCompare(b))
						.map(([, text]) => sanitize(text))
						.filter(Boolean);
					if (extensionStatuses.length > 0) {
						lines.push(
							truncateToWidth(
								extensionStatuses.join(theme.fg("borderMuted", " • ")),
								width,
								theme.fg("dim", "…"),
							),
						);
					}

					return lines;
				},
			};
		});
	}

	pi.on("session_start", async (_event, ctx) => {
		prefs = restorePrefs(ctx);
		busy = false;
		sessionStartedAt = restoreSessionStartedAt(ctx);
		applyFooter(ctx);
	});

	pi.on("agent_start", async (_event, _ctx) => {
		busy = true;
		requestRender?.();
	});

	pi.on("agent_end", async (_event, _ctx) => {
		busy = false;
		requestRender?.();
	});

	pi.on("model_select", async (_event, _ctx) => {
		requestRender?.();
	});

	pi.registerShortcut("ctrl+shift+v", {
		description: "Cycle Vercel chrome density",
		handler: async (ctx) => {
			setViewMode(ctx, cycleValue(VIEW_MODES, prefs.viewMode));
		},
	});

	pi.registerShortcut("alt+shift+v", {
		description: "Cycle Vercel chrome metric focus",
		handler: async (ctx) => {
			setFocus(ctx, cycleValue(METRIC_FOCUS_VALUES, prefs.focus));
		},
	});

	pi.registerCommand("vercel-ui", {
		description: "Toggle or customize the Vercel/Shadcn footer chrome",
		getArgumentCompletions: (prefix) => {
			const options = [
				"toggle",
				"on",
				"off",
				"status",
				"help",
				...VIEW_MODES.map((mode) => `mode ${mode}`),
				...METRIC_FOCUS_VALUES.map((focus) => `focus ${focus}`),
			];
			const trimmed = prefix.trim().toLowerCase();
			return options
				.filter((option) => option.startsWith(trimmed))
				.map((option) => ({ value: option, label: option }));
		},
		handler: async (args, ctx) => {
			const parts = (args || "toggle")
				.trim()
				.toLowerCase()
				.split(/\s+/)
				.filter(Boolean);
			const [command, value] = parts;

			if (!command || command === "toggle") {
				setEnabled(ctx, !prefs.enabled);
				return;
			}

			if (command === "on" || command === "off") {
				setEnabled(ctx, command === "on");
				return;
			}

			if (command === "status" || command === "help") {
				showHint(buildHintText(prefs));
				ctx.ui.notify(
					`Chrome ${prefs.enabled ? "on" : "off"} • view:${prefs.viewMode} • focus:${prefs.focus}`,
					"info",
				);
				return;
			}

			if (command === "mode") {
				const mode = normalizeViewMode(value);
				if (!mode) {
					ctx.ui.notify(`Unknown mode "${value || ""}". Use: ${VIEW_MODES.join(", ")}`, "error");
					return;
				}
				setViewMode(ctx, mode);
				return;
			}

			if (command === "focus") {
				const focus = normalizeMetricFocus(value);
				if (!focus) {
					ctx.ui.notify(
						`Unknown focus "${value || ""}". Use: ${METRIC_FOCUS_VALUES.join(", ")}`,
						"error",
					);
					return;
				}
				setFocus(ctx, focus);
				return;
			}

			const directMode = normalizeViewMode(command);
			if (directMode) {
				setViewMode(ctx, directMode);
				return;
			}

			const directFocus = normalizeMetricFocus(command);
			if (directFocus) {
				setFocus(ctx, directFocus);
				return;
			}

			ctx.ui.notify(
				'Usage: /vercel-ui [toggle|on|off|status|mode <auto|full|compact|minimal>|focus <all|ctx|tok|cost>]',
				"warning",
			);
		},
	});
}

function restorePrefs(ctx: ExtensionContext): ChromePrefs {
	let restored: ChromePrefs = { ...DEFAULT_PREFS };

	for (const entry of ctx.sessionManager.getEntries()) {
		if (entry.type !== "custom" || entry.customType !== CHROME_STATE_ENTRY || !entry.data) continue;
		const data = entry.data as Partial<ChromePrefs>;
		restored = {
			enabled: typeof data.enabled === "boolean" ? data.enabled : restored.enabled,
			viewMode: normalizeViewMode(data.viewMode) ?? restored.viewMode,
			focus: normalizeMetricFocus(data.focus) ?? restored.focus,
		};
	}

	return restored;
}

function restoreSessionStartedAt(ctx: ExtensionContext): number {
	for (const entry of ctx.sessionManager.getEntries()) {
		const timestamp = toTimestampMs(entry.timestamp);
		if (timestamp !== null) return timestamp;
	}
	return Date.now();
}

function toTimestampMs(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string") {
		const parsed = Date.parse(value);
		if (!Number.isNaN(parsed)) return parsed;
	}
	return null;
}

function buildHintText(prefs: ChromePrefs): string {
	return `chrome:${prefs.enabled ? "on" : "off"} • view:${prefs.viewMode} • focus:${prefs.focus} • ctrl+shift+v view • alt+shift+v focus`;
}

function normalizeViewMode(value: unknown): ViewMode | null {
	return typeof value === "string" && VIEW_MODES.includes(value as ViewMode) ? (value as ViewMode) : null;
}

function normalizeMetricFocus(value: unknown): MetricFocus | null {
	return typeof value === "string" && METRIC_FOCUS_VALUES.includes(value as MetricFocus)
		? (value as MetricFocus)
		: null;
}

function cycleValue<T>(values: readonly T[], current: T): T {
	const index = values.indexOf(current);
	if (index === -1) return values[0]!;
	return values[(index + 1) % values.length]!;
}

function collectStats(ctx: ExtensionContext): { input: number; output: number; cost: number } {
	let input = 0;
	let output = 0;
	let cost = 0;

	for (const entry of ctx.sessionManager.getEntries()) {
		if (entry.type !== "message" || entry.message.role !== "assistant") continue;
		const message = entry.message as AssistantMessage;
		input += message.usage.input || 0;
		output += message.usage.output || 0;
		cost += message.usage.cost?.total || 0;
	}

	return { input, output, cost };
}

function compactPath(cwd: string): string {
	const home = process.env.HOME || process.env.USERPROFILE;
	if (home && cwd.startsWith(home)) return `~${cwd.slice(home.length)}`;
	return cwd;
}

function sanitize(text: string): string {
	return text.replace(/[\r\n\t]/g, " ").replace(/ +/g, " ").trim();
}

function percentLabel(percent: number | null): string {
	return percent === null ? "?" : `${percent.toFixed(1)}%`;
}

function formatMaybeTokens(count: number | null): string {
	return count === null ? "?" : formatTokens(count);
}

function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	if (count < 10000000) return `${(count / 1000000).toFixed(1)}M`;
	return `${Math.round(count / 1000000)}M`;
}

function formatCost(cost: number): string {
	return `$${cost.toFixed(cost < 1 ? 3 : 2)}`;
}

function formatMemory(bytes: number): string {
	const gb = bytes / 1024 / 1024 / 1024;
	if (gb >= 10) return `${gb.toFixed(0)}g`;
	return `${gb.toFixed(1)}g`;
}

function formatMaybeMemory(bytes: number | null): string {
	return bytes === null ? "?" : formatMemory(bytes);
}

function formatClock(date: Date): string {
	return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

function formatDuration(ms: number): string {
	const totalMinutes = Math.max(0, Math.floor(ms / 60_000));
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	if (hours >= 24) {
		const days = Math.floor(hours / 24);
		const remHours = hours % 24;
		return `${days}d ${remHours}h`;
	}
	if (hours > 0) return `${hours}h ${minutes}m`;
	return `${minutes}m`;
}

function getInitialMemorySample(): MemorySample {
	const totalBytes = os.totalmem();
	if (process.platform === "darwin") {
		return { totalBytes, usedBytes: null, percent: null };
	}
	return getFallbackMemorySample();
}

async function readMemorySample(): Promise<MemorySample> {
	if (process.platform !== "darwin") return getFallbackMemorySample();

	const totalBytes = os.totalmem();
	try {
		const { stdout } = await execFileAsync("memory_pressure", { encoding: "utf8", timeout: 2000 });
		const match = stdout.match(/System-wide memory free percentage:\s+(\d+(?:\.\d+)?)%/i);
		if (match) {
			const freePercent = Number(match[1]);
			if (!Number.isNaN(freePercent)) {
				const usedPercent = Math.max(0, Math.min(100, 100 - freePercent));
				return {
					totalBytes,
					usedBytes: (totalBytes * usedPercent) / 100,
					percent: usedPercent,
				};
			}
		}
	} catch {
		// Fall back to os.freemem() on platforms or setups where memory_pressure is unavailable.
	}

	return getFallbackMemorySample();
}

function getFallbackMemorySample(): MemorySample {
	const totalBytes = os.totalmem();
	const usedBytes = totalBytes - os.freemem();
	return {
		totalBytes,
		usedBytes,
		percent: totalBytes > 0 ? (usedBytes / totalBytes) * 100 : null,
	};
}

function captureCpuSnapshot(): CpuSnapshot {
	let idle = 0;
	let total = 0;
	for (const cpu of os.cpus()) {
		idle += cpu.times.idle;
		total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
	}
	return { idle, total };
}

function readCpuSample(previous: CpuSnapshot, next: CpuSnapshot): CpuSample {
	const idleDelta = next.idle - previous.idle;
	const totalDelta = next.total - previous.total;
	if (totalDelta <= 0) return { percent: null };
	const percent = Math.max(0, Math.min(100, 100 - (idleDelta / totalDelta) * 100));
	return { percent };
}

function getInitialGitSample(): GitSample {
	return { available: false, dirty: false, staged: 0, modified: 0, untracked: 0, conflicts: 0 };
}

async function readGitSample(cwd: string): Promise<GitSample> {
	try {
		const { stdout } = await execFileAsync(
			"git",
			["status", "--porcelain", "--branch"],
			{ cwd, encoding: "utf8", timeout: 2000 },
		);
		return parseGitStatus(stdout);
	} catch {
		return getInitialGitSample();
	}
}

function parseGitStatus(stdout: string): GitSample {
	let staged = 0;
	let modified = 0;
	let untracked = 0;
	let conflicts = 0;

	for (const line of stdout.split(/\r?\n/)) {
		if (!line || line.startsWith("##")) continue;
		const x = line[0] ?? " ";
		const y = line[1] ?? " ";
		if (x === "?" && y === "?") {
			untracked++;
			continue;
		}
		if (x !== " ") staged++;
		if (y !== " ") modified++;
		if (x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D")) conflicts++;
	}

	const dirty = staged + modified + untracked + conflicts > 0;
	return { available: true, dirty, staged, modified, untracked, conflicts };
}

function toneFromPercent(percent: number | null): MetricTone {
	if (percent === null) return "muted";
	if (percent >= 90) return "error";
	if (percent >= 75) return "warning";
	if (percent >= 45) return "accent";
	return "success";
}

function meter(theme: Theme, percent: number | null, tone: MetricTone, size = 6): string {
	if (percent === null) return theme.fg("borderMuted", "·".repeat(size));
	const filled = Math.max(0, Math.min(size, Math.round((percent / 100) * size)));
	return theme.fg(tone, "▰".repeat(filled)) + theme.fg("borderMuted", "▱".repeat(size - filled));
}

function badge(theme: Theme, label: string, value: string, tone: MetricTone): string {
	return (
		theme.fg("borderMuted", "[") +
		theme.fg("dim", label) +
		" " +
		theme.fg(tone, value) +
		theme.fg("borderMuted", "]")
	);
}

function renderStatusPill(theme: Theme, busy: boolean, frame: number, tone: MetricTone): string {
	if (busy) {
		const glyph = BUSY_FRAMES[frame % BUSY_FRAMES.length]!;
		return theme.bg("toolPendingBg", theme.fg(tone, ` busy ${glyph} `));
	}
	const glyph = IDLE_FRAMES[frame % IDLE_FRAMES.length]!;
	return theme.bg("selectedBg", theme.fg("success", ` idle ${glyph} `));
}

function renderGitPill(theme: Theme, sample: GitSample): string {
	if (!sample.available) return "";
	if (!sample.dirty) return theme.bg("selectedBg", theme.fg("success", " git clean "));

	const parts: string[] = [];
	if (sample.staged > 0) parts.push(`+${sample.staged}`);
	if (sample.modified > 0) parts.push(`~${sample.modified}`);
	if (sample.untracked > 0) parts.push(`?${sample.untracked}`);
	if (sample.conflicts > 0) parts.push(`!${sample.conflicts}`);
	const summary = parts.join(" ");
	return theme.bg("toolPendingBg", theme.fg("warning", ` git ${summary || "dirty"} `));
}

function resolveMetricsLine(theme: Theme, width: number, prefs: ChromePrefs, metricsByMode: MetricsByMode): string {
	const separator = theme.fg("borderMuted", " • ");
	const joinMetrics = (mode: RenderMode, keys: readonly MetricKey[]) => keys.map((key) => metricsByMode[mode][key]).join(separator);

	if (prefs.focus !== "all") {
		const mode = prefs.viewMode === "auto" ? "compact" : prefs.viewMode;
		return truncateToWidth(joinMetrics(mode, [prefs.focus]), width, theme.fg("dim", "…"));
	}

	if (prefs.viewMode !== "auto") {
		return truncateToWidth(joinMetrics(prefs.viewMode, METRIC_KEYS), width, theme.fg("dim", "…"));
	}

	const variants = [
		joinMetrics("full", ["ctx", "tok", "cost"]),
		joinMetrics("compact", ["ctx", "tok", "cost"]),
		joinMetrics("minimal", ["ctx", "tok", "cost"]),
		joinMetrics("minimal", ["ctx", "tok"]),
		joinMetrics("minimal", ["ctx"]),
	];
	return variants.find((line) => visibleWidth(line) <= width) ?? truncateToWidth(variants[variants.length - 1]!, width, theme.fg("dim", "…"));
}

function alignLine(theme: Theme, left: string, right: string, width: number): string {
	const rightWidth = visibleWidth(right);
	if (rightWidth >= width) return truncateToWidth(right, width, theme.fg("dim", "…"));

	const leftWidth = visibleWidth(left);
	if (leftWidth + 1 + rightWidth <= width) {
		return left + " ".repeat(width - leftWidth - rightWidth) + right;
	}

	const availableLeft = Math.max(1, width - rightWidth - 1);
	const truncatedLeft = truncateToWidth(left, availableLeft, theme.fg("dim", "…"));
	return truncatedLeft + " ".repeat(Math.max(1, width - visibleWidth(truncatedLeft) - rightWidth)) + right;
}
