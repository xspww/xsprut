import {
  MessageFlags,
  PermissionFlagsBits,
  type InteractionReplyOptions,
} from "discord.js";

/**
 * Entry guards shared by slash commands.
 *
 * Each returns true when the command may proceed. On failure it replies
 * ephemerally with the denied message (commands historically worded this
 * differently, so the message is a parameter) and returns false:
 *
 *   if (!(await requireAdmin(interaction))) return;
 *   if (!(await requireGuild(interaction))) return;
 */
type GuardableInteraction = {
  memberPermissions?: { has: (permission: bigint) => boolean } | null;
  guildId: string | null;
  channelId?: string | null;
  reply: (options: InteractionReplyOptions) => Promise<unknown>;
};

export async function requireAdmin(
  interaction: GuardableInteraction,
  deniedMessage: string = "❌ Administrator permission required",
): Promise<boolean> {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply({ content: deniedMessage, flags: MessageFlags.Ephemeral });
    return false;
  }
  return true;
}

export async function requireGuild(
  interaction: GuardableInteraction,
  deniedMessage: string = "❌ This command can only be used in a server",
  options?: { requireChannel?: boolean },
): Promise<boolean> {
  const missingGuild = !interaction.guildId;
  const missingChannel = options?.requireChannel && !interaction.channelId;
  if (missingGuild || missingChannel) {
    await interaction.reply({ content: deniedMessage, flags: MessageFlags.Ephemeral });
    return false;
  }
  return true;
}
