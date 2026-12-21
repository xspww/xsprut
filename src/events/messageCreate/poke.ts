import {
  ChannelType,
  PermissionFlagsBits,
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

const POKE_REPLIES = {
  invokerNotInVoice: "❌ คุณต้องอยู่ในช่องเสียงก่อนใช้ `?poke`",
  targetNotInVoice: "❌ ไม่พบผู้ใช้ที่กล่าวถึง หรือผู้ใช้นั้นไม่ได้อยู่ในช่องเสียง",
  noPermission: "❌ บอทไม่มีสิทธิ์ `Move Members`",
  noOtherChannel: "❌ ไม่มีช่องเสียงอื่นให้ย้าย",
  busy: "⏳ กำลังป่วนผู้ใช้นี้อยู่ รอให้เสร็จก่อน",
  failed: "❌ ย้ายช่องไม่สำเร็จ แต่พยายามพากลับช่องเดิมแล้ว",
  restoreFailed: "❌ ป่วนครบแล้ว แต่พากลับช่องเดิมไม่สำเร็จ (ผู้ใช้อาจออกจากห้องเสียงไปแล้ว)",
} as const;

/** `?poke @user <n>`: bounce a member between voice channels and put them back. */
export async function handlePokeCommand(message: Message, args: PokeArgs): Promise<void> {
  const remaining = checkCooldown(`poke:${message.author.id}`, config.COMMAND_COOLDOWN_MS);
  if (remaining > 0) {
    await message.reply(`⏳ รออีก ${formatCooldown(remaining)} ก่อนใช้ \`?poke\` อีกครั้ง`);
    return;
  }

  const guild = message.guild;
  if (!guild) return;
  if (!message.member?.voice.channelId) {
    await message.reply(POKE_REPLIES.invokerNotInVoice);
    return;
  }

  const target = await findVoiceMember(guild, args.targetId);
  // Captured before any further await: the target's voice state can change meanwhile.
  const originChannelId = target?.voice.channelId;
  if (!target || !originChannelId) {
    await message.reply(POKE_REPLIES.targetNotInVoice);
    return;
  }

  if (!guild.members.me?.permissions.has(PermissionFlagsBits.MoveMembers)) {
    await message.reply(POKE_REPLIES.noPermission);
    return;
  }

  const plan = planPokeSequence(originChannelId, pokeChannelIds(guild), args.times);
  if (!plan) {
    await message.reply(POKE_REPLIES.noOtherChannel);
    return;
  }

  // Check-and-add after every await above: only one invoker wins the target.
  if (!acquirePokeLease(guild.id, target.id)) {
    await message.reply(POKE_REPLIES.busy);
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

  await message.reply(
    moveFailed
      ? POKE_REPLIES.failed
      : restored
        ? `✅ ป่วน ${target.displayName} ครบ ${plan.length} ครั้ง แล้วกลับช่องเดิม`
        : POKE_REPLIES.restoreFailed,
  );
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
