import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SeparatorBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  type Channel,
  type Client,
  type Guild,
  type InteractionReplyOptions,
  type InteractionUpdateOptions,
  type ModalSubmitInteraction,
  type TextBasedChannel,
} from "discord.js";
import logger from "../logger";

/** Helpers shared by the panel's builders and its three handlers. */

// ─── Permission helper ──────────────────────────────────────────────────────
export function isAdmin(interaction: { memberPermissions?: { has: (p: bigint) => boolean } | null }): boolean {
  return interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ?? false;
}

export function deny(interaction: {
  reply: (opts: InteractionReplyOptions) => Promise<unknown>;
}): Promise<unknown> {
  return interaction.reply({ content: "❌ ต้องเป็น Administrator ถึงใช้ได้", flags: MessageFlags.Ephemeral });
}

/** True when the bot can view and post in a channel of this guild. */
export function canSendInChannel(
  channel: Channel | null | undefined,
  guild: Guild | null | undefined,
): boolean {
  const botMember = guild?.members.me;
  if (!channel || !botMember || !("permissionsFor" in channel)) return false;
  const permissions = channel.permissionsFor(botMember);
  return (
    !!permissions?.has(PermissionFlagsBits.ViewChannel) &&
    !!permissions?.has(PermissionFlagsBits.SendMessages)
  );
}

/**
 * A channel the panel can post in and delete messages from.
 *
 * Discord returns a bare `Channel` for a fetched id; the panel only ever
 * touches text-based channels that own a message manager.
 */
export type PanelMessageChannel = Extract<TextBasedChannel, { messages: unknown }>;

/**
 * Narrow a fetched channel to one the panel can work with.
 *
 * Returns null for a channel that is gone, is not text-based, or has no
 * message manager (a voice channel, for example).
 */
function panelChannel(channel: Channel | null | undefined): PanelMessageChannel | null {
  if (!channel || !channel.isTextBased() || !("messages" in channel)) return null;
  return channel;
}

/**
 * Fetch a channel by id and narrow it to a panel-usable one.
 * Returns null when the fetch fails or the channel cannot hold messages.
 */
export async function fetchPanelChannel(
  client: Client,
  channelId: string,
): Promise<PanelMessageChannel | null> {
  const fetched = await client.channels.fetch(channelId).catch(() => null);
  return panelChannel(fetched);
}

/** Delete a message, ignoring failures (already gone, missing permission, …). */
export async function deleteMessageQuietly(
  channel: PanelMessageChannel | null,
  messageId: string | null | undefined,
): Promise<void> {
  if (!channel || !messageId) return;
  try {
    await channel.messages.delete(messageId);
  } catch {
    /* ignore */
  }
}

/** Repaint the panel message behind a button/select interaction. */
export async function updatePanel(
  interaction: { update: (options: InteractionUpdateOptions) => Promise<unknown> },
  container: ContainerBuilder,
): Promise<void> {
  await interaction.update({ components: [container], flags: MessageFlags.IsComponentsV2 });
}

/** One text-input row for a panel modal. */
export function textInputRow(options: {
  customId: string;
  label: string;
  required: boolean;
  maxLength?: number;
  value?: string;
  style?: TextInputStyle;
}): ActionRowBuilder<TextInputBuilder> {
  const input = new TextInputBuilder()
    .setCustomId(options.customId)
    .setLabel(options.label)
    .setStyle(options.style ?? TextInputStyle.Short)
    .setRequired(options.required);
  if (options.maxLength !== undefined) input.setMaxLength(options.maxLength);
  if (options.value !== undefined) input.setValue(options.value);
  return new ActionRowBuilder<TextInputBuilder>().addComponents(input);
}

/** The protected-room row the panel reads and writes. */
export type ProtectedRoomRow = {
  actionType: "ban" | "timeout";
  timeoutDuration: number;
  actionCount: number;
  noticeMessageId: string | null;
  imageUrl: string | null;
};

/** A red confirmation card with confirm/cancel buttons. */
export function buildConfirmPanel(options: {
  title: string;
  body: string;
  confirmCustomId: string;
  cancelCustomId: string;
}) {
  const container = new ContainerBuilder().setAccentColor(0xef4444);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(options.title),
    new TextDisplayBuilder().setContent(options.body),
  );
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(options.confirmCustomId).setLabel("✅ ยืนยัน").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(options.cancelCustomId).setLabel("❌ ยกเลิก").setStyle(ButtonStyle.Secondary),
    ),
  );
  return container;
}

/** Repaint the panel message behind a modal. Best-effort: failures log instead of hiding. */
export async function editPanelMessage(
  interaction: ModalSubmitInteraction,
  components: ContainerBuilder[],
): Promise<void> {
  try {
    if (interaction.message) {
      await interaction.message.edit({ components, flags: MessageFlags.IsComponentsV2 });
    }
  } catch (error) {
    logger.warn("[PANEL] failed to repaint panel message behind modal:", error);
  }
}
