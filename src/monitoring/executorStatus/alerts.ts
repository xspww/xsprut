import db from "../../lib/db";
import { client } from "../../lib/client";
import logger from "../../lib/logger";
import {
  CHANGELOG_FENCE_OVERHEAD,
  fetchWeaoChangelogForVersion,
  formatChangelogForAlert,
  truncateChangelog,
  type WeaoChangelogEntry,
} from "../../lib/weaoChangelogs";
import {
  countV2TextChars,
  fitCustomContentToBudget,
  interpolateV2Content,
  sendV2Message,
  V2_TEXT_BUDGET,
} from "../../lib/v2Message";
import { errorCode } from "../../lib/errorMessage";
import { getExecutorAlerts, invalidateExecutorAlerts } from "../../lib/dbCache";
import {
  ContainerBuilder,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} from "discord.js";
import {
  formatLastBanwave,
  normalizeName,
  resolveExecutorRobloxVersion,
  type WeaoExploit,
} from "./weao";
// ─── Executor Update Alert ─────────────────────────────────────────────────

/**
 * Build the Components v2 container for an executor update alert.
 * Mirrors the legacy embed: green accent, title/description, version info,
 * date, detection info, changelog (when available) and footer. When a logo URL
 * is available it is shown as the executor's thumbnail (Section accessory, right side).
 */
export function createExecutorUpdateContainer(opts: {
  displayName: string;
  verDisplay: string;
  robloxVersion: string;
  banwaveText?: string | null;
  nowUnix: number;
  logoUrl?: string | null;
  changelogText?: string | null;
}): ContainerBuilder {
  const headerText = new TextDisplayBuilder().setContent(
    `### An exploit update has been detected!\n\n**${opts.displayName}** has been updated for **Windows**!`,
  );

  // Detection info row is optional — only shown when the executor was caught
  // in a banwave (WEAO's detectionReason mentions "Last banwave: <date>").
  const banwaveRow = opts.banwaveText ? `\n**Last banwave:** \`${opts.banwaveText}\`` : "";

  const detailsText = new TextDisplayBuilder().setContent(
    `**New Version:** \`${opts.verDisplay}\`\n` +
      `**Roblox Version:** \`${opts.robloxVersion}\`\n` +
      `**Date:** <t:${opts.nowUnix}:F>` +
      banwaveRow,
  );

  const footerText = new TextDisplayBuilder().setContent("-# Powered by WEAO");

  const container = new ContainerBuilder().setAccentColor(0x22c55e);

  if (opts.logoUrl) {
    // Header + details in a Section with the executor's logo as thumbnail.
    container.addSectionComponents(
      new SectionBuilder()
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(opts.logoUrl))
        .addTextDisplayComponents(headerText, detailsText),
    );
  } else {
    container.addTextDisplayComponents(headerText, detailsText);
  }

  container.addSeparatorComponents(new SeparatorBuilder());

  // Changelog is optional: exploits without a tracked changelog (or a failed
  // fetch) keep the original card layout.
  if (opts.changelogText) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(opts.changelogText));
    container.addSeparatorComponents(new SeparatorBuilder());
  }

  return container.addTextDisplayComponents(footerText);
}

/**
 * Render one executor alert against the shared v2 text budget. The changelog is
 * placed either in the custom content's {changelog} token or in the card's
 * fenced block, never in both.
 */
export function buildExecutorAlertMessage(opts: {
  displayName: string;
  verDisplay: string;
  robloxVersion: string;
  banwaveText?: string | null;
  nowUnix: number;
  logoUrl?: string | null;
  customContent?: string;
  changelogEntry: WeaoChangelogEntry | null;
}): { container: ContainerBuilder; customContent?: string } {
  const cardProps = {
    displayName: opts.displayName,
    verDisplay: opts.verDisplay,
    robloxVersion: opts.robloxVersion,
    banwaveText: opts.banwaveText,
    nowUnix: opts.nowUnix,
    logoUrl: opts.logoUrl,
  };
  const tokens = {
    hash: opts.verDisplay,
    channel: opts.robloxVersion,
    version: opts.verDisplay,
    date: `<t:${opts.nowUnix}:F>`,
  };

  const custom = opts.customContent;
  const usesToken = typeof custom === "string" && custom.includes("{changelog}");
  const tokenCount = usesToken && custom ? custom.split("{changelog}").length - 1 : 1;
  const literalChars = usesToken && custom
    ? custom.replace(/\{changelog\}/g, "").length
    : (custom?.length ?? 0);

  const cardWithoutChangelog = createExecutorUpdateContainer({
    ...cardProps,
    changelogText: null,
  });
  const baseContent = interpolateV2Content(custom, { ...tokens, changelog: "" });
  const room = V2_TEXT_BUDGET - countV2TextChars([cardWithoutChangelog]) - literalChars;
  const changelogText =
    typeof opts.changelogEntry?.changelog === "string" ? opts.changelogEntry.changelog.trim() : "";
  const perChangelog = Math.floor(
    (room - (usesToken ? 0 : CHANGELOG_FENCE_OVERHEAD)) / tokenCount,
  );
  const changelog = changelogText && perChangelog > 0
    ? truncateChangelog(changelogText, perChangelog)
    : "";

  if (!changelog) {
    return {
      container: cardWithoutChangelog,
      customContent: fitCustomContentToBudget(cardWithoutChangelog, baseContent),
    };
  }
  if (usesToken) {
    return {
      container: cardWithoutChangelog,
      customContent: fitCustomContentToBudget(
        cardWithoutChangelog,
        interpolateV2Content(custom, { ...tokens, changelog }),
      ),
    };
  }
  const card = createExecutorUpdateContainer({
    ...cardProps,
    changelogText: formatChangelogForAlert({ changelog }, perChangelog),
  });
  return {
    container: card,
    customContent: fitCustomContentToBudget(card, baseContent),
  };
}

export async function sendExecutorUpdateAlert(
  exploit: WeaoExploit,
  robloxVersion: string,
  targetExecutorName?: string,
  guildId?: string, // optional: restrict alerts to a specific guild (used by /test)
) {
  const searchName = normalizeName(targetExecutorName || exploit.title || "");
  if (!searchName) return;

  // Served from the DB cache (invalidated by /ex track add|remove|edit).
  const alertChannels = getExecutorAlerts(searchName, guildId);
  if (alertChannels.length === 0) return;

  // One fetch for all channels of this alert (cached for 5 min). A missing or
  // failed changelog never blocks the update alert itself.
  const changelogEntry = await fetchWeaoChangelogForVersion(exploit.trackerId, exploit.version);

  const nowUnix = Math.floor(Date.now() / 1000);
  const verDisplay = exploit.version?.trim() || "N/A";
  const banwaveText = formatLastBanwave(exploit.detectionReason);
  const resolvedRobloxVersion = resolveExecutorRobloxVersion(exploit, robloxVersion);

  for (const alert of alertChannels) {
    await sendExecutorAlertToChannel(alert, exploit, {
      robloxVersion: resolvedRobloxVersion,
      verDisplay,
      banwaveText,
      nowUnix,
      changelogEntry,
    });
  }
}

/** Send one executor-update card to one alert channel. */
async function sendExecutorAlertToChannel(
  alert: { channelId: string; displayName: string; customContent?: string },
  exploit: WeaoExploit,
  data: {
    robloxVersion: string;
    verDisplay: string;
    banwaveText: string | null;
    nowUnix: number;
    changelogEntry: WeaoChangelogEntry | null;
  },
) {
  const { channelId, displayName, customContent } = alert;
  const { robloxVersion, verDisplay, banwaveText, nowUnix, changelogEntry } = data;

  const { container, customContent: messageContent } = buildExecutorAlertMessage({
    displayName,
    verDisplay,
    robloxVersion,
    banwaveText,
    nowUnix,
    logoUrl: exploit.slug?.logo,
    customContent,
    changelogEntry,
  });

  try {
    const channel = await client.channels.fetch(channelId);
    if (channel?.isTextBased()) {
      const sent = await sendV2Message(channel, [container], messageContent, {
        allowedMentions: { parse: [] },
      });
      if (sent) {
        const guildName = "guild" in channel && channel.guild ? channel.guild.name : "Unknown guild";
        const channelName = "name" in channel ? `#${channel.name}` : channelId;
        logger.info(`Executor update [${displayName}] -> ${guildName} ${channelName}`);
      }
    }
  } catch (error) {
    if (errorCode(error) === 10003) {
      logger.warn(`Channel ${channelId} not found — removing from executorAlerts`);
      db.prepare(`DELETE FROM executorAlerts WHERE channelId = ?`).run(channelId);
      invalidateExecutorAlerts();
    } else {
      logger.error(`Failed to send executor alert to ${channelId}:`, error);
    }
  }
}

