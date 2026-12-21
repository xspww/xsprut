import {
  ChannelType,
  ContainerBuilder,
  MessageFlags,
  PermissionFlagsBits,
  TextDisplayBuilder,
  type Guild,
  type GuildMember,
  type Message,
} from "discord.js";
import config from "../../lib/config";
import logger from "../../lib/logger";
import { checkCooldown, formatCooldown } from "../../lib/cooldown";

/** Gap between two forced voice moves, to stay clear of Discord's rate limits. */
const POKE_MOVE_DELAY_MS = 750;
const POKE_MAX_TIMES = 10;

export type PokeArgs = { targetId: string; times: number };

const POKE_PATTERN = /^\?poke\s+<@!?(\d+)>\s+(\d+)$/i;
const POKE_REASON = "?poke command";

/**
 * Parse `?poke <@id> <n>`. `mentionedUserId` is Discord's own resolution of the
 * mention, so the target survives any formatting quirk of the raw content.
 * Returns null for any other shape or n outside 1-10.
 */
export function parsePokeArgs(content: string, mentionedUserId: string | null): PokeArgs | null {
  if (!mentionedUserId) return null;
  // Invisible format characters (zero-width space, word joiner, ...) can ride
  // along with a pasted mention and break an otherwise exact match.
  const match = content.replace(/\p{Cf}/gu, "").trim().match(POKE_PATTERN);
  if (!match || match[1] !== mentionedUserId) return null;
  const times = Number.parseInt(match[2], 10);
  if (times < 1 || times > POKE_MAX_TIMES) return null;
  return { targetId: mentionedUserId, times };
}

/**
 * Pick `times` channel ids for the moves, never repeating the channel the
 * member is in at that moment. Returns null when a step has no alternative.
 * The RNG is injected so tests are deterministic.
 */
export function planPokeSequence(
  originChannelId: string,
  channelIds: readonly string[],
  times: number,
  random: () => number = Math.random,
): string[] | null {
  const candidates = [...new Set(channelIds)];
  const plan: string[] = [];
  let current = originChannelId;
  for (let step = 0; step < times; step++) {
    const alternatives = candidates.filter((id) => id !== current);
    if (alternatives.length === 0) return null;
    const index = Math.min(alternatives.length - 1, Math.floor(random() * alternatives.length));
    current = alternatives[index];
    plan.push(current);
  }
  return plan;
}

/** Active pokes keyed `${guildId}:${targetId}`, so two invokers never drive one member. */
const activePokeLeases = new Set<string>();

function pokeLeaseKey(guildId: string, targetId: string): string {
  return `${guildId}:${targetId}`;
}

/** Claim a target. The synchronous check-and-add is atomic in Node's event loop. */
export function acquirePokeLease(guildId: string, targetId: string): boolean {
  const key = pokeLeaseKey(guildId, targetId);
  if (activePokeLeases.has(key)) return false;
  activePokeLeases.add(key);
  return true;
}

export function releasePokeLease(guildId: string, targetId: string): void {
  activePokeLeases.delete(pokeLeaseKey(guildId, targetId));
}

const ERROR_COLOR = 0xef4444;
const SUCCESS_COLOR = 0x22c55e;
const BUSY_COLOR = 0xf59e0b;

const POKE_REPLIES = {
  invokerNotInVoice: "❌ Join a voice channel first.",
  targetNotInVoice: "❌ That user is not in a voice channel.",
  noPermission: "❌ Missing `Move Members` permission.",
  noOtherChannel: "❌ No other voice channel to move to.",
  busy: "⏳ This user is already being poked. Try again later.",
  failed: "❌ Move failed. Tried to return the user to the original channel.",
  restoreFailed: "❌ Moves finished, but the user could not be returned to the original channel.",
} as const;

/** Short Components v2 reply, in the same shape as `?inv`. */
export async function sendPokeReply(
  message: Message,
  text: string,
  color = ERROR_COLOR,
): Promise<void> {
  const container = new ContainerBuilder()
    .setAccentColor(color)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  await message.reply({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] },
  });
}

/** `?poke @user <n>`: bounce a member between voice channels and put them back. */
export async function handlePokeCommand(message: Message, args: PokeArgs): Promise<void> {
  const remaining = checkCooldown(`poke:${message.author.id}`, config.COMMAND_COOLDOWN_MS);
  if (remaining > 0) {
      await sendPokeReply(
        message,
        `⏳ Wait ${formatCooldown(remaining)} before using \`?poke\` again.`,
        BUSY_COLOR,
      );
    return;
  }

  const guild = message.guild;
  if (!guild) return;
  // Fetch when the member is not cached: the invoker must really be in voice.
  const invoker =
    message.member ?? (await guild.members.fetch(message.author.id).catch(() => null));
  if (!invoker?.voice.channelId) {
    await sendPokeReply(message, POKE_REPLIES.invokerNotInVoice);
    return;
  }

  const target = await findVoiceMember(guild, args.targetId);
  // Captured before any further await: the target's voice state can change meanwhile.
  const originChannelId = target?.voice.channelId;
  if (!target || !originChannelId) {
    await sendPokeReply(message, POKE_REPLIES.targetNotInVoice);
    return;
  }

  const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  if (!me?.permissions.has(PermissionFlagsBits.MoveMembers)) {
    await sendPokeReply(message, POKE_REPLIES.noPermission);
    return;
  }

  const plan = planPokeSequence(originChannelId, pokeChannelIds(guild), args.times);
  if (!plan) {
    await sendPokeReply(message, POKE_REPLIES.noOtherChannel);
    return;
  }

  // Check-and-add after every await above: only one invoker wins the target.
  if (!acquirePokeLease(guild.id, target.id)) {
    await sendPokeReply(message, POKE_REPLIES.busy, BUSY_COLOR);
    return;
  }

  await executePokeMoves(message, target, originChannelId, plan);
}

async function findVoiceMember(guild: Guild, memberId: string): Promise<GuildMember | null> {
  const cached = guild.members.cache.get(memberId);
  if (cached) return cached;
  return guild.members.fetch(memberId).catch(() => null);
}

/** Every non-AFK voice channel id, origin included so a 2-channel guild still works. */
function pokeChannelIds(guild: Guild): string[] {
  return [...guild.channels.cache.values()]
    .filter((channel) => channel.type === ChannelType.GuildVoice && channel.id !== guild.afkChannelId)
    .map((channel) => channel.id);
}

async function executePokeMoves(
  message: Message,
  target: GuildMember,
  originChannelId: string,
  plan: readonly string[],
): Promise<void> {
  const guildId = message.guildId!;
  let moveFailed = false;
  let restored = false;
  try {
    for (const channelId of plan) {
      await target.voice.setChannel(channelId, POKE_REASON);
      await delay(POKE_MOVE_DELAY_MS);
    }
  } catch (error) {
    moveFailed = true;
    logger.error("[POKE] Failed to move the target:", error);
  } finally {
    // Runs even when a move throws, so no error path leaves the target elsewhere.
    restored = await restoreOriginChannel(target, originChannelId);
    releasePokeLease(guildId, target.id);
  }

  const text = moveFailed
    ? POKE_REPLIES.failed
    : restored
      ? `✅ Poked ${target.displayName} ${plan.length} times and returned.`
      : POKE_REPLIES.restoreFailed;
  await sendPokeReply(message, text, moveFailed || !restored ? ERROR_COLOR : SUCCESS_COLOR);
}

async function restoreOriginChannel(member: GuildMember, originChannelId: string): Promise<boolean> {
  try {
    await member.voice.setChannel(originChannelId, `${POKE_REASON}: restore`);
    return true;
  } catch (error) {
    // The member may have left voice or the guild while being poked.
    logger.error("[POKE] Failed to restore the target's channel:", error);
    return false;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
