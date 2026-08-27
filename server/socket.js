const { Server } = require('socket.io');
const db = require('./db');
const { v4: uuidv4 } = require('uuid');

const onlineUsers = new Map(); // userId -> socketId
const userSockets = new Map(); // userId -> Set of socketIds

function setupSocket(server) {
  const io = new Server(server, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST']
    },
    pingInterval: 25000,
    pingTimeout: 5000
  });

  io.use((socket, next) => {
    const token = socket.handshake.auth.token || socket.handshake.query.token;
    if (!token) {
      return next(new Error('Authentication required'));
    }

    try {
      const jwt = require('jsonwebtoken');
      const decoded = jwt.verify(token, process.env.JWT_SECRET || 'wos_chat_super_secret_key');
      const user = db.prepare('SELECT id, username, display_name, avatar FROM users WHERE id = ?').get(decoded.id);
      if (!user) {
        return next(new Error('User not found'));
      }
      socket.user = user;
      next();
    } catch (err) {
      next(new Error('Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.user.id;

    // Track online users
    if (!userSockets.has(userId)) {
      userSockets.set(userId, new Set());
    }
    userSockets.get(userId).add(socket.id);
    onlineUsers.set(userId, socket.id);

    // Update database
    db.prepare('UPDATE users SET is_online = 1, last_seen = datetime("now") WHERE id = ?').run(userId);

    // Broadcast online status
    io.emit('user_online', { userId });

    // Join user's personal room for targeted events
    socket.join(`user_${userId}`);

    // Join all conversation rooms
    const conversations = db.prepare('SELECT conversation_id FROM conversation_participants WHERE user_id = ?').all(userId);
    conversations.forEach(c => {
      socket.join(`conv_${c.conversation_id}`);
    });

    // ========== SEND MESSAGE ==========
    socket.on('send_message', async (data) => {
      try {
        const { conversationId, content, messageType = 'text', imageUrl, replyToId, tempId } = data;

        if (!conversationId) {
          return socket.emit('message_error', { error: 'Conversation ID required', tempId });
        }
        if (!content?.trim() && !imageUrl) {
          return socket.emit('message_error', { error: 'Message cannot be empty', tempId });
        }

        // Verify participant
        const participant = db.prepare('SELECT id FROM conversation_participants WHERE conversation_id = ? AND user_id = ?').get(conversationId, userId);
        if (!participant) {
          return socket.emit('message_error', { error: 'Not a participant', tempId });
        }

        const id = uuidv4();
        db.prepare(`
          INSERT INTO messages (id, conversation_id, sender_id, content, message_type, image_url, reply_to_id, status)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'delivered')
        `).run(id, conversationId, userId, content?.trim() || '', messageType, imageUrl || null, replyToId || null);

        db.prepare('UPDATE conversations SET updated_at = datetime("now") WHERE id = ?').run(conversationId);

        const message = db.prepare(`
          SELECT m.*, u.username as sender_username, u.display_name as sender_display_name, u.avatar as sender_avatar
          FROM messages m
          JOIN users u ON u.id = m.sender_id
          WHERE m.id = ?
        `).get(id);

        // Broadcast to conversation room
        io.to(`conv_${conversationId}`).emit('new_message', { message });

        // Notify other user if not in conversation
        const otherParticipant = db.prepare('SELECT user_id FROM conversation_participants WHERE conversation_id = ? AND user_id != ?').get(conversationId, userId);
        if (otherParticipant) {
          const otherSocket = onlineUsers.get(otherParticipant.user_id);
          if (otherSocket) {
            // Update message status to delivered
            db.prepare('UPDATE messages SET status = "delivered" WHERE id = ?').run(id);
          }
          // Send push notification to other user's room
          io.to(`user_${otherParticipant.user_id}`).emit('message_notification', {
            conversationId,
            from: { id: userId, username: socket.user.username, displayName: socket.user.display_name, avatar: socket.user.avatar },
            message: content?.trim() || (messageType === 'image' ? '📷 Photo' : ''),
            messageId: id
          });
        }
      } catch (err) {
        socket.emit('message_error', { error: 'Failed to send message', tempId: data.tempId });
      }
    });

    // ========== TYPING INDICATOR ==========
    socket.on('typing', (data) => {
      const { conversationId } = data;
      socket.to(`conv_${conversationId}`).emit('user_typing', {
        userId, username: socket.user.username, displayName: socket.user.display_name, conversationId
      });
    });

    socket.on('stop_typing', (data) => {
      const { conversationId } = data;
      socket.to(`conv_${conversationId}`).emit('user_stop_typing', { userId, conversationId });
    });

    // ========== MESSAGE READ ==========
    socket.on('mark_read', (data) => {
      const { conversationId, messageId } = data;
      db.prepare('UPDATE messages SET status = "read" WHERE conversation_id = ? AND sender_id != ? AND status != "read"').run(conversationId, userId);
      db.prepare('UPDATE conversation_participants SET last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?').run(messageId, conversationId, userId);

      socket.to(`conv_${conversationId}`).emit('messages_read', { conversationId, readBy: userId });
    });

    // ========== EDIT MESSAGE ==========
    socket.on('edit_message', (data) => {
      const { messageId, content } = data;
      const message = db.prepare('SELECT sender_id, conversation_id FROM messages WHERE id = ?').get(messageId);
      if (!message || message.sender_id !== userId) return;

      db.prepare('UPDATE messages SET content = ?, is_edited = 1, updated_at = datetime("now") WHERE id = ?').run(content?.trim(), messageId);
      io.to(`conv_${message.conversation_id}`).emit('message_edited', { messageId, content, isEdited: true });
    });

    // ========== DELETE MESSAGE ==========
    socket.on('delete_message', (data) => {
      const { messageId, forEveryone } = data;
      const message = db.prepare('SELECT sender_id, conversation_id FROM messages WHERE id = ?').get(messageId);
      if (!message) return;

      if (forEveryone && message.sender_id !== userId) return;

      if (forEveryone) {
        db.prepare('UPDATE messages SET content = "This message was deleted", is_deleted_for_everyone = 1, updated_at = datetime("now") WHERE id = ?').run(messageId);
      } else {
        db.prepare('UPDATE messages SET is_deleted_for_me = 1 WHERE id = ? AND sender_id = ?').run(messageId, userId);
      }

      io.to(`conv_${message.conversation_id}`).emit('message_deleted', { messageId, forEveryone, conversationId: message.conversation_id });
    });

    // ========== REACTION ==========
    socket.on('react_message', (data) => {
      const { messageId, emoji } = data;
      const message = db.prepare('SELECT conversation_id FROM messages WHERE id = ?').get(messageId);
      if (!message) return;

      const existing = db.prepare('SELECT id FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').get(messageId, userId, emoji);
      if (existing) {
        db.prepare('DELETE FROM message_reactions WHERE id = ?').run(existing.id);
      } else {
        const id = uuidv4();
        db.prepare('INSERT INTO message_reactions (id, message_id, user_id, emoji) VALUES (?, ?, ?, ?)').run(id, messageId, userId, emoji);
      }

      io.to(`conv_${message.conversation_id}`).emit('message_reaction', {
        messageId, emoji, userId, username: socket.user.username, displayName: socket.user.display_name, removed: !!existing
      });
    });

    // ========== STORY VIEW ==========
    socket.on('view_story', (data) => {
      const { storyId } = data;
      const story = db.prepare('SELECT id, user_id FROM stories WHERE id = ?').get(storyId);
      if (!story) return;

      const existing = db.prepare('SELECT id FROM story_views WHERE story_id = ? AND viewer_id = ?').get(storyId, userId);
      if (!existing) {
        const id = uuidv4();
        db.prepare('INSERT INTO story_views (id, story_id, viewer_id) VALUES (?, ?, ?)').run(id, storyId, userId);
      }

      // Notify story owner
      io.to(`user_${story.user_id}`).emit('story_viewed', {
        storyId, viewerId: userId, viewerName: socket.user.display_name, viewerAvatar: socket.user.avatar
      });
    });

    // ========== FRIEND REQUEST REAL-TIME ==========
    socket.on('friend_request_sent', (data) => {
      const { receiverId } = data;
      io.to(`user_${receiverId}`).emit('new_friend_request', {
        from: { id: userId, username: socket.user.username, displayName: socket.user.display_name, avatar: socket.user.avatar }
      });
    });

    // ========== DISCONNECT ==========
    socket.on('disconnect', () => {
      if (userSockets.has(userId)) {
        userSockets.get(userId).delete(socket.id);
        if (userSockets.get(userId).size === 0) {
          userSockets.delete(userId);
          onlineUsers.delete(userId);
          db.prepare('UPDATE users SET is_online = 0, last_seen = datetime("now") WHERE id = ?').run(userId);
          io.emit('user_offline', { userId, lastSeen: new Date().toISOString() });
        }
      }
    });
  });

  return io;
}

module.exports = { setupSocket, onlineUsers, userSockets };