import {
  ContainerBuilder,
  Message,
  MessageFlags,
  PermissionFlagsBits,
  SeparatorBuilder,
  TextChannel,
  TextDisplayBuilder,
} from "discord.js";
import config from "../../lib/config";
import logger from "../../lib/logger";
import { checkCooldown } from "../../lib/cooldown";
import { getVerificationConfig, createInviteVerificationCode, type VerificationConfig } from "../../lib/verifyManager";
import { ROBLOX_CHANNELS } from "../../lib/constants";
import { getRobloxVersion } from "../../lib/robloxVersion";
import { fetchExecutorData } from "../../monitoring/executorStatus";
import {
  buildExecutorStatusContainer,
  filterWindowsExecutors,
} from "../../lib/executorStatusList";
import { buildCommandListContainer, type PrefixCommandDoc } from "./commandList";
import { handlePokeCommand, parsePokeArgs, sendPokeReply } from "./poke";

const VER_PATTERN = /^\?ver(?:\s+(.+))?$/i;
const STATUS_PATTERN = /^\?status\s*$/i;
const INVITE_PATTERN = /^\?inv\s*$/i;
const POKE_PREFIX = /^\?poke\b/i;
const COMMAND_LIST_PATTERN = /^\?command\s*$/i;
const POKE_USAGE = "?poke @user 1-10";

type PrefixCommand = {
  usage: string;
  description: string;
  matches: (content: string) => boolean;
  run: (message: Message) => Promise<void>;
};

/**
 * The single source of truth for `?` commands: dispatch walks it in order and
 * `?command` renders the same list, so the two can never disagree.
 */
const PREFIX_COMMANDS: readonly PrefixCommand[] = [
  {
    usage: "?ver [LIVE|ZBeta]",
    description: "Show the current Roblox version of a channel.",
    matches: (content) => VER_PATTERN.test(content),
    run: runVerCommand,
  },
  {
    usage: "?status",
    description: "Show Windows executor status from WEAO.",
    matches: (content) => STATUS_PATTERN.test(content),
    run: runStatusCommand,
  },
  {
    usage: "?inv",
    description: "Create a one-use invite (30 min) with a verification code.",
    matches: (content) => INVITE_PATTERN.test(content),
    run: runInviteCommand,
  },
  {
    usage: POKE_USAGE,
    description: "Move a user between voice channels and return them.",
    matches: (content) => POKE_PREFIX.test(content),
    run: runPokeCommand,
  },
  {
    usage: "?command",
    description: "List all prefix commands.",
    matches: (content) => COMMAND_LIST_PATTERN.test(content),
    run: runCommandListCommand,
  },
];

/** Dispatch the first matching `?` command. */
export async function handlePrefixCommand(message: Message): Promise<void> {
  const command = PREFIX_COMMANDS.find((candidate) => candidate.matches(message.content));
  await command?.run(message);
}

/** `?ver [channel]` — show the current Roblox version. */
async function runVerCommand(message: Message): Promise<void> {
  const verMatch = message.content.match(VER_PATTERN);
  if (!verMatch) return;

  // Anti-spam: ?ver hits the Roblox API every time, so limit each user
  // to one call per cooldown window. Silently ignore repeats.
  if (checkCooldown(`ver:${message.author.id}`, config.COMMAND_COOLDOWN_MS) > 0) {
    return;
  }

  try {
    const wantedRaw = verMatch[1]?.trim() ?? "LIVE";
    const channel = (ROBLOX_CHANNELS as readonly string[]).find(
      (c) => c.toLowerCase() === wantedRaw.toLowerCase(),
    );
    if (!channel) {
      await message.reply(
        `❌ Unknown channel \`${wantedRaw}\`. Available: ${ROBLOX_CHANNELS.map((c) => `\`${c}\``).join(", ")}`,
      );
      return;
    }
    // Cached (30s) + WEAO fallback for LIVE — ?ver previously hit the
    // Roblox API on every call with no fallback.
    const version = await getRobloxVersion(channel);
    await message.reply(
      version
        ? `Current version of \`${channel}\` is \`${version}\``
        : "❌ Could not fetch version info right now, please try again later",
    );
  } catch (error) {
    logger.error("[VER] Failed to handle ?ver:", error);
  }
}

/** `?status` — list the Windows executors currently tracked by WEAO. */
async function runStatusCommand(message: Message): Promise<void> {
  if (checkCooldown(`status:${message.author.id}`, config.COMMAND_COOLDOWN_MS) > 0) {
    return;
  }

  try {
    const [exploits, robloxVersion] = await Promise.all([
      fetchExecutorData(),
      getRobloxVersion("LIVE"),
    ]);
    const rows = filterWindowsExecutors(exploits);
    await message.reply({
      components: [buildExecutorStatusContainer(rows, { robloxVersion })],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    logger.error("[STATUS] Failed to handle ?status:", error);
    await message.reply("❌ Could not fetch executor statuses right now, please try again later");
  }
}

/** `?poke @user <n>` - validate the argument shape, then let the poke module own it. */
async function runPokeCommand(message: Message): Promise<void> {
  const mentioned = message.mentions.users.first();
  const args = parsePokeArgs(message.content, mentioned?.id ?? null);
  if (args) {
    await handlePokeCommand(message, args);
    return;
  }

  if (!mentioned) {
    const hint = message.mentions.roles.size > 0 ? "Mention a user, not a role" : "Mention a user";
    await sendPokeReply(message, `❌ ${hint}. Usage: \`${POKE_USAGE}\``);
    return;
  }
  await sendPokeReply(message, `❌ The count must be 1-10. Usage: \`${POKE_USAGE}\``);
}

/** `?command` — render the registry above as one Components v2 message. */
async function runCommandListCommand(message: Message): Promise<void> {
  const docs: PrefixCommandDoc[] = PREFIX_COMMANDS.map(({ usage, description }) => ({
    usage,
    description,
  }));
  await message.reply({
    components: [buildCommandListContainer(docs)],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });
}

/**
 * `?inv` — create a temporary invite link for the current channel.
 *
 * The link expires after 30 minutes and works for only 1 use.
 */
async function runInviteCommand(message: Message): Promise<void> {
  // Anti-spam: one invite per user per cooldown window (same as ?ver).
  if (checkCooldown(`inv:${message.author.id}`, config.COMMAND_COOLDOWN_MS) > 0) {
    return;
  }

  try {
    // Read the verification config once: the invite and the code it carries
    // must agree on the mode, and the mode must not change between them.
    const verification = getVerificationConfig(message.guildId!);
    const denial = await checkInviteAllowed(message, verification);
    if (denial) {
      await message.reply(denial);
      return;
    }

    const invite = await (message.channel as TextChannel).createInvite({
      maxAge: 30 * 60, // Expire after 30 minutes (in seconds)
      maxUses: 1, // Maximum number of uses: 1
      // Discord reuses a matching invite by default. That invite may
      // already have a code (even a consumed one), which would make
      // createInviteVerificationCode throw. Force a fresh invite so the
      // new code is bound to a new invite.
      unique: true,
    });

    // In Code mode the link alone is not enough: the inviter must send
    // the single-use code too. If code creation fails, revoke the invite
    // so the new member cannot slip in unverified.
    let verificationCode: string | null = null;
    if (verification?.verificationMode === "code") {
      verificationCode = await createCodeForInvite(message, invite.code, invite);
    }

    const reply = await message.reply({
      components: [buildInviteContainer(invite.url, verificationCode)],
      flags: MessageFlags.IsComponentsV2,
    });
    scheduleInviteCleanup(reply, message);
  } catch (error) {
    logger.error("[INV] Failed to handle ?inv:", error);
    await message.reply("❌ Could not create an invite link, please try again later");
  }
}

/**
 * Check that the author may create an invite here.
 *
 * Returns the reply to send when they may not, or null when they may.
 */
async function checkInviteAllowed(
  message: Message,
  verification: VerificationConfig | null,
): Promise<string | null> {
  // Creating an invite needs Create Instant Invite IN THIS CHANNEL —
  // check the channel overwrite-resolved permissions, not the
  // guild-wide ones (they can differ per channel).
  const botMember = await message.guild!.members.fetchMe();
  const channelPerms = (message.channel as TextChannel).permissionsFor?.(botMember);
  if (!channelPerms?.has(PermissionFlagsBits.CreateInstantInvite)) {
    return "❌ The bot lacks the `Create Instant Invite` permission in this channel";
  }

  if (!verification) return null;

  // Only members who already passed verification (or admins/the owner)
  // may mint an invite. Otherwise an unverified member could generate
  // an invite/code for themselves and bypass the gate entirely.
  // Fetch instead of trusting the cache: a stale member object could
  // still list the verified role after staff removed it.
  const member =
    (await message.guild!.members.fetch(message.author.id).catch(() => null)) ??
    message.member;
  const canInvite =
    message.guild!.ownerId === message.author.id ||
    member?.permissions.has(PermissionFlagsBits.Administrator) === true ||
    member?.roles.cache.has(verification.verifiedRoleId) === true;

  return canInvite
    ? null
    : verification.verificationMode === "code"
      ? "❌ Only verified members can create an invite and verification code"
      : "❌ Only verified members can create an invite";
}

/**
 * Mint the single-use verification code for a fresh invite.
 *
 * Revokes the invite when the code cannot be created, so the new member
 * cannot slip in unverified.
 */
async function createCodeForInvite(
  message: Message,
  inviteCode: string,
  invite: { delete: (reason?: string) => Promise<unknown> },
): Promise<string> {
  try {
    const { code } = createInviteVerificationCode({
      guildId: message.guildId!,
      channelId: message.channelId,
      inviterId: message.author.id,
      inviteCode,
    });
    return code;
  } catch (codeError) {
    try {
      await invite.delete("Could not create a verification code");
    } catch {
      // Best-effort: the invite still expires on its own.
    }
    throw codeError;
  }
}

/** The Components v2 card that carries the invite link and the code. */
function buildInviteContainer(inviteUrl: string, verificationCode: string | null) {
  // Components v2 has no legacy `content` field, so the code can use
  // headings and stand out instead of being buried in a text line.
  const container = new ContainerBuilder().setAccentColor(0x22c55e);
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`**🔗 Invite link**\n${inviteUrl}`),
  );

  if (verificationCode) {
    container
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent("## 🔑 Verification code"),
        new TextDisplayBuilder().setContent(`# \`${verificationCode}\``),
      );
  }

  container
    .addSeparatorComponents(new SeparatorBuilder())
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `⏱️ Expires in **30 minutes** | **1 use**\n-# This message will be auto-deleted <t:${Math.floor((Date.now() + 30_000) / 1000)}:R>`,
      ),
    );

  return container;
}

/**
 * Auto-delete the reply AND the command message after 30s so the invite link
 * doesn't linger in chat. Deleting another user's message needs Manage
 * Messages — if that fails it's best-effort.
 */
function scheduleInviteCleanup(reply: { delete: () => Promise<unknown> }, message: Message) {
  const timer = setTimeout(async () => {
    try {
      await reply.delete();
    } catch {
      // Reply already gone — fine.
    }
    try {
      await message.delete();
    } catch {
      // Command message already gone, or bot lacks Manage Messages — fine.
    }
  }, 30_000);
  timer.unref?.();
}
