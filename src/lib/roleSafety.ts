// Values verified against discord.js PermissionFlagsBits.
// Administrator 1n<<3, ManageChannels 1n<<4, ManageGuild 1n<<5, KickMembers 1n<<1, BanMembers 1n<<2, ModerateMembers 1n<<40, ManageRoles 1n<<28, MentionEveryone 1n<<17
export const DANGEROUS_ROLE_PERMISSIONS: ReadonlySet<bigint> = new Set([
  1n << 3n,
  1n << 5n,
  1n << 28n,
  1n << 4n,
  1n << 2n,
  1n << 1n,
  1n << 40n,
  1n << 17n,
]);

export type VerifiedRoleInput = {
  id: string;
  guildId: string;
  managed?: boolean | null;
  permissions: bigint | string;
  position?: number;
};

export function verifiedRoleRejection(
  role: VerifiedRoleInput,
  botHighestPosition?: number,
): string | null {
  if (role.id === role.guildId) {
    return "Cannot use @everyone as the verified role";
  }
  if (role.managed === true) {
    return "Cannot use a managed role as the verified role";
  }
  let permissions: bigint;
  try {
    permissions = typeof role.permissions === "string" ? BigInt(role.permissions || "0") : role.permissions;
  } catch {
    return "Cannot read this role permissions";
  }
  for (const bit of DANGEROUS_ROLE_PERMISSIONS) {
    if ((permissions & bit) !== 0n) {
      return "Cannot use a role with dangerous permissions as the verified role";
    }
  }
  if (
    role.position !== undefined &&
    botHighestPosition !== undefined &&
    role.position >= botHighestPosition
  ) {
    return "Cannot use a role at or above the bot highest role";
  }
  return null;
}
