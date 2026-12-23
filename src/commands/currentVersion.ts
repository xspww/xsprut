import {
  ChatInputCommandInteraction,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import { ROBLOX_CHANNELS } from "../lib/constants";
import { getRobloxVersion } from "../lib/robloxVersion";
import { requireAdmin } from "../lib/guards";

export const data = new SlashCommandBuilder()
  .setName("ver")
  .setDescription("🔍 ตรวจสอบเวอร์ชัน Roblox ปัจจุบัน")
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .addStringOption((option) =>
    option
      .setName("roblox_channel")
      .setDescription("🎮 ช่อง Roblox ที่ต้องการตรวจสอบ (ค่าเริ่มต้น: LIVE)")
      .setRequired(false)
      .addChoices(
        ...ROBLOX_CHANNELS.map((channel) => ({
          name: channel,
          value: channel,
        })),
      ),
  );

export async function execute(interaction: ChatInputCommandInteraction) {
  if (!(await requireAdmin(interaction))) return;

  const channel = interaction.options.getString("roblox_channel") || "LIVE";
  // Cached (30s) + WEAO fallback for LIVE — previously a direct fetch with
  // neither, so every /ver hit Roblox and LIVE outages always errored.
  const version = await getRobloxVersion(channel);

  if (version) {
    return interaction.reply({
      content: `Current version of \`${channel}\` is \`${version}\``,
      flags: MessageFlags.Ephemeral,
    });
  }
  return interaction.reply({
    content: "❌ Could not fetch version info right now, please try again later",
    flags: MessageFlags.Ephemeral,
  });
}
