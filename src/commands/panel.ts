import { ChatInputCommandInteraction, SlashCommandBuilder, PermissionFlagsBits, MessageFlags } from "discord.js";
import { buildMainMenu } from "../lib/panel";
import { requireAdmin, requireGuild } from "../lib/guards";

export const data = new SlashCommandBuilder()
  .setName("panel")
  .setDescription("🎛️ เปิด Server Configuration Panel")
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

export async function execute(interaction: ChatInputCommandInteraction) {
  if (
    !(await requireAdmin(interaction, "❌ ต้องเป็น Administrator ถึงใช้ได้"))
  ) {
    return;
  }
  if (!(await requireGuild(interaction, "❌ ใช้ได้เฉพาะใน server"))) return;
  const container = buildMainMenu();
  return interaction.reply({
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
  });
}