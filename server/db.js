const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DB_PATH = path.join(__dirname, '..', 'data', 'woschat.db');
fs.mkdirSync(path.join(__dirname, '..', 'data'), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Create tables
const tables = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    display_name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    avatar TEXT DEFAULT '/uploads/avatars/default.png',
    bio TEXT DEFAULT '',
    is_online INTEGER DEFAULT 0,
    last_seen TEXT DEFAULT (datetime('now')),
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    reset_token TEXT,
    reset_token_expires TEXT
  )`,

  `CREATE TABLE IF NOT EXISTS privacy_settings (
    user_id TEXT PRIMARY KEY,
    who_can_message TEXT DEFAULT 'everyone',
    who_can_friend_request TEXT DEFAULT 'everyone',
    story_visibility TEXT DEFAULT 'friends',
    show_online_status INTEGER DEFAULT 1,
    show_last_seen INTEGER DEFAULT 1,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS friend_requests (
    id TEXT PRIMARY KEY,
    sender_id TEXT NOT NULL,
    receiver_id TEXT NOT NULL,
    status TEXT DEFAULT 'pending',
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(sender_id, receiver_id)
  )`,

  `CREATE TABLE IF NOT EXISTS friendships (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    friend_id TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (friend_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(user_id, friend_id)
  )`,

  `CREATE TABLE IF NOT EXISTS blocks (
    id TEXT PRIMARY KEY,
    blocker_id TEXT NOT NULL,
    blocked_id TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (blocker_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (blocked_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(blocker_id, blocked_id)
  )`,

  `CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    type TEXT DEFAULT 'private',
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`,

  `CREATE TABLE IF NOT EXISTS conversation_participants (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    last_read_message_id TEXT,
    is_pinned INTEGER DEFAULT 0,
    is_muted INTEGER DEFAULT 0,
    is_archived INTEGER DEFAULT 0,
    joined_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(conversation_id, user_id)
  )`,

  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    content TEXT DEFAULT '',
    message_type TEXT DEFAULT 'text',
    image_url TEXT,
    reply_to_id TEXT,
    status TEXT DEFAULT 'sent',
    is_edited INTEGER DEFAULT 0,
    is_deleted_for_me INTEGER DEFAULT 0,
    is_deleted_for_everyone INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (reply_to_id) REFERENCES messages(id) ON DELETE SET NULL
  )`,

  `CREATE TABLE IF NOT EXISTS message_reactions (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    emoji TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(message_id, user_id, emoji)
  )`,

  `CREATE TABLE IF NOT EXISTS stories (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    image_url TEXT,
    caption TEXT DEFAULT '',
    visibility TEXT DEFAULT 'friends',
    expires_at TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS story_views (
    id TEXT PRIMARY KEY,
    story_id TEXT NOT NULL,
    viewer_id TEXT NOT NULL,
    viewed_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE CASCADE,
    FOREIGN KEY (viewer_id) REFERENCES users(id) ON DELETE CASCADE,
    UNIQUE(story_id, viewer_id)
  )`,

  `CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT DEFAULT '',
    data TEXT DEFAULT '{}',
    is_read INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  )`,

  `CREATE TABLE IF NOT EXISTS reports (
    id TEXT PRIMARY KEY,
    reporter_id TEXT NOT NULL,
    reported_id TEXT,
    content_type TEXT NOT NULL,
    content_id TEXT,
    reason TEXT NOT NULL,
    description TEXT DEFAULT '',
    status TEXT DEFAULT 'pending',
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (reporter_id) REFERENCES users(id) ON DELETE CASCADE
  )`
];

tables.forEach(sql => db.exec(sql));

// Create indexes
const indexes = [
  'CREATE INDEX IF NOT EXISTS idx_users_username ON users(username)',
  'CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)',
  'CREATE INDEX IF NOT EXISTS idx_users_online ON users(is_online)',
  'CREATE INDEX IF NOT EXISTS idx_friend_requests_sender ON friend_requests(sender_id)',
  'CREATE INDEX IF NOT EXISTS idx_friend_requests_receiver ON friend_requests(receiver_id)',
  'CREATE INDEX IF NOT EXISTS idx_friend_requests_status ON friend_requests(status)',
  'CREATE INDEX IF NOT EXISTS idx_friendships_user ON friendships(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_friendships_friend ON friendships(friend_id)',
  'CREATE INDEX IF NOT EXISTS idx_blocks_blocker ON blocks(blocker_id)',
  'CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON blocks(blocked_id)',
  'CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id)',
  'CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages(sender_id)',
  'CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at)',
  'CREATE INDEX IF NOT EXISTS idx_conversation_participants_user ON conversation_participants(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_conversation_participants_conv ON conversation_participants(conversation_id)',
  'CREATE INDEX IF NOT EXISTS idx_message_reactions_message ON message_reactions(message_id)',
  'CREATE INDEX IF NOT EXISTS idx_stories_user ON stories(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_stories_expires ON stories(expires_at)',
  'CREATE INDEX IF NOT EXISTS idx_story_views_story ON story_views(story_id)',
  'CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id)',
  'CREATE INDEX IF NOT EXISTS idx_notifications_read ON notifications(is_read)',
  'CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status)'
];

indexes.forEach(sql => db.exec(sql));

// Create default avatar if not exists
const defaultAvatarPath = path.join(__dirname, '..', 'public', 'uploads', 'avatars', 'default.png');
if (!fs.existsSync(defaultAvatarPath)) {
  // We'll create a simple SVG-based placeholder
  const svgContent = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200">
    <rect width="200" height="200" fill="#2a2a3e"/>
    <circle cx="100" cy="75" r="40" fill="#6c63ff" opacity="0.6"/>
    <ellipse cx="100" cy="170" rx="65" ry="45" fill="#6c63ff" opacity="0.6"/>
  </svg>`;
  fs.writeFileSync(defaultAvatarPath.replace('.png', '.svg'), svgContent);
  // Update default avatar path in DB
  // Actually just use the SVG
}

module.exports = db;