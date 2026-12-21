import { ContainerBuilder, TextDisplayBuilder } from "discord.js";

export type PrefixCommandDoc = {
  usage: string;
  description: string;
};

/** Render the `?` command registry as one Components v2 container. */
export function buildCommandListContainer(docs: readonly PrefixCommandDoc[]): ContainerBuilder {
  const lines = docs.map((doc) => `\`${doc.usage}\` ${doc.description}`);
  return new ContainerBuilder()
    .setAccentColor(0x5865f2)
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent("## 📜 คำสั่งทั้งหมด"),
      new TextDisplayBuilder().setContent(lines.join("\n")),
    );
}
