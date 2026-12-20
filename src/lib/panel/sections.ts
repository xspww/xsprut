import type { Client, ContainerBuilder } from "discord.js";
import { buildProtectPanel, buildStatusPanel, buildVerifyPanel } from "./builders";
import { buildAlertsPanel } from "./sections/alerts";
import { buildExecutorPanel } from "./sections/executor";
import { buildJoinPanel } from "./sections/join";
import { buildConfigPanel } from "./sections/config";
import { buildCleanupPanel } from "./sections/cleanup";

/** The panel's eight sections, keyed by their menu and refresh customIds. */

export type PanelContext = {
  guildId: string;
  channelId: string | null;
  client: Client;
};

export type PanelSection = {
  id: string;
  menuCustomId: string;
  refreshCustomId: string;
  title: string;
  build: (ctx: PanelContext) => ContainerBuilder | Promise<ContainerBuilder>;
};

export const PANEL_SECTIONS: PanelSection[] = [
  {
    id: "verify",
    menuCustomId: "panel:verify",
    refreshCustomId: "panel:refresh:verify",
    title: "🔐 Verification",
    build: (ctx) => buildVerifyPanel(ctx.guildId),
  },
  {
    id: "protect",
    menuCustomId: "panel:protect",
    refreshCustomId: "panel:refresh:protect",
    title: "🔒 Protected Room",
    build: (ctx) => buildProtectPanel(ctx.guildId, ctx.channelId),
  },
  {
    id: "alerts",
    menuCustomId: "panel:alerts",
    refreshCustomId: "panel:refresh:alerts",
    title: "📡 Roblox Alerts",
    build: (ctx) => buildAlertsPanel(ctx.guildId, ctx),
  },
  {
    id: "executor",
    menuCustomId: "panel:executor",
    refreshCustomId: "panel:refresh:executor",
    title: "🤖 Executor Status",
    build: (ctx) => buildExecutorPanel(ctx.guildId, ctx),
  },
  {
    id: "join",
    menuCustomId: "panel:join",
    refreshCustomId: "panel:refresh:join",
    title: "👋 Join Alert",
    build: (ctx) => buildJoinPanel(ctx.guildId, ctx),
  },
  {
    id: "config",
    menuCustomId: "panel:config",
    refreshCustomId: "panel:refresh:config",
    title: "⚙️ General Config",
    build: (ctx) => buildConfigPanel(ctx.guildId, ctx),
  },
  {
    id: "status",
    menuCustomId: "panel:status",
    refreshCustomId: "panel:refresh:status",
    title: "📊 Status",
    build: (ctx) => buildStatusPanel(ctx.guildId),
  },
  {
    id: "cleanup",
    menuCustomId: "panel:cleanup",
    refreshCustomId: "panel:refresh:cleanup",
    title: "🧹 Cleanup",
    build: (ctx) => buildCleanupPanel(ctx),
  },
];

export function findPanelSection(customId: string): PanelSection | null {
  return PANEL_SECTIONS.find((section) => section.menuCustomId === customId) ?? null;
}

export function findPanelSectionByRefresh(customId: string): PanelSection | null {
  return PANEL_SECTIONS.find((section) => section.refreshCustomId === customId) ?? null;
}
