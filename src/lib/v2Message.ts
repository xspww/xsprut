import {
  ComponentType,
  MessageFlags,
  TextDisplayBuilder,
  type Message,
  type MessageCreateOptions,
  type TextBasedChannel,
} from "discord.js";

/**
 * Shared helpers for Components v2 messages (alerts, executor status, ...).
 *
 * v2 messages cannot use the legacy `content` field, so custom content must be
 * injected as a TextDisplay above the other components. These helpers centralize
 * the placeholder interpolation + injection so every caller does it the same way.
 */

/** Discord counts all TextDisplay content in a v2 message against one 4,000-character budget. */
export const V2_TEXT_BUDGET = 4_000;

/** Discord accepts at most 40 components in one message, nesting included. */
export const V2_MAX_COMPONENTS = 40;

/** Discord accepts at most 10 top-level components (containers) in one message. */
export const V2_MAX_TOP_LEVEL_COMPONENTS = 10;

/**
 * Count every component node at every nesting level. Works with component
 * arrays, discord.js builders (`.components` / `.accessory` / `.data`) and raw
 * JSON, mirroring `countV2TextChars`.
 */
export function countV2Components(components: unknown): number {
  if (Array.isArray(components)) {
    return components.reduce<number>((sum, component) => sum + countV2Components(component), 0);
  }
  if (!components || typeof components !== "object") return 0;

  const node = components as Record<string, unknown>;
  const data =
    node.data && typeof node.data === "object" && !Array.isArray(node.data)
      ? (node.data as Record<string, unknown>)
      : undefined;
  const self = data ?? node;
  const children = Array.isArray(node.components)
    ? node.components
    : data && Array.isArray(data.components)
      ? data.components
      : [];
  const accessory = node.accessory ?? data?.accessory;
  const ownCount = self.type === undefined ? 0 : 1;
  return ownCount + countV2Components(children) + countV2Components(accessory);
}

/**
 * Count the characters Discord charges against the v2 text budget. Works with
 * component arrays, discord.js builders (`.components` / `.data`) and raw JSON.
 */
export function countV2TextChars(components: unknown): number {
  if (Array.isArray(components)) {
    return components.reduce<number>((sum, component) => sum + countV2TextChars(component), 0);
  }
  if (!components || typeof components !== "object") return 0;

  const node = components as Record<string, unknown>;
  const data =
    node.data && typeof node.data === "object" && !Array.isArray(node.data)
      ? (node.data as Record<string, unknown>)
      : undefined;
  const self = data ?? node;
  const ownContent =
    typeof self.content === "string" &&
    (self.type === undefined || self.type === ComponentType.TextDisplay)
      ? self.content.length
      : 0;
  const children = Array.isArray(node.components)
    ? node.components
    : data && Array.isArray(data.components)
      ? data.components
      : [];
  return ownContent + countV2TextChars(children);
}

/** Trim injected custom content to the room left by the other text displays. */
export function fitCustomContentToBudget(
  components: unknown,
  customContent: string | null | undefined,
): string | undefined {
  if (!customContent) return undefined;
  const content = customContent.trim();
  if (!content) return undefined;

  const room = V2_TEXT_BUDGET - countV2TextChars(components);
  if (room <= 0) return undefined;
  if (content.length <= room) return content;
  if (room === 1) return "…";
  return `${content.slice(0, room - 1).trimEnd()}…`;
}

/** Tokens that can be interpolated into custom content on a Components v2 message. */
export type V2ContentTokens = {
  hash?: string;
  channel?: string;
  version?: string;
  date?: string;
  changelog?: string;
};

/**
 * Replace {hash}/{channel}/{version}/{date}/{changelog} tokens in custom content.
 * Returns undefined when the input is missing or empty after interpolation.
 */
export function interpolateV2Content(
  content: string | null | undefined,
  tokens: V2ContentTokens,
): string | undefined {
  if (!content) return undefined;
  const result = content
    .replace(/\{hash\}/g, () => tokens.hash ?? "")
    .replace(/\{channel\}/g, () => tokens.channel ?? "")
    .replace(/\{version\}/g, () => tokens.version ?? "")
    .replace(/\{date\}/g, () => tokens.date ?? "")
    .replace(/\{changelog\}/g, () => tokens.changelog ?? "")
    .trim();
  return result === "" ? undefined : result;
}

/**
 * Send a Components v2 message to a channel. When `customContent` is set, it is
 * injected as a TextDisplay above the given components. Returns the sent
 * message, or null when the channel cannot be used for sending.
 *
 * Errors from the API are NOT caught here — callers own their try/catch so they
 * keep error context (channel deleted, permissions, etc.).
 */
export async function sendV2Message(
  channel: TextBasedChannel,
  components: NonNullable<MessageCreateOptions["components"]>,
  customContent?: string,
  options?: {
    allowedMentions?: MessageCreateOptions["allowedMentions"];
    files?: MessageCreateOptions["files"];
  },
): Promise<Message | null> {
  if (!channel.isSendable()) return null;

  const payload: MessageCreateOptions = {
    components,
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: options?.allowedMentions ?? { parse: [] },
    ...(options?.files ? { files: options.files } : {}),
  };

  const fittedContent = fitCustomContentToBudget(components, customContent);
  if (fittedContent) {
    payload.components = [new TextDisplayBuilder().setContent(fittedContent), ...components];
  }

  return channel.send(payload);
}
