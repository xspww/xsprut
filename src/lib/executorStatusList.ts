import { ContainerBuilder, SeparatorBuilder, TextDisplayBuilder } from "discord.js";
import { fitCustomContentToBudget } from "./v2Message";

export type ExecutorStatusRow = {
  title?: string;
  version?: string;
  updateStatus?: boolean;
  platform?: string;
  extype?: string;
};

const EXCLUDED_TITLES = new Set(["xeno", "solara"]);

export function filterWindowsExecutors(
  rows: readonly ExecutorStatusRow[],
): ExecutorStatusRow[] {
  return rows
    .filter((row) => {
      const title = row.title?.trim();
      if (!title) return false;
      if (row.platform?.trim().toLowerCase() !== "windows") return false;
      if (EXCLUDED_TITLES.has(title.toLowerCase())) return false;
      return row.extype?.trim().toLowerCase() !== "wexternal";
    })
    .sort((a, b) =>
      (a.title ?? "").trim().toLowerCase().localeCompare((b.title ?? "").trim().toLowerCase()),
    );
}

function buildBody(rows: readonly ExecutorStatusRow[]): string {
  if (rows.length === 0) return "No Windows executors are available.";
  return rows
    .map((row) => {
      const version = row.version?.trim() || "N/A";
      const status = row.updateStatus ? "🟢 Working" : "🔴 Patched";
      return `**${row.title?.trim()}** — \`${version}\` — ${status}`;
    })
    .join("\n");
}

function renderContainer(body: string, robloxVersion?: string | null): ContainerBuilder {
  const version = robloxVersion?.trim() || "N/A";
  const container = new ContainerBuilder().setAccentColor(0x808080);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent("## WEAO Executor Status\n-# Windows only."),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  if (body) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
    container.addSeparatorComponents(new SeparatorBuilder());
  }
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# Roblox Version: \`${version}\``),
  );
  return container;
}

export function buildExecutorStatusContainer(
  rows: readonly ExecutorStatusRow[],
  options: { robloxVersion?: string | null } = {},
): ContainerBuilder {
  const body =
    fitCustomContentToBudget(renderContainer("", options.robloxVersion), buildBody(rows)) ?? "";
  return renderContainer(body, options.robloxVersion);
}
