// CREATE TABLE / INDEX statements for a fresh database. Kept apart from
// db.ts (connection + statement cache) and dbMigrations.ts (upgrades for
// databases created by older versions) so each file has one job.
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS alerts (
    channelId TEXT NOT NULL,
    guildId TEXT NOT NULL,
    robloxChannel TEXT NOT NULL,
    customContent TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT 1,
    
    PRIMARY KEY (channelId, robloxChannel)
);

CREATE TABLE IF NOT EXISTS knownVersions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    hash TEXT NOT NULL,
    robloxChannel TEXT NOT NULL,
    released BOOLEAN NOT NULL DEFAULT 0,
    detectedAt INTEGER NOT NULL,
    UNIQUE(hash, robloxChannel)
);

CREATE TABLE IF NOT EXISTS channelState (
    robloxChannel TEXT PRIMARY KEY,
    currentVersion TEXT NOT NULL,
    previousVersion TEXT,
    version TEXT
);

CREATE TABLE IF NOT EXISTS executorAlerts (
    guildId TEXT NOT NULL,
    channelId TEXT NOT NULL,
    executorName TEXT NOT NULL,
    displayName TEXT NOT NULL,
    customContent TEXT NOT NULL DEFAULT '',
    enabled BOOLEAN NOT NULL DEFAULT 1,

    PRIMARY KEY (guildId, channelId, executorName)
);

CREATE TABLE IF NOT EXISTS executorLastState (
    title TEXT PRIMARY KEY,
    version TEXT,
    status TEXT,
    lastAlertedVersion TEXT,
    updatedAt INTEGER
);

CREATE TABLE IF NOT EXISTS executorChatStatusChannels (
    guildId TEXT NOT NULL,
    categoryId TEXT NOT NULL,
    executorName TEXT NOT NULL,
    displayName TEXT NOT NULL,
    channelId TEXT,
    enabled BOOLEAN NOT NULL DEFAULT 1,
    updatedAt INTEGER,

    PRIMARY KEY (guildId, executorName)
);

CREATE TABLE IF NOT EXISTS executorEmbedStatusChannels (
    guildId TEXT NOT NULL,
    channelId TEXT NOT NULL,
    executorName TEXT NOT NULL,
    displayName TEXT NOT NULL,
    customContent TEXT NOT NULL DEFAULT '',
    intervalMs INTEGER NOT NULL DEFAULT 60000,
    enabled BOOLEAN NOT NULL DEFAULT 1,
    updatedAt INTEGER,

    PRIMARY KEY (guildId, channelId, executorName)
);

-- One Embed Status feed (all enabled cards of a Discord channel) owns an
-- ordered list of messages: slot 0 is the primary message, extra slots hold
-- the cards that did not fit in it.
CREATE TABLE IF NOT EXISTS executorEmbedStatusMessages (
    guildId TEXT NOT NULL,
    channelId TEXT NOT NULL,
    slot INTEGER NOT NULL DEFAULT 0,
    messageId TEXT,
    updatedAt INTEGER,

    PRIMARY KEY (guildId, channelId, slot)
);

CREATE TABLE IF NOT EXISTS botChatChannels (
    guildId TEXT PRIMARY KEY,
    categoryId TEXT,
    channelId TEXT,
    mode TEXT NOT NULL DEFAULT 'roblox-version',
    displayName TEXT NOT NULL DEFAULT 'Bot Online',
    robloxChannel TEXT NOT NULL DEFAULT 'LIVE',
    enabled BOOLEAN NOT NULL DEFAULT 1,
    updatedAt INTEGER
);

CREATE TABLE IF NOT EXISTS memberJoinAlerts (
    guildId TEXT PRIMARY KEY,
    channelId TEXT NOT NULL,
    customMessage TEXT NOT NULL DEFAULT '',
    enabled BOOLEAN NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS botStatus (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    activityText TEXT NOT NULL,
    streamUrl TEXT NOT NULL,
    customStatus TEXT NOT NULL DEFAULT '',
    enabled BOOLEAN NOT NULL DEFAULT 1
);

-- Rotating bot presence: one row per status message. The bot shows each
-- message for its own intervalMs, then cycles to the next one.
CREATE TABLE IF NOT EXISTS botStatusMessages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    activityText TEXT NOT NULL,
    streamUrl TEXT NOT NULL,
    customStatus TEXT NOT NULL DEFAULT '',
    intervalMs INTEGER NOT NULL DEFAULT 60000,
    activityType TEXT NOT NULL DEFAULT 'streaming',
    enabled BOOLEAN NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS protectedRooms (
    guildId TEXT NOT NULL,
    channelId TEXT NOT NULL,
    actionType TEXT NOT NULL DEFAULT 'ban',
    timeoutDuration INTEGER DEFAULT 3600000,
    noticeMessageId TEXT,
    actionCount INTEGER NOT NULL DEFAULT 0,
    imageUrl TEXT,
    createdAt INTEGER NOT NULL,
    PRIMARY KEY (guildId, channelId)
);

CREATE TABLE IF NOT EXISTS messageLog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guildId TEXT,
    channelId TEXT NOT NULL,
    userId TEXT NOT NULL,
    messageId TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    UNIQUE(messageId)
);


CREATE TABLE IF NOT EXISTS verificationConfig (
    guildId TEXT PRIMARY KEY,
    channelId TEXT NOT NULL,
    verifiedRoleId TEXT NOT NULL,
    unverifiedRoleId TEXT,
    embedTitle TEXT NOT NULL DEFAULT 'Verify yourself',
    embedDescription TEXT NOT NULL DEFAULT 'Click the button below and solve the short captcha to unlock the server.',
    successMessage TEXT NOT NULL DEFAULT 'You''re verified. Welcome to {server}!',
    imageUrl TEXT,
    verificationMode TEXT NOT NULL DEFAULT 'captcha',
    enabled BOOLEAN NOT NULL DEFAULT 1,
    createdAt INTEGER NOT NULL,
    panelMessageId TEXT
);
-- One verification code per temporary invite (see ?inv). The plaintext code
-- is never stored: only its SHA-256 hash, so a leaked data.db cannot be used to
-- verify. Codes are guild-scoped, expire with the invite, and are single-use.
CREATE TABLE IF NOT EXISTS inviteVerificationCodes (
    codeHash TEXT PRIMARY KEY,
    guildId TEXT NOT NULL,
    channelId TEXT NOT NULL,
    inviterId TEXT NOT NULL,
    inviteCode TEXT NOT NULL UNIQUE,
    createdAt INTEGER NOT NULL,
    expiresAt INTEGER NOT NULL,
    usedBy TEXT,
    usedAt INTEGER
);

CREATE INDEX IF NOT EXISTS idx_inviteVerificationCodes_expiry
ON inviteVerificationCodes (expiresAt);

CREATE TABLE IF NOT EXISTS allowedBots (
    guildId TEXT NOT NULL,
    botId TEXT NOT NULL,
    addedBy TEXT NOT NULL,
    addedAt INTEGER NOT NULL,
    PRIMARY KEY (guildId, botId)
);

CREATE INDEX IF NOT EXISTS idx_knownVersions_robloxChannel
ON knownVersions (robloxChannel);

CREATE INDEX IF NOT EXISTS idx_messageLog_userId_timestamp
ON messageLog (userId, timestamp);
`;
