const express = require('express');
const db = require('./db');
const { v4: uuidv4 } = require('uuid');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { authMiddleware } = require('./auth');

const router = express.Router();

// ==================== FILE UPLOAD ====================
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = file.fieldname === 'avatar' ? 'avatars' : file.fieldname === 'story' ? 'stories' : file.fieldname === 'image' ? 'chat' : 'uploads';
    const fullPath = path.join(__dirname, '..', 'public', 'uploads', dir);
    fs.mkdirSync(fullPath, { recursive: true });
    cb(null, fullPath);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const allowedExts = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
    if (!allowedExts.includes(ext)) {
      return cb(new Error('Only image files are allowed'));
    }
    cb(null, `${uuidv4()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are allowed'), false);
    }
  }
});

// ==================== PROFILE ====================
router.get('/api/profile/:username', authMiddleware, (req, res) => {
  const { username } = req.params;
  const user = db.prepare(`
    SELECT u.id, u.username, u.display_name, u.avatar, u.bio, u.is_online, u.last_seen, u.created_at,
    (SELECT COUNT(*) FROM friendships WHERE user_id = u.id OR friend_id = u.id) as friend_count
    FROM users u WHERE u.username = ?
  `).get(username);

  if (!user) return res.status(404).json({ error: 'User not found' });

  // Check privacy for online/last_seen
  const privacy = db.prepare('SELECT show_online_status, show_last_seen FROM privacy_settings WHERE user_id = ?').get(user.id);
  if (!privacy?.show_online_status && req.user.id !== user.id) {
    user.is_online = 0;
  }
  if (!privacy?.show_last_seen && req.user.id !== user.id) {
    user.last_seen = null;
  }

  // Determine relationship
  let relationship = 'none';
  if (req.user.id === user.id) {
    relationship = 'self';
  } else {
    const friendship = db.prepare('SELECT id FROM friendships WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)').get(req.user.id, user.id, user.id, req.user.id);
    if (friendship) {
      relationship = 'friends';
    } else {
      const sentRequest = db.prepare('SELECT id, status FROM friend_requests WHERE sender_id = ? AND receiver_id = ?').get(req.user.id, user.id);
      const receivedRequest = db.prepare('SELECT id, status FROM friend_requests WHERE sender_id = ? AND receiver_id = ?').get(user.id, req.user.id);
      if (sentRequest) {
        relationship = sentRequest.status === 'pending' ? 'request_sent' : sentRequest.status;
      } else if (receivedRequest) {
        relationship = receivedRequest.status === 'pending' ? 'request_received' : receivedRequest.status;
      }
    }

    // Check blocks
    const blocked = db.prepare('SELECT id FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)').get(req.user.id, user.id, user.id, req.user.id);
    if (blocked) relationship = 'blocked';
  }

  res.json({ user, relationship });
});

router.put('/api/profile', authMiddleware, upload.single('avatar'), (req, res) => {
  const { displayName, bio, username } = req.body;
  const updates = [];
  const values = [];

  if (displayName && displayName.length > 0) {
    updates.push('display_name = ?');
    values.push(displayName);
  }
  if (bio !== undefined) {
    updates.push('bio = ?');
    values.push(bio.substring(0, 300));
  }
  if (username && /^[a-zA-Z0-9_]{3,}$/.test(username)) {
    const existing = db.prepare('SELECT id FROM users WHERE username = ? AND id != ?').get(username, req.user.id);
    if (existing) return res.status(400).json({ error: 'Username already taken' });
    updates.push('username = ?');
    values.push(username);
  }
  if (req.file) {
    const avatarUrl = `/uploads/avatars/${req.file.filename}`;
    updates.push('avatar = ?');
    values.push(avatarUrl);
  }

  if (updates.length === 0) return res.json({ message: 'No changes made' });

  updates.push('updated_at = datetime("now")');
  values.push(req.user.id);

  db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...values);

  const updated = db.prepare('SELECT id, username, display_name, avatar, bio FROM users WHERE id = ?').get(req.user.id);
  res.json({ message: 'Profile updated', user: updated });
});

// ==================== FRIENDS ====================
router.post('/api/friend-request', authMiddleware, (req, res) => {
  const { userId } = req.body;
  if (!userId) return res.status(400).json({ error: 'User ID required' });
  if (userId === req.user.id) return res.status(400).json({ error: 'You cannot send a friend request to yourself' });

  // Check blocks
  const blocked = db.prepare('SELECT id FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)').get(req.user.id, userId, userId, req.user.id);
  if (blocked) return res.status(400).json({ error: 'Cannot send friend request' });

  // Check privacy
  const privacy = db.prepare('SELECT who_can_friend_request FROM privacy_settings WHERE user_id = ?').get(userId);
  if (privacy?.who_can_friend_request === 'nobody') {
    return res.status(400).json({ error: 'This user does not accept friend requests' });
  }

  // Check existing
  const existing = db.prepare('SELECT id, status FROM friend_requests WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)').get(req.user.id, userId, userId, req.user.id);
  if (existing) {
    if (existing.status === 'pending') return res.status(400).json({ error: 'Friend request already exists' });
    if (existing.status === 'accepted') return res.status(400).json({ error: 'Already friends' });
  }

  const alreadyFriends = db.prepare('SELECT id FROM friendships WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)').get(req.user.id, userId, userId, req.user.id);
  if (alreadyFriends) return res.status(400).json({ error: 'Already friends' });

  const id = uuidv4();
  db.prepare('INSERT INTO friend_requests (id, sender_id, receiver_id) VALUES (?, ?, ?)').run(id, req.user.id, userId);

  // Create notification
  const notifId = uuidv4();
  const sender = db.prepare('SELECT username, display_name, avatar FROM users WHERE id = ?').get(req.user.id);
  db.prepare('INSERT INTO notifications (id, user_id, type, title, body, data) VALUES (?, ?, ?, ?, ?, ?)').run(
    notifId, userId, 'friend_request',
    'New Friend Request',
    `${sender.display_name} sent you a friend request`,
    JSON.stringify({ requestId: id, senderId: req.user.id, senderName: sender.display_name, senderAvatar: sender.avatar })
  );

  res.json({ message: 'Friend request sent', requestId: id });
});

router.put('/api/friend-request/:id', authMiddleware, (req, res) => {
  const { id } = req.params;
  const { action } = req.body; // accept, decline, cancel

  const request = db.prepare('SELECT * FROM friend_requests WHERE id = ?').get(id);
  if (!request) return res.status(404).json({ error: 'Request not found' });

  if (action === 'cancel' && request.sender_id !== req.user.id) {
    return res.status(403).json({ error: 'You can only cancel your own requests' });
  }
  if ((action === 'accept' || action === 'decline') && request.receiver_id !== req.user.id) {
    return res.status(403).json({ error: 'You can only respond to requests sent to you' });
  }

  const transaction = db.transaction(() => {
    if (action === 'accept') {
      db.prepare('UPDATE friend_requests SET status = ?, updated_at = datetime("now") WHERE id = ?').run('accepted', id);
      const fId1 = uuidv4();
      const fId2 = uuidv4();
      db.prepare('INSERT INTO friendships (id, user_id, friend_id) VALUES (?, ?, ?)').run(fId1, request.sender_id, request.receiver_id);
      db.prepare('INSERT INTO friendships (id, user_id, friend_id) VALUES (?, ?, ?)').run(fId2, request.receiver_id, request.sender_id);

      // Notify sender
      const notifId = uuidv4();
      const receiver = db.prepare('SELECT display_name FROM users WHERE id = ?').get(request.receiver_id);
      db.prepare('INSERT INTO notifications (id, user_id, type, title, body, data) VALUES (?, ?, ?, ?, ?, ?)').run(
        notifId, request.sender_id, 'friend_accepted',
        'Friend Request Accepted',
        `${receiver.display_name} accepted your friend request`,
        JSON.stringify({ friendId: request.receiver_id })
      );
    } else if (action === 'decline' || action === 'cancel') {
      db.prepare('DELETE FROM friend_requests WHERE id = ?').run(id);
    }
  });

  try {
    transaction();
    res.json({ message: action === 'accept' ? 'Friend request accepted' : action === 'decline' ? 'Friend request declined' : 'Friend request cancelled' });
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong' });
  }
});

router.delete('/api/friend/:userId', authMiddleware, (req, res) => {
  const { userId } = req.params;
  db.prepare('DELETE FROM friendships WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)').run(req.user.id, userId, userId, req.user.id);
  res.json({ message: 'Friend removed' });
});

router.get('/api/friends', authMiddleware, (req, res) => {
  const friends = db.prepare(`
    SELECT u.id, u.username, u.display_name, u.avatar, u.is_online, u.last_seen,
    (SELECT show_online_status FROM privacy_settings WHERE user_id = u.id) as show_online,
    (SELECT show_last_seen FROM privacy_settings WHERE user_id = u.id) as show_last_seen
    FROM users u
    JOIN friendships f ON (f.friend_id = u.id AND f.user_id = ?) OR (f.user_id = u.id AND f.friend_id = ?)
    WHERE u.id != ?
    ORDER BY u.is_online DESC, u.display_name ASC
  `).all(req.user.id, req.user.id, req.user.id);

  friends.forEach(f => {
    if (!f.show_online && f.id !== req.user.id) f.is_online = 0;
    if (!f.show_last_seen && f.id !== req.user.id) f.last_seen = null;
  });

  res.json({ friends });
});

router.get('/api/friend-requests', authMiddleware, (req, res) => {
  const received = db.prepare(`
    SELECT fr.id, fr.status, fr.created_at, u.id as sender_id, u.username, u.display_name, u.avatar
    FROM friend_requests fr
    JOIN users u ON u.id = fr.sender_id
    WHERE fr.receiver_id = ? AND fr.status = 'pending'
    ORDER BY fr.created_at DESC
  `).all(req.user.id);

  const sent = db.prepare(`
    SELECT fr.id, fr.status, fr.created_at, u.id as receiver_id, u.username, u.display_name, u.avatar
    FROM friend_requests fr
    JOIN users u ON u.id = fr.receiver_id
    WHERE fr.sender_id = ? AND fr.status = 'pending'
    ORDER BY fr.created_at DESC
  `).all(req.user.id);

  res.json({ received, sent });
});

// ==================== BLOCKS ====================
router.post('/api/block', authMiddleware, (req, res) => {
  const { userId } = req.body;
  if (!userId || userId === req.user.id) return res.status(400).json({ error: 'Invalid user' });

  const existing = db.prepare('SELECT id FROM blocks WHERE blocker_id = ? AND blocked_id = ?').get(req.user.id, userId);
  if (existing) return res.status(400).json({ error: 'Already blocked' });

  // Remove friendship
  db.prepare('DELETE FROM friendships WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)').run(req.user.id, userId, userId, req.user.id);
  // Remove pending friend requests
  db.prepare('DELETE FROM friend_requests WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)').run(req.user.id, userId, userId, req.user.id);

  const id = uuidv4();
  db.prepare('INSERT INTO blocks (id, blocker_id, blocked_id) VALUES (?, ?, ?)').run(id, req.user.id, userId);

  res.json({ message: 'User blocked' });
});

router.delete('/api/block/:userId', authMiddleware, (req, res) => {
  db.prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?').run(req.user.id, req.params.userId);
  res.json({ message: 'User unblocked' });
});

router.get('/api/blocked-users', authMiddleware, (req, res) => {
  const blocked = db.prepare(`
    SELECT u.id, u.username, u.display_name, u.avatar
    FROM blocks b
    JOIN users u ON u.id = b.blocked_id
    WHERE b.blocker_id = ?
  `).all(req.user.id);
  res.json({ blocked });
});

// ==================== REPORTS ====================
router.post('/api/report', authMiddleware, (req, res) => {
  const { reportedId, contentType, contentId, reason, description } = req.body;
  if (!contentType || !reason) return res.status(400).json({ error: 'Content type and reason are required' });

  const id = uuidv4();
  db.prepare('INSERT INTO reports (id, reporter_id, reported_id, content_type, content_id, reason, description) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    id, req.user.id, reportedId || null, contentType, contentId || null, reason, description || ''
  );

  res.json({ message: 'Report submitted. We will review it shortly.' });
});

// ==================== FILE UPLOAD (GENERIC) ====================
router.post('/api/upload', authMiddleware, upload.single('image'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Image required' });
  const imageUrl = `/uploads/chat/${req.file.filename}`;
  res.json({ url: imageUrl });
});

// ==================== CONVERSATIONS ====================
router.get('/api/conversations', authMiddleware, (req, res) => {
  const conversations = db.prepare(`
    SELECT c.id, c.updated_at,
    (SELECT u.id FROM conversation_participants cp2
     JOIN users u ON u.id = cp2.user_id
     WHERE cp2.conversation_id = c.id AND cp2.user_id != ?) as other_user_id,
    (SELECT u.username FROM conversation_participants cp2
     JOIN users u ON u.id = cp2.user_id
     WHERE cp2.conversation_id = c.id AND cp2.user_id != ?) as other_username,
    (SELECT u.display_name FROM conversation_participants cp2
     JOIN users u ON u.id = cp2.user_id
     WHERE cp2.conversation_id = c.id AND cp2.user_id != ?) as other_display_name,
    (SELECT u.avatar FROM conversation_participants cp2
     JOIN users u ON u.id = cp2.user_id
     WHERE cp2.conversation_id = c.id AND cp2.user_id != ?) as other_avatar,
    (SELECT u.is_online FROM conversation_participants cp2
     JOIN users u ON u.id = cp2.user_id
     WHERE cp2.conversation_id = c.id AND cp2.user_id != ?) as other_is_online,
    cp.is_pinned, cp.is_muted, cp.is_archived,
    (SELECT m.content FROM messages m WHERE m.conversation_id = c.id AND m.is_deleted_for_everyone = 0
     ORDER BY m.created_at DESC LIMIT 1) as last_message,
    (SELECT m.created_at FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) as last_message_time,
    (SELECT m.message_type FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) as last_message_type,
    (SELECT COUNT(*) FROM messages m
     WHERE m.conversation_id = c.id
     AND m.created_at > COALESCE((SELECT cp3.last_read_message_id FROM conversation_participants cp3 WHERE cp3.conversation_id = c.id AND cp3.user_id = ?), '0')
     AND m.sender_id != ?
     AND m.is_deleted_for_everyone = 0) as unread_count
    FROM conversations c
    JOIN conversation_participants cp ON cp.conversation_id = c.id AND cp.user_id = ?
    ORDER BY cp.is_pinned DESC, c.updated_at DESC
  `).all(req.user.id, req.user.id, req.user.id, req.user.id, req.user.id, req.user.id, req.user.id, req.user.id);

  res.json({ conversations });
});

router.post('/api/conversations', authMiddleware, (req, res) => {
  const { userId } = req.body;
  if (!userId || userId === req.user.id) return res.status(400).json({ error: 'Invalid user' });

  // Check blocks
  const blocked = db.prepare('SELECT id FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)').get(req.user.id, userId, userId, req.user.id);
  if (blocked) return res.status(400).json({ error: 'Cannot create conversation with this user' });

  // Check privacy
  const privacy = db.prepare('SELECT who_can_message FROM privacy_settings WHERE user_id = ?').get(userId);
  if (privacy?.who_can_message === 'nobody') {
    return res.status(400).json({ error: 'This user does not accept messages' });
  }
  if (privacy?.who_can_message === 'friends') {
    const friends = db.prepare('SELECT id FROM friendships WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)').get(req.user.id, userId, userId, req.user.id);
    if (!friends) return res.status(400).json({ error: 'Only friends can message this user' });
  }

  // Check existing conversation
  const existing = db.prepare(`
    SELECT c.id FROM conversations c
    JOIN conversation_participants cp1 ON cp1.conversation_id = c.id AND cp1.user_id = ?
    JOIN conversation_participants cp2 ON cp2.conversation_id = c.id AND cp2.user_id = ?
    WHERE c.type = 'private'
  `).get(req.user.id, userId);

  if (existing) return res.json({ conversationId: existing.id, message: 'Conversation already exists' });

  const convId = uuidv4();
  const cpId1 = uuidv4();
  const cpId2 = uuidv4();

  const transaction = db.transaction(() => {
    db.prepare('INSERT INTO conversations (id, type) VALUES (?, ?)').run(convId, 'private');
    db.prepare('INSERT INTO conversation_participants (id, conversation_id, user_id) VALUES (?, ?, ?)').run(cpId1, convId, req.user.id);
    db.prepare('INSERT INTO conversation_participants (id, conversation_id, user_id) VALUES (?, ?, ?)').run(cpId2, convId, userId);
  });

  try {
    transaction();
    res.json({ conversationId: convId, message: 'Conversation created' });
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong' });
  }
});

router.put('/api/conversations/:id/:action', authMiddleware, (req, res) => {
  const { id, action } = req.params;
  const validActions = ['pin', 'unpin', 'mute', 'unmute', 'archive', 'unarchive'];
  if (!validActions.includes(action)) return res.status(400).json({ error: 'Invalid action' });

  const participant = db.prepare('SELECT id FROM conversation_participants WHERE conversation_id = ? AND user_id = ?').get(id, req.user.id);
  if (!participant) return res.status(403).json({ error: 'Not a participant' });

  const fieldMap = { pin: 'is_pinned = 1', unpin: 'is_pinned = 0', mute: 'is_muted = 1', unmute: 'is_muted = 0', archive: 'is_archived = 1', unarchive: 'is_archived = 0' };
  db.prepare(`UPDATE conversation_participants SET ${fieldMap[action]} WHERE conversation_id = ? AND user_id = ?`).run(id, req.user.id);

  res.json({ message: `Conversation ${action === 'unpin' ? 'unpinned' : action === 'unmute' ? 'unmuted' : action === 'unarchive' ? 'unarchived' : action + 'ed'}` });
});

router.delete('/api/conversations/:id', authMiddleware, (req, res) => {
  const participant = db.prepare('SELECT id FROM conversation_participants WHERE conversation_id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!participant) return res.status(403).json({ error: 'Not a participant' });

  // Delete all messages for this user (mark as deleted for me)
  db.prepare('UPDATE messages SET is_deleted_for_me = 1 WHERE conversation_id = ? AND sender_id != ?').run(req.params.id, req.user.id);
  // Also remove participant record
  db.prepare('DELETE FROM conversation_participants WHERE conversation_id = ? AND user_id = ?').run(req.params.id, req.user.id);

  res.json({ message: 'Conversation deleted' });
});

// ==================== MESSAGES ====================
router.get('/api/messages/:conversationId', authMiddleware, (req, res) => {
  const { conversationId } = req.params;
  const { before, limit = 30 } = req.query;

  const participant = db.prepare('SELECT id FROM conversation_participants WHERE conversation_id = ? AND user_id = ?').get(conversationId, req.user.id);
  if (!participant) return res.status(403).json({ error: 'Not a participant' });

  let query = `
    SELECT m.id, m.conversation_id, m.sender_id, m.content, m.message_type, m.image_url,
    m.reply_to_id, m.status, m.is_edited, m.is_deleted_for_me, m.is_deleted_for_everyone,
    m.created_at, m.updated_at,
    u.username as sender_username, u.display_name as sender_display_name, u.avatar as sender_avatar
    FROM messages m
    JOIN users u ON u.id = m.sender_id
    WHERE m.conversation_id = ? AND m.is_deleted_for_me = 0
  `;

  const params = [conversationId];
  if (before) {
    query += ' AND m.created_at < ?';
    params.push(before);
  }

  query += ' ORDER BY m.created_at DESC LIMIT ?';
  params.push(Number(limit));

  const messages = db.prepare(query).all(...params).reverse();

  // Get reactions for these messages
  const messageIds = messages.map(m => m.id);
  let reactions = [];
  if (messageIds.length > 0) {
    const placeholders = messageIds.map(() => '?').join(',');
    reactions = db.prepare(`
      SELECT mr.message_id, mr.emoji, mr.user_id, u.username, u.display_name
      FROM message_reactions mr
      JOIN users u ON u.id = mr.user_id
      WHERE mr.message_id IN (${placeholders})
    `).all(...messageIds);
  }

  // Get reply-to info
  const replyIds = messages.filter(m => m.reply_to_id).map(m => m.reply_to_id);
  let replyMessages = [];
  if (replyIds.length > 0) {
    const placeholders = replyIds.map(() => '?').join(',');
    replyMessages = db.prepare(`
      SELECT m.id, m.content, m.sender_id, u.display_name as sender_display_name
      FROM messages m
      JOIN users u ON u.id = m.sender_id
      WHERE m.id IN (${placeholders})
    `).all(...replyIds);
  }

  // Mark messages as read
  const lastMessage = messages.length > 0 ? messages[messages.length - 1] : null;
  if (lastMessage) {
    db.prepare('UPDATE conversation_participants SET last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?').run(lastMessage.id, conversationId, req.user.id);
  }

  res.json({ messages, reactions, replyMessages });
});

router.post('/api/messages', authMiddleware, (req, res) => {
  const { conversationId, content, messageType = 'text', imageUrl, replyToId } = req.body;

  if (!conversationId) return res.status(400).json({ error: 'Conversation ID required' });
  if (!content?.trim() && !imageUrl) return res.status(400).json({ error: 'Message cannot be empty' });

  const participant = db.prepare('SELECT id FROM conversation_participants WHERE conversation_id = ? AND user_id = ?').get(conversationId, req.user.id);
  if (!participant) return res.status(403).json({ error: 'Not a participant' });

  const id = uuidv4();
  db.prepare(`
    INSERT INTO messages (id, conversation_id, sender_id, content, message_type, image_url, reply_to_id, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'delivered')
  `).run(id, conversationId, req.user.id, content?.trim() || '', messageType, imageUrl || null, replyToId || null);

  db.prepare('UPDATE conversations SET updated_at = datetime("now") WHERE id = ?').run(conversationId);

  const message = db.prepare(`
    SELECT m.*, u.username as sender_username, u.display_name as sender_display_name, u.avatar as sender_avatar
    FROM messages m
    JOIN users u ON u.id = m.sender_id
    WHERE m.id = ?
  `).get(id);

  res.json({ message });
});

router.put('/api/messages/:id', authMiddleware, (req, res) => {
  const { content } = req.body;
  const message = db.prepare('SELECT sender_id, is_deleted_for_everyone FROM messages WHERE id = ?').get(req.params.id);
  if (!message) return res.status(404).json({ error: 'Message not found' });
  if (message.sender_id !== req.user.id) return res.status(403).json({ error: 'You can only edit your own messages' });
  if (message.is_deleted_for_everyone) return res.status(400).json({ error: 'Cannot edit deleted message' });

  db.prepare('UPDATE messages SET content = ?, is_edited = 1, updated_at = datetime("now") WHERE id = ?').run(content?.trim(), req.params.id);
  res.json({ message: 'Message edited' });
});

router.delete('/api/messages/:id', authMiddleware, (req, res) => {
  const { forEveryone } = req.query;
  const message = db.prepare('SELECT sender_id FROM messages WHERE id = ?').get(req.params.id);
  if (!message) return res.status(404).json({ error: 'Message not found' });

  if (forEveryone === 'true') {
    if (message.sender_id !== req.user.id) return res.status(403).json({ error: 'You can only delete your own messages for everyone' });
    db.prepare('UPDATE messages SET content = "This message was deleted", is_deleted_for_everyone = 1, updated_at = datetime("now") WHERE id = ?').run(req.params.id);
  } else {
    db.prepare('UPDATE messages SET is_deleted_for_me = 1 WHERE id = ?').run(req.params.id);
  }

  res.json({ message: forEveryone ? 'Message deleted for everyone' : 'Message deleted for you' });
});

router.post('/api/messages/:id/react', authMiddleware, (req, res) => {
  const { emoji } = req.body;
  if (!emoji) return res.status(400).json({ error: 'Emoji required' });

  const message = db.prepare('SELECT id FROM messages WHERE id = ?').get(req.params.id);
  if (!message) return res.status(404).json({ error: 'Message not found' });

  const existing = db.prepare('SELECT id FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').get(req.params.id, req.user.id, emoji);
  if (existing) {
    db.prepare('DELETE FROM message_reactions WHERE id = ?').run(existing.id);
  } else {
    const id = uuidv4();
    db.prepare('INSERT INTO message_reactions (id, message_id, user_id, emoji) VALUES (?, ?, ?, ?)').run(id, req.params.id, req.user.id, emoji);
  }

  res.json({ message: existing ? 'Reaction removed' : 'Reaction added' });
});

router.post('/api/messages/:id/read', authMiddleware, (req, res) => {
  db.prepare('UPDATE messages SET status = "read" WHERE id = ? AND sender_id != ?').run(req.params.id, req.user.id);
  res.json({ message: 'Marked as read' });
});

// ==================== STORIES ====================
router.post('/api/stories', authMiddleware, upload.single('story'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Image required' });

  const { caption, visibility = 'friends' } = req.body;
  const id = uuidv4();
  const imageUrl = `/uploads/stories/${req.file.filename}`;
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  db.prepare('INSERT INTO stories (id, user_id, image_url, caption, visibility, expires_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id, req.user.id, imageUrl, caption || '', visibility, expiresAt
  );

  const story = db.prepare('SELECT * FROM stories WHERE id = ?').get(id);
  res.json({ story });
});

router.get('/api/stories', authMiddleware, (req, res) => {
  // Get friends' stories
  const friendIds = db.prepare('SELECT friend_id FROM friendships WHERE user_id = ?').all(req.user.id).map(f => f.friend_id);
  friendIds.push(req.user.id);

  const placeholders = friendIds.map(() => '?').join(',');
  const stories = db.prepare(`
    SELECT s.id, s.user_id, s.image_url, s.caption, s.visibility, s.expires_at, s.created_at,
    u.username, u.display_name, u.avatar,
    (SELECT COUNT(*) FROM story_views WHERE story_id = s.id) as view_count,
    (SELECT COUNT(*) FROM story_views WHERE story_id = s.id AND viewer_id = ?) as viewed_by_me
    FROM stories s
    JOIN users u ON u.id = s.user_id
    WHERE s.user_id IN (${placeholders}) AND s.expires_at > datetime("now")
    ORDER BY s.user_id, s.created_at ASC
  `).all(req.user.id, ...friendIds);

  // Group by user
  const grouped = {};
  stories.forEach(s => {
    if (!grouped[s.user_id]) {
      grouped[s.user_id] = {
        userId: s.user_id,
        username: s.username,
        displayName: s.display_name,
        avatar: s.avatar,
        stories: []
      };
    }
    grouped[s.user_id].stories.push({
      id: s.id, imageUrl: s.image_url, caption: s.caption,
      createdAt: s.created_at, expiresAt: s.expires_at,
      viewCount: s.view_count, viewedByMe: s.viewed_by_me
    });
  });

  // Put current user first, then friends with unseen stories, then others
  const result = Object.values(grouped).sort((a, b) => {
    if (a.userId === req.user.id) return -1;
    if (b.userId === req.user.id) return 1;
    const aUnseen = a.stories.some(s => !s.viewedByMe) ? 0 : 1;
    const bUnseen = b.stories.some(s => !s.viewedByMe) ? 0 : 1;
    return aUnseen - bUnseen;
  });

  res.json({ stories: result });
});

router.post('/api/stories/:id/view', authMiddleware, (req, res) => {
  const story = db.prepare('SELECT id FROM stories WHERE id = ? AND expires_at > datetime("now")').get(req.params.id);
  if (!story) return res.status(404).json({ error: 'Story not found or expired' });

  const existing = db.prepare('SELECT id FROM story_views WHERE story_id = ? AND viewer_id = ?').get(req.params.id, req.user.id);
  if (!existing) {
    const id = uuidv4();
    db.prepare('INSERT INTO story_views (id, story_id, viewer_id) VALUES (?, ?, ?)').run(id, req.params.id, req.user.id);
  }

  res.json({ message: 'Story viewed' });
});

router.get('/api/stories/:id/viewers', authMiddleware, (req, res) => {
  const story = db.prepare('SELECT user_id FROM stories WHERE id = ?').get(req.params.id);
  if (!story) return res.status(404).json({ error: 'Story not found' });
  if (story.user_id !== req.user.id) return res.status(403).json({ error: 'Not your story' });

  const viewers = db.prepare(`
    SELECT u.id, u.username, u.display_name, u.avatar, sv.viewed_at
    FROM story_views sv
    JOIN users u ON u.id = sv.viewer_id
    WHERE sv.story_id = ?
    ORDER BY sv.viewed_at DESC
  `).all(req.params.id);

  res.json({ viewers });
});

router.delete('/api/stories/:id', authMiddleware, (req, res) => {
  const story = db.prepare('SELECT id, user_id, image_url FROM stories WHERE id = ?').get(req.params.id);
  if (!story) return res.status(404).json({ error: 'Story not found' });
  if (story.user_id !== req.user.id) return res.status(403).json({ error: 'Not your story' });

  // Delete image file
  const imagePath = path.join(__dirname, '..', 'public', story.image_url);
  if (fs.existsSync(imagePath)) fs.unlinkSync(imagePath);

  db.prepare('DELETE FROM stories WHERE id = ?').run(req.params.id);
  res.json({ message: 'Story deleted' });
});

// ==================== NOTIFICATIONS ====================
router.get('/api/notifications', authMiddleware, (req, res) => {
  const notifications = db.prepare(`
    SELECT n.id, n.type, n.title, n.body, n.data, n.is_read, n.created_at
    FROM notifications n
    WHERE n.user_id = ?
    ORDER BY n.created_at DESC
    LIMIT 50
  `).all(req.user.id);

  const unreadCount = db.prepare('SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0').get(req.user.id).count;

  res.json({ notifications, unreadCount });
});

router.put('/api/notifications/:id/read', authMiddleware, (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  res.json({ message: 'Marked as read' });
});

router.put('/api/notifications/read-all', authMiddleware, (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.user.id);
  res.json({ message: 'All notifications marked as read' });
});

// ==================== DISCOVER / SEARCH ====================
router.get('/api/search', authMiddleware, (req, res) => {
  const { q } = req.query;
  if (!q || q.length < 1) return res.json({ users: [] });

  const users = db.prepare(`
    SELECT u.id, u.username, u.display_name, u.avatar, u.is_online,
    (SELECT COUNT(*) FROM friendships WHERE user_id = u.id OR friend_id = u.id) as mutual_count
    FROM users u
    WHERE (u.username LIKE ? OR u.display_name LIKE ?) AND u.id != ?
    ORDER BY u.is_online DESC
    LIMIT 20
  `).all(`%${q}%`, `%${q}%`, req.user.id);

  res.json({ users });
});

router.get('/api/discover', authMiddleware, (req, res) => {
  // Suggest users who aren't friends and haven't been requested
  const users = db.prepare(`
    SELECT u.id, u.username, u.display_name, u.avatar, u.is_online,
    (SELECT COUNT(*) FROM friendships f WHERE (f.user_id = u.id OR f.friend_id = u.id)
     AND (f.user_id = ? OR f.friend_id = ?)) as mutual_friends
    FROM users u
    WHERE u.id != ?
    AND u.id NOT IN (SELECT friend_id FROM friendships WHERE user_id = ? UNION SELECT user_id FROM friendships WHERE friend_id = ?)
    AND u.id NOT IN (SELECT receiver_id FROM friend_requests WHERE sender_id = ? AND status = 'pending')
    AND u.id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?)
    AND u.id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = ?)
    ORDER BY mutual_friends DESC, RANDOM()
    LIMIT 10
  `).all(req.user.id, req.user.id, req.user.id, req.user.id, req.user.id, req.user.id, req.user.id, req.user.id);

  res.json({ users });
});

// ==================== PRIVACY SETTINGS ====================
router.get('/api/privacy-settings', authMiddleware, (req, res) => {
  const settings = db.prepare('SELECT * FROM privacy_settings WHERE user_id = ?').get(req.user.id);
  res.json({ settings });
});

router.put('/api/privacy-settings', authMiddleware, (req, res) => {
  const { whoCanMessage, whoCanFriendRequest, storyVisibility, showOnlineStatus, showLastSeen } = req.body;

  const validMessage = ['everyone', 'friends', 'nobody'];
  const validFriend = ['everyone', 'nobody'];
  const validStory = ['everyone', 'friends'];

  const updates = [];
  const values = [];

  if (whoCanMessage && validMessage.includes(whoCanMessage)) {
    updates.push('who_can_message = ?');
    values.push(whoCanMessage);
  }
  if (whoCanFriendRequest && validFriend.includes(whoCanFriendRequest)) {
    updates.push('who_can_friend_request = ?');
    values.push(whoCanFriendRequest);
  }
  if (storyVisibility && validStory.includes(storyVisibility)) {
    updates.push('story_visibility = ?');
    values.push(storyVisibility);
  }
  if (typeof showOnlineStatus === 'number') {
    updates.push('show_online_status = ?');
    values.push(showOnlineStatus);
  }
  if (typeof showLastSeen === 'number') {
    updates.push('show_last_seen = ?');
    values.push(showLastSeen);
  }

  if (updates.length === 0) return res.json({ message: 'No changes made' });

  values.push(req.user.id);
  db.prepare(`UPDATE privacy_settings SET ${updates.join(', ')} WHERE user_id = ?`).run(...values);

  res.json({ message: 'Privacy settings updated' });
});

// ==================== AUTH ROUTES ====================
const { signup, login, logout, forgotPassword, resetPassword, changePassword, deleteAccount } = require('./auth');

router.post('/api/signup', signup);
router.post('/api/login', login);
router.post('/api/logout', authMiddleware, logout);
router.post('/api/forgot-password', forgotPassword);
router.post('/api/reset-password', resetPassword);
router.put('/api/change-password', authMiddleware, changePassword);
router.delete('/api/delete-account', authMiddleware, deleteAccount);

// ==================== CURRENT USER ====================
router.get('/api/me', authMiddleware, (req, res) => {
  const user = db.prepare(`
    SELECT u.id, u.username, u.display_name, u.email, u.avatar, u.bio, u.is_online, u.last_seen, u.created_at,
    (SELECT COUNT(*) FROM friendships WHERE user_id = u.id) as friend_count,
    (SELECT COUNT(*) FROM notifications WHERE user_id = u.id AND is_read = 0) as unread_notifications,
    (SELECT COUNT(*) FROM friend_requests WHERE receiver_id = u.id AND status = 'pending') as pending_requests
    FROM users u WHERE u.id = ?
  `).get(req.user.id);
  res.json({ user });
});

module.exports = router;