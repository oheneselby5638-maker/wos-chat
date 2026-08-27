/* ========================================
   WOS CHAT — Frontend SPA Application
   ======================================== */

(function() {
  'use strict';

  // ========================================
  // STATE
  // ========================================
  const state = {
    user: null,
    token: null,
    conversations: [],
    activeConversation: null,
    messages: [],
    friends: [],
    friendRequests: [],
    stories: [],
    notifications: [],
    onlineUsers: new Set(),
    discoverUsers: [],
    settings: {
      theme: 'dark',
      notifications: true,
      privacy: {}
    },
    typingUsers: {},
    currentPage: 'auth',
    mobileShowChat: false,
    replyTo: null,
    editingMessage: null,
    contextMenuMessage: null,
    emojiPickerOpen: false,
    storyViewerOpen: false,
    storyViewerData: null,
    loading: {}
  };

  let socket = null;
  let typingTimeout = null;

  // ========================================
  // API CLIENT
  // ========================================
  const api = {
    async request(method, path, body = null) {
      const opts = {
        method,
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include'
      };
      if (body) opts.body = JSON.stringify(body);
      const res = await fetch(path, opts);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Something went wrong');
      return data;
    },
    get: (p) => api.request('GET', p),
    post: (p, b) => api.request('POST', p, b),
    put: (p, b) => api.request('PUT', p, b),
    del: (p) => api.request('DELETE', p),

    async upload(path, formData, method = 'POST') {
      const res = await fetch(path, {
        method,
        body: formData,
        credentials: 'include'
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      return data;
    }
  };

  // ========================================
  // UTILS
  // ========================================
  function $(sel) { return document.querySelector(sel); }
  function $$(sel) { return document.querySelectorAll(sel); }

  function timeAgo(dateStr) {
    const d = new Date(dateStr + 'Z');
    const now = new Date();
    const diff = Math.floor((now - d) / 1000);
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + 'm ago';
    if (diff < 86400) return Math.floor(diff / 3600) + 'h ago';
    if (diff < 604800) return Math.floor(diff / 86400) + 'd ago';
    return d.toLocaleDateString();
  }

  function formatTime(dateStr) {
    const d = new Date(dateStr + 'Z');
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function formatDate(dateStr) {
    const d = new Date(dateStr + 'Z');
    const today = new Date();
    if (d.toDateString() === today.toDateString()) return 'Today';
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  }

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  function avatarUrl(avatar) {
    return avatar || '/uploads/avatars/default.svg';
  }

  function showToast(message, type = 'info') {
    const container = $('#toast-container');
    const toast = document.createElement('div');
    toast.className = `toast ${type} fade-in`;
    toast.innerHTML = `<span>${escapeHtml(message)}</span>`;
    container.appendChild(toast);
    setTimeout(() => {
      toast.classList.add('removing');
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  }

  const EMOJIS = ['😀','😂','😍','🥰','😎','🤔','😢','😡','👍','👎','❤️','🔥','🎉','💯','🙏','😊','🤣','😘','🥳','😏','😬','🤗','🤩','😤','😱','🤯','💀','👀','✨','🎵','💬','🫶'];

  // ========================================
  // ROUTER
  // ========================================
  function navigate(page) {
    state.currentPage = page;
    state.mobileShowChat = false;
    render();
  }

  // ========================================
  // SOCKET.IO
  // ========================================
  function connectSocket() {
    if (socket) socket.disconnect();

    socket = io({
      auth: { token: state.token },
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000
    });

    socket.on('connect', () => {
      const bar = $('.reconnect-bar');
      if (bar) bar.remove();
    });

    socket.on('disconnect', () => {
      if (!$('.reconnect-bar')) {
        const bar = document.createElement('div');
        bar.className = 'reconnect-bar';
        bar.textContent = 'Reconnecting...';
        document.body.appendChild(bar);
      }
    });

    socket.on('new_message', (data) => {
      if (state.activeConversation && data.message.conversation_id === state.activeConversation.id) {
        state.messages.push(data.message);
        renderMessages();
        scrollToBottom();
        socket.emit('mark_read', { conversationId: data.message.conversation_id, messageId: data.message.id });
      } else {
        loadConversations();
        loadNotifications();
      }
    });

    socket.on('message_notification', (data) => {
      if (state.currentPage !== 'chat' || !state.activeConversation || data.conversationId !== state.activeConversation.id) {
        showToast(`${data.from.displayName}: ${data.message}`);
      }
    });

    socket.on('user_typing', (data) => {
      if (state.activeConversation && data.conversationId === state.activeConversation.id) {
        state.typingUsers[data.conversationId] = data;
        renderTypingIndicator();
      }
    });

    socket.on('user_stop_typing', (data) => {
      if (state.typingUsers[data.conversationId]?.userId === data.userId) {
        delete state.typingUsers[data.conversationId];
        renderTypingIndicator();
      }
    });

    socket.on('messages_read', (data) => {
      if (state.activeConversation && data.conversationId === state.activeConversation.id) {
        state.messages.forEach(m => {
          if (m.sender_id === state.user.id && m.status !== 'read') m.status = 'read';
        });
        renderMessages();
      }
    });

    socket.on('message_edited', (data) => {
      const msg = state.messages.find(m => m.id === data.messageId);
      if (msg) {
        msg.content = data.content;
        msg.is_edited = 1;
        renderMessages();
      }
    });

    socket.on('message_deleted', (data) => {
      const msg = state.messages.find(m => m.id === data.messageId);
      if (msg) {
        if (data.forEveryone) {
          msg.content = 'This message was deleted';
          msg.is_deleted_for_everyone = 1;
        } else {
          state.messages = state.messages.filter(m => m.id !== data.messageId);
        }
        renderMessages();
      }
    });

    socket.on('message_reaction', (data) => {
      const msg = state.messages.find(m => m.id === data.messageId);
      if (msg) {
        if (!msg.reactions) msg.reactions = [];
        if (data.removed) {
          msg.reactions = msg.reactions.filter(r => !(r.user_id === data.userId && r.emoji === data.emoji));
        } else {
          msg.reactions.push({ user_id: data.userId, emoji: data.emoji, username: data.username });
        }
        renderMessages();
      }
    });

    socket.on('user_online', (data) => {
      state.onlineUsers.add(data.userId);
      renderOnlineStatus();
    });

    socket.on('user_offline', (data) => {
      state.onlineUsers.delete(data.userId);
      renderOnlineStatus();
    });

    socket.on('new_friend_request', (data) => {
      loadFriendRequests();
      loadNotifications();
      showToast(`New friend request from ${data.from.displayName}`);
    });

    socket.on('story_viewed', (data) => {
      if (state.currentPage === 'stories') loadStories();
    });
  }

  // ========================================
  // DATA LOADERS
  // ========================================
  async function loadMe() {
    try {
      state.user = await api.get('/api/me');
    } catch {
      state.user = null;
      state.token = null;
    }
  }

  async function loadConversations() {
    try {
      state.conversations = await api.get('/api/conversations');
      renderConversationList();
    } catch { /* ignore */ }
  }

  async function loadMessages(conversationId) {
    try {
      state.messages = await api.get(`/api/conversations/${conversationId}/messages`);
      renderMessages();
      scrollToBottom();
      socket.emit('mark_read', { conversationId, messageId: state.messages[state.messages.length - 1]?.id });
    } catch { /* ignore */ }
  }

  async function loadFriends() {
    try {
      state.friends = await api.get('/api/friends');
    } catch { /* ignore */ }
  }

  async function loadFriendRequests() {
    try {
      state.friendRequests = await api.get('/api/friend-requests');
    } catch { /* ignore */ }
  }

  async function loadStories() {
    try {
      state.stories = await api.get('/api/stories');
    } catch { /* ignore */ }
  }

  async function loadNotifications() {
    try {
      state.notifications = await api.get('/api/notifications');
      updateNotificationBadge();
    } catch { /* ignore */ }
  }

  async function loadDiscover() {
    try {
      state.discoverUsers = await api.get('/api/discover');
    } catch { /* ignore */ }
  }

  async function loadSettings() {
    try {
      state.settings.privacy = await api.get('/api/privacy-settings');
    } catch { /* ignore */ }
  }

  function updateNotificationBadge() {
    const unread = state.notifications.filter(n => !n.is_read).length;
    const badges = $$('.notif-badge');
    badges.forEach(b => {
      b.textContent = unread || '';
      b.style.display = unread ? 'flex' : 'none';
    });
  }

  // ========================================
  // RENDER ENGINE
  // ========================================
  function render() {
    const app = $('#app');

    if (!state.user) {
      app.innerHTML = renderAuth();
      bindAuthEvents();
      return;
    }

    if (state.currentPage === 'chat') {
      app.innerHTML = renderChatLayout();
      bindChatEvents();
      return;
    }

    if (state.currentPage === 'stories') {
      app.innerHTML = renderStoriesLayout();
      bindStoriesEvents();
      return;
    }

    if (state.currentPage === 'discover') {
      app.innerHTML = renderDiscoverLayout();
      loadDiscover();
      bindDiscoverEvents();
      return;
    }

    if (state.currentPage === 'friends') {
      app.innerHTML = renderFriendsLayout();
      loadFriends();
      loadFriendRequests();
      bindFriendsEvents();
      return;
    }

    if (state.currentPage === 'notifications') {
      app.innerHTML = renderNotificationsLayout();
      loadNotifications();
      bindNotificationEvents();
      return;
    }

    if (state.currentPage === 'profile') {
      app.innerHTML = renderProfileLayout();
      bindProfileEvents();
      return;
    }

    if (state.currentPage === 'settings') {
      app.innerHTML = renderSettingsLayout();
      loadSettings();
      bindSettingsEvents();
      return;
    }

    // Default: chat
    navigate('chat');
  }

  // ========================================
  // AUTH RENDER
  // ========================================
  function renderAuth() {
    return `
      <div class="auth-page">
        <div class="auth-card">
          <div class="logo-area">
            <svg width="72" height="72" viewBox="0 0 64 64">
              <defs><linearGradient id="logo-g" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#6C63FF"/>
                <stop offset="100%" stop-color="#FF6B9D"/>
              </linearGradient></defs>
              <rect width="64" height="64" rx="14" fill="#0F0F1A"/>
              <path d="M18 16h18c6 0 10 4 10 10v10c0 6-4 10-10 10H24l-8 6v-6h-2c-4 0-6-3-6-6V26c0-6 4-10 10-10z" fill="url(#logo-g)"/>
              <circle cx="24" cy="31" r="2.5" fill="white"/>
              <circle cx="33" cy="31" r="2.5" fill="white"/>
              <circle cx="42" cy="31" r="2.5" fill="white"/>
            </svg>
            <h1>WOS CHAT</h1>
            <p>Connect with friends, share moments</p>
          </div>
          <div id="auth-form">
            ${renderLoginForm()}
          </div>
        </div>
      </div>
    `;
  }

  function renderLoginForm() {
    return `
      <form id="login-form">
        <div class="form-group">
          <label>Username or Email</label>
          <input type="text" class="form-input" id="login-username" placeholder="Enter your username" required autocomplete="username">
        </div>
        <div class="form-group">
          <label>Password</label>
          <input type="password" class="form-input" id="login-password" placeholder="Enter your password" required autocomplete="current-password">
        </div>
        <div id="login-error" class="form-error" style="display:none"></div>
        <button type="submit" class="btn-primary" id="login-btn">Log In</button>
        <p class="auth-link">Don't have an account? <a href="#" id="show-signup">Sign up</a></p>
      </form>
    `;
  }

  function renderSignupForm() {
    return `
      <form id="signup-form">
        <div class="form-group">
          <label>Display Name</label>
          <input type="text" class="form-input" id="signup-name" placeholder="Your name" required>
        </div>
        <div class="form-group">
          <label>Username</label>
          <input type="text" class="form-input" id="signup-username" placeholder="Choose a username" required autocomplete="username">
        </div>
        <div class="form-group">
          <label>Email</label>
          <input type="email" class="form-input" id="signup-email" placeholder="you@example.com" required autocomplete="email">
        </div>
        <div class="form-group">
          <label>Password</label>
          <input type="password" class="form-input" id="signup-password" placeholder="Min 6 characters" required minlength="6" autocomplete="new-password">
        </div>
        <div id="signup-error" class="form-error" style="display:none"></div>
        <button type="submit" class="btn-primary" id="signup-btn">Create Account</button>
        <p class="auth-link">Already have an account? <a href="#" id="show-login">Log in</a></p>
      </form>
    `;
  }

  function bindAuthEvents() {
    const showSignup = $('#show-signup');
    const showLogin = $('#show-login');

    if (showSignup) {
      showSignup.addEventListener('click', (e) => {
        e.preventDefault();
        $('#auth-form').innerHTML = renderSignupForm();
        bindAuthEvents();
      });
    }

    if (showLogin) {
      showLogin.addEventListener('click', (e) => {
        e.preventDefault();
        $('#auth-form').innerHTML = renderLoginForm();
        bindAuthEvents();
      });
    }

    const loginForm = $('#login-form');
    if (loginForm) {
      loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const username = $('#login-username').value.trim();
        const password = $('#login-password').value;
        const errEl = $('#login-error');
        const btn = $('#login-btn');

        btn.disabled = true;
        btn.textContent = 'Logging in...';
        errEl.style.display = 'none';

        try {
          const data = await api.post('/api/auth/login', { username, password });
          state.token = data.token;
          state.user = data.user;
          connectSocket();
          navigate('chat');
        } catch (err) {
          errEl.textContent = err.message;
          errEl.style.display = 'block';
        } finally {
          btn.disabled = false;
          btn.textContent = 'Log In';
        }
      });
    }

    const signupForm = $('#signup-form');
    if (signupForm) {
      signupForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const displayName = $('#signup-name').value.trim();
        const username = $('#signup-username').value.trim();
        const email = $('#signup-email').value.trim();
        const password = $('#signup-password').value;
        const errEl = $('#signup-error');
        const btn = $('#signup-btn');

        btn.disabled = true;
        btn.textContent = 'Creating...';
        errEl.style.display = 'none';

        try {
          const data = await api.post('/api/auth/signup', { displayName, username, email, password });
          state.token = data.token;
          state.user = data.user;
          connectSocket();
          navigate('chat');
        } catch (err) {
          errEl.textContent = err.message;
          errEl.style.display = 'block';
        } finally {
          btn.disabled = false;
          btn.textContent = 'Create Account';
        }
      });
    }
  }

  // ========================================
  // SIDEBAR NAV RENDER
  // ========================================
  function renderSidebarNav() {
    const unreadNotifs = state.notifications.filter(n => !n.is_read).length;
    const activePage = state.currentPage;

    return `
      <nav class="sidebar-nav">
        <div class="logo" onclick="app.navigate('chat')">
          <svg width="44" height="44" viewBox="0 0 64 64">
            <defs><linearGradient id="nav-g" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stop-color="#6C63FF"/><stop offset="100%" stop-color="#FF6B9D"/>
            </linearGradient></defs>
            <rect width="64" height="64" rx="14" fill="#0F0F1A"/>
            <path d="M18 16h18c6 0 10 4 10 10v10c0 6-4 10-10 10H24l-8 6v-6h-2c-4 0-6-3-6-6V26c0-6 4-10 10-10z" fill="url(#nav-g)"/>
          </svg>
        </div>
        <button class="nav-item ${activePage === 'chat' ? 'active' : ''}" onclick="app.navigate('chat')" aria-label="Messages">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          <span class="nav-tooltip">Messages</span>
        </button>
        <button class="nav-item ${activePage === 'stories' ? 'active' : ''}" onclick="app.navigate('stories')" aria-label="Stories">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polygon points="10 8 16 12 10 16 10 8"/></svg>
          <span class="nav-tooltip">Stories</span>
        </button>
        <button class="nav-item ${activePage === 'discover' ? 'active' : ''}" onclick="app.navigate('discover')" aria-label="Discover">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <span class="nav-tooltip">Discover</span>
        </button>
        <button class="nav-item ${activePage === 'friends' ? 'active' : ''}" onclick="app.navigate('friends')" aria-label="Friends">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
          <span class="nav-tooltip">Friends</span>
        </button>
        <button class="nav-item ${activePage === 'notifications' ? 'active' : ''}" onclick="app.navigate('notifications')" aria-label="Notifications">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
          ${unreadNotifs ? `<span class="badge notif-badge">${unreadNotifs}</span>` : ''}
          <span class="nav-tooltip">Notifications</span>
        </button>
        <div style="flex:1"></div>
        <button class="nav-item ${activePage === 'settings' ? 'active' : ''}" onclick="app.navigate('settings')" aria-label="Settings">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
          <span class="nav-tooltip">Settings</span>
        </button>
        <button class="nav-item" onclick="app.navigate('profile')" aria-label="Profile">
          <img src="${avatarUrl(state.user?.avatar)}" style="width:32px;height:32px;border-radius:50%;object-fit:cover">
          <span class="nav-tooltip">Profile</span>
        </button>
      </nav>
    `;
  }

  function renderMobileNav() {
    const unreadNotifs = state.notifications.filter(n => !n.is_read).length;
    const activePage = state.currentPage;

    return `
      <nav class="mobile-nav">
        <button class="nav-item ${activePage === 'chat' ? 'active' : ''}" onclick="app.navigate('chat')">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          <span>Chat</span>
        </button>
        <button class="nav-item ${activePage === 'stories' ? 'active' : ''}" onclick="app.navigate('stories')">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polygon points="10 8 16 12 10 16 10 8"/></svg>
          <span>Stories</span>
        </button>
        <button class="nav-item ${activePage === 'discover' ? 'active' : ''}" onclick="app.navigate('discover')">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <span>Discover</span>
        </button>
        <button class="nav-item ${activePage === 'friends' ? 'active' : ''}" onclick="app.navigate('friends')">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>
          <span>Friends</span>
        </button>
        <button class="nav-item ${activePage === 'notifications' ? 'active' : ''}" onclick="app.navigate('notifications')">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
          ${unreadNotifs ? `<span class="badge">${unreadNotifs}</span>` : ''}
          <span>Alerts</span>
        </button>
      </nav>
    `;
  }

  // ========================================
  // CHAT LAYOUT
  // ========================================
  function renderChatLayout() {
    return `
      <div class="app-container">
        ${renderSidebarNav()}
        <div class="secondary-panel ${state.mobileShowChat ? 'hidden-mobile' : ''}">
          <div class="panel-header">
            <h2>Messages</h2>
            <div class="search-bar">
              <span class="search-icon">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
              </span>
              <input type="text" id="conv-search" placeholder="Search conversations...">
            </div>
          </div>
          <div class="panel-content" id="conversation-list">
            ${renderConversationList()}
          </div>
        </div>
        <div class="main-content ${!state.mobileShowChat ? 'hidden-mobile' : ''}">
          ${state.activeConversation ? renderChatArea() : renderEmptyChat()}
        </div>
      </div>
      ${renderMobileNav()}
      ${state.contextMenuMessage ? renderContextMenu() : ''}
      ${state.emojiPickerOpen ? renderEmojiPicker() : ''}
    `;
  }

  function renderConversationList() {
    if (!state.conversations.length) {
      return `
        <div class="empty-state">
          <div class="empty-icon">💬</div>
          <h3>No conversations yet</h3>
          <p>Start chatting with friends or discover new people</p>
        </div>
      `;
    }

    return state.conversations.map(c => {
      const otherUser = c.participants?.find(p => p.id !== state.user.id) || c;
      const isActive = state.activeConversation?.id === c.id;
      const lastMsg = c.last_message || c.lastMessage || '';

      return `
        <div class="conversation-item ${isActive ? 'active' : ''}" data-conv-id="${c.id}" role="button" tabindex="0">
          <div class="avatar-wrapper">
            <img class="avatar" src="${avatarUrl(otherUser.avatar)}" alt="">
            ${state.onlineUsers.has(otherUser.id) ? '<div class="online-dot"></div>' : ''}
          </div>
          <div class="conversation-info">
            <div class="name">${escapeHtml(otherUser.display_name || otherUser.displayName || otherUser.username)}</div>
            <div class="last-message">${escapeHtml(lastMsg)}</div>
          </div>
          ${c.unread_count ? `<div class="conversation-meta"><span class="unread-badge">${c.unread_count}</span></div>` : ''}
        </div>
      `;
    }).join('');
  }

  function renderEmptyChat() {
    return `
      <div class="empty-state">
        <div class="empty-icon">💬</div>
        <h3>Select a conversation</h3>
        <p>Choose a chat from the left or start a new one</p>
      </div>
    `;
  }

  function renderChatArea() {
    const conv = state.activeConversation;
    const otherUser = conv.participants?.find(p => p.id !== state.user.id) || {};
    const isOnline = state.onlineUsers.has(otherUser.id);
    const isTyping = state.typingUsers[conv.id];

    return `
      <div class="chat-header">
        <button class="back-btn icon-btn" onclick="app.mobileBack()">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 18 9 12 15 6"/></svg>
        </button>
        <div class="avatar-wrapper" style="position:relative">
          <img class="avatar" src="${avatarUrl(otherUser.avatar)}" alt="" style="width:40px;height:40px;border-radius:50%">
          ${isOnline ? '<div class="online-dot"></div>' : ''}
        </div>
        <div class="user-info">
          <div class="name">${escapeHtml(otherUser.display_name || otherUser.displayName || otherUser.username)}</div>
          <div class="status ${isOnline ? 'online' : ''} ${isTyping ? 'typing' : ''}" id="chat-status">
            ${isTyping ? 'typing...' : (isOnline ? 'online' : 'offline')}
          </div>
        </div>
        <div class="chat-header-actions">
          <button class="icon-btn" aria-label="Voice call"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg></button>
          <button class="icon-btn" aria-label="Video call"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2" ry="2"/></svg></button>
        </div>
      </div>
      ${state.replyTo ? renderReplyBar() : ''}
      <div class="messages-area" id="messages-area">
        ${renderMessages()}
      </div>
      <div class="chat-input-area">
        <button class="emoji-btn" id="emoji-toggle" aria-label="Emoji">😊</button>
        <label class="icon-btn" style="cursor:pointer" aria-label="Attach image">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
          <input type="file" accept="image/*" id="image-upload" style="display:none">
        </label>
        <textarea class="message-input" id="msg-input" placeholder="Type a message..." rows="1"></textarea>
        <button class="send-btn" id="send-btn" aria-label="Send">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>
        </button>
      </div>
    `;
  }

  function renderReplyBar() {
    return `
      <div class="reply-bar">
        <div class="reply-content">
          <div class="reply-name">${escapeHtml(state.replyTo.sender_display_name || state.replyTo.sender_username)}</div>
          <div class="reply-text">${escapeHtml(state.replyTo.content)}</div>
        </div>
        <button class="close-reply" onclick="app.cancelReply()">✕</button>
      </div>
    `;
  }

  function renderMessages() {
    if (!state.messages.length) {
      return `
        <div class="empty-state">
          <div class="empty-icon">👋</div>
          <h3>Start the conversation</h3>
          <p>Send a message to get things going</p>
        </div>
      `;
    }

    let html = '';
    let lastDate = '';

    state.messages.forEach((msg, i) => {
      const msgDate = formatDate(msg.created_at);
      if (msgDate !== lastDate) {
        html += `<div class="date-separator"><span>${msgDate}</span></div>`;
        lastDate = msgDate;
      }

      const isSent = msg.sender_id === state.user.id;
      const isDeleted = msg.is_deleted_for_everyone;

      const reactions = msg.reactions || [];
      const reactionMap = {};
      reactions.forEach(r => {
        if (!reactionMap[r.emoji]) reactionMap[r.emoji] = { count: 0, mine: false };
        reactionMap[r.emoji].count++;
        if (r.user_id === state.user.id) reactionMap[r.emoji].mine = true;
      });

      html += `
        <div class="message-wrapper ${isSent ? 'sent' : 'received'} slide-up" data-msg-id="${msg.id}" oncontextmenu="app.openContextMenu(event, '${msg.id}')">
          <div class="message-bubble">
            ${msg.reply_to_id ? `<div class="reply-preview"><div class="reply-name">Reply</div><div>${escapeHtml(msg.reply_content || '...')}</div></div>` : ''}
            ${msg.image_url ? `<img class="message-image" src="${msg.image_url}" alt="Image" loading="lazy">` : ''}
            ${isDeleted ?
              `<div class="message-text message-deleted">This message was deleted</div>` :
              `<div class="message-text">${escapeHtml(msg.content)}</div>`
            }
            ${msg.is_edited && !isDeleted ? '<span class="message-edited">edited</span>' : ''}
            <div class="message-meta">
              <span class="message-time">${formatTime(msg.created_at)}</span>
              ${isSent ? renderMessageStatus(msg) : ''}
            </div>
            ${Object.keys(reactionMap).length ? renderReactions(reactionMap) : ''}
          </div>
        </div>
      `;
    });

    return html;
  }

  function renderMessageStatus(msg) {
    if (msg.is_deleted_for_everyone) return '';
    const status = msg.status;
    if (status === 'read') return '<span class="message-status read">✓✓</span>';
    if (status === 'delivered') return '<span class="message-status">✓✓</span>';
    return '<span class="message-status">✓</span>';
  }

  function renderReactions(reactionMap) {
    return '<div class="message-reactions">' +
      Object.entries(reactionMap).map(([emoji, data]) =>
        `<span class="reaction-badge ${data.mine ? 'mine' : ''}" onclick="app.toggleReaction('${emoji}', this.closest('[data-msg-id]').dataset.msgId)">
          <span class="emoji">${emoji}</span><span class="count">${data.count}</span>
        </span>`
      ).join('') + '</div>';
  }

  function renderContextMenu() {
    const msg = state.contextMenuMessage;
    const isSent = msg.sender_id === state.user.id;
    const x = Math.min(msg._x, window.innerWidth - 200);
    const y = Math.min(msg._y, window.innerHeight - 280);

    return `
      <div class="message-context-menu" style="left:${x}px;top:${y}px" onclick="event.stopPropagation()">
        <button class="context-menu-item" onclick="app.replyToMessage('${msg.id}')">
          <span class="icon">↩️</span> Reply
        </button>
        <button class="context-menu-item" onclick="app.reactToMessage('${msg.id}')">
          <span class="icon">😊</span> React
        </button>
        ${isSent && !msg.is_deleted_for_everyone ? `
          <button class="context-menu-item" onclick="app.editMessage('${msg.id}')">
            <span class="icon">✏️</span> Edit
          </button>
          <button class="context-menu-item danger" onclick="app.deleteMessage('${msg.id}', true)">
            <span class="icon">🗑️</span> Delete for everyone
          </button>
        ` : ''}
        <button class="context-menu-item danger" onclick="app.deleteMessage('${msg.id}', false)">
          <span class="icon">🚫</span> Delete for me
        </button>
      </div>
    `;
  }

  function renderEmojiPicker() {
    return `
      <div class="emoji-picker" id="emoji-picker">
        <div class="emoji-grid">
          ${EMOJIS.map(e => `<button class="emoji-item" onclick="app.insertEmoji('${e}')">${e}</button>`).join('')}
        </div>
      </div>
    `;
  }

  function renderTypingIndicator() {
    const el = $('#chat-status');
    if (!el) return;
    const conv = state.activeConversation;
    const typing = state.typingUsers[conv?.id];
    if (typing) {
      el.textContent = 'typing...';
      el.className = 'status typing';
    } else {
      const otherUser = conv?.participants?.find(p => p.id !== state.user.id);
      const isOnline = state.onlineUsers.has(otherUser?.id);
      el.textContent = isOnline ? 'online' : 'offline';
      el.className = `status ${isOnline ? 'online' : ''}`;
    }
  }

  function renderOnlineStatus() {
    renderConversationList();
    const el = $('#chat-status');
    if (el && state.activeConversation) {
      renderTypingIndicator();
    }
  }

  // ========================================
  // CHAT EVENTS
  // ========================================
  function bindChatEvents() {
    loadConversations();
    if (state.activeConversation) loadMessages(state.activeConversation.id);

    // Conversation click
    document.addEventListener('click', handleConvClick);

    // Search
    const searchInput = $('#conv-search');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        const q = searchInput.value.toLowerCase();
        $$('.conversation-item').forEach(el => {
          const name = el.querySelector('.name')?.textContent.toLowerCase() || '';
          el.style.display = name.includes(q) ? '' : 'none';
        });
      });
    }

    // Send message
    const sendBtn = $('#send-btn');
    const msgInput = $('#msg-input');
    if (sendBtn && msgInput) {
      sendBtn.addEventListener('click', sendMessage);
      msgInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendMessage();
        }
      });

      // Auto-resize
      msgInput.addEventListener('input', () => {
        msgInput.style.height = 'auto';
        msgInput.style.height = Math.min(msgInput.scrollHeight, 120) + 'px';

        // Typing indicator
        if (state.activeConversation) {
          socket.emit('typing', { conversationId: state.activeConversation.id });
          clearTimeout(typingTimeout);
          typingTimeout = setTimeout(() => {
            socket.emit('stop_typing', { conversationId: state.activeConversation.id });
          }, 2000);
        }
      });
    }

    // Image upload
    const imgUpload = $('#image-upload');
    if (imgUpload) {
      imgUpload.addEventListener('change', async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const formData = new FormData();
        formData.append('image', file);
        try {
          const data = await api.upload('/api/upload', formData);
          socket.emit('send_message', {
            conversationId: state.activeConversation.id,
            content: '',
            messageType: 'image',
            imageUrl: data.url
          });
        } catch (err) {
          showToast('Failed to upload image', 'error');
        }
        imgUpload.value = '';
      });
    }

    // Emoji toggle
    const emojiToggle = $('#emoji-toggle');
    if (emojiToggle) {
      emojiToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        state.emojiPickerOpen = !state.emojiPickerOpen;
        render();
      });
    }

    // Context menu close
    document.addEventListener('click', () => {
      if (state.contextMenuMessage) {
        state.contextMenuMessage = null;
        const menu = $('.message-context-menu');
        if (menu) menu.remove();
      }
    });
  }

  function handleConvClick(e) {
    const item = e.target.closest('.conversation-item');
    if (item) {
      const convId = item.dataset.convId;
      const conv = state.conversations.find(c => c.id === convId);
      if (conv) {
        state.activeConversation = conv;
        state.mobileShowChat = true;
        loadMessages(conv.id);
        render();
      }
    }
  }

  async function sendMessage() {
    const input = $('#msg-input');
    if (!input || !state.activeConversation) return;

    const content = input.value.trim();
    if (!content) return;

    if (state.editingMessage) {
      socket.emit('edit_message', { messageId: state.editingMessage, content });
      state.editingMessage = null;
      input.placeholder = 'Type a message...';
    } else {
      socket.emit('send_message', {
        conversationId: state.activeConversation.id,
        content,
        replyToId: state.replyTo?.id || null
      });
    }

    input.value = '';
    input.style.height = 'auto';
    state.replyTo = null;
    socket.emit('stop_typing', { conversationId: state.activeConversation.id });
  }

  function scrollToBottom() {
    requestAnimationFrame(() => {
      const area = $('#messages-area');
      if (area) area.scrollTop = area.scrollHeight;
    });
  }

  // ========================================
  // MESSAGE ACTIONS
  // ========================================
  function openContextMenu(e, msgId) {
    e.preventDefault();
    const msg = state.messages.find(m => m.id === msgId);
    if (!msg) return;
    msg._x = e.clientX;
    msg._y = e.clientY;
    state.contextMenuMessage = msg;
    render();
  }

  function replyToMessage(msgId) {
    const msg = state.messages.find(m => m.id === msgId);
    if (msg) {
      state.replyTo = msg;
      state.contextMenuMessage = null;
      render();
      const input = $('#msg-input');
      if (input) input.focus();
    }
  }

  function editMessage(msgId) {
    const msg = state.messages.find(m => m.id === msgId);
    if (!msg) return;
    state.editingMessage = msgId;
    state.contextMenuMessage = null;
    render();
    const input = $('#msg-input');
    if (input) {
      input.value = msg.content;
      input.focus();
      input.placeholder = 'Edit message...';
    }
  }

  function deleteMessage(msgId, forEveryone) {
    socket.emit('delete_message', { messageId: msgId, forEveryone });
    state.contextMenuMessage = null;
    render();
  }

  function toggleReaction(emoji, msgId) {
    socket.emit('react_message', { messageId: msgId, emoji });
  }

  function reactToMessage(msgId) {
    state.contextMenuMessage = null;
    state.emojiPickerOpen = true;
    state._reactToMsg = msgId;
    render();
  }

  function insertEmoji(emoji) {
    if (state._reactToMsg) {
      socket.emit('react_message', { messageId: state._reactToMsg, emoji });
      state._reactToMsg = null;
    } else {
      const input = $('#msg-input');
      if (input) {
        input.value += emoji;
        input.focus();
      }
    }
    state.emojiPickerOpen = false;
    render();
  }

  function cancelReply() {
    state.replyTo = null;
    render();
  }

  function mobileBack() {
    state.mobileShowChat = false;
    render();
  }

  // ========================================
  // STORIES LAYOUT
  // ========================================
  function renderStoriesLayout() {
    return `
      <div class="app-container">
        ${renderSidebarNav()}
        <div class="main-content">
          <div class="stories-bar">
            <div class="story-circle" onclick="app.createStory()">
              <div class="story-ring add-story">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
              </div>
              <span class="story-name">Your Story</span>
            </div>
            ${state.stories.map(s => `
              <div class="story-circle" onclick="app.viewStory('${s.userId}')">
                <div class="story-ring ${s.seen ? 'seen' : ''}">
                  <img src="${avatarUrl(s.userAvatar)}" alt="">
                </div>
                <span class="story-name">${escapeHtml(s.username || s.displayName)}</span>
              </div>
            `).join('')}
          </div>
          <div class="panel-content" style="padding:var(--space-xl)">
            ${!state.stories.length ? `
              <div class="empty-state">
                <div class="empty-icon">📸</div>
                <h3>No stories yet</h3>
                <p>Share a moment with your friends</p>
              </div>
            ` : ''}
          </div>
        </div>
      </div>
      ${renderMobileNav()}
      ${state.storyViewerOpen ? renderStoryViewer() : ''}
    `;
  }

  function renderStoryViewer() {
    const sv = state.storyViewerData;
    if (!sv) return '';

    const stories = sv.stories || [];
    const currentIdx = sv.currentIndex || 0;
    const story = stories[currentIdx];
    if (!story) return '';

    return `
      <div class="story-viewer" onclick="app.closeStoryViewer()">
        <div class="story-progress">
          ${stories.map((s, i) => `<div class="story-progress-bar ${i < currentIdx ? 'done' : ''} ${i === currentIdx ? 'active' : ''}"></div>`).join('')}
        </div>
        <div class="story-header">
          <img class="avatar" src="${avatarUrl(story.userAvatar)}" alt="">
          <div>
            <div class="name">${escapeHtml(story.username || story.displayName)}</div>
            <div class="time">${timeAgo(story.created_at)}</div>
          </div>
        </div>
        <button class="close-story" onclick="event.stopPropagation();app.closeStoryViewer()">✕</button>
        <img class="story-image" src="${story.image_url}" alt="Story">
        <button class="story-nav-btn prev" onclick="event.stopPropagation();app.prevStory()" ${currentIdx === 0 ? 'style="opacity:0.3"' : ''}>◀</button>
        <button class="story-nav-btn next" onclick="event.stopPropagation();app.nextStory()" ${currentIdx === stories.length - 1 ? 'style="opacity:0.3"' : ''}>▶</button>
        <div class="story-reply-input" onclick="event.stopPropagation()">
          <input type="text" placeholder="Reply to story..." id="story-reply-input">
        </div>
      </div>
    `;
  }

  function bindStoriesEvents() {
    loadStories();
  }

  async function viewStory(userId) {
    try {
      const data = await api.get(`/api/stories/user/${userId}`);
      if (data.stories?.length) {
        state.storyViewerData = { stories: data.stories, currentIndex: 0 };
        state.storyViewerOpen = true;
        render();
        socket.emit('view_story', { storyId: data.stories[0].id });
      }
    } catch {
      showToast('Could not load story', 'error');
    }
  }

  function closeStoryViewer() {
    state.storyViewerOpen = false;
    state.storyViewerData = null;
    render();
  }

  function prevStory() {
    if (state.storyViewerData && state.storyViewerData.currentIndex > 0) {
      state.storyViewerData.currentIndex--;
      const story = state.storyViewerData.stories[state.storyViewerData.currentIndex];
      socket.emit('view_story', { storyId: story.id });
      render();
    }
  }

  function nextStory() {
    if (state.storyViewerData && state.storyViewerData.currentIndex < state.storyViewerData.stories.length - 1) {
      state.storyViewerData.currentIndex++;
      const story = state.storyViewerData.stories[state.storyViewerData.currentIndex];
      socket.emit('view_story', { storyId: story.id });
      render();
    } else {
      closeStoryViewer();
    }
  }

  async function createStory() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const formData = new FormData();
      formData.append('story', file);
      try {
        await api.upload('/api/stories', formData);
        showToast('Story posted!', 'success');
        loadStories();
      } catch (err) {
        showToast('Failed to post story', 'error');
      }
    };
    input.click();
  }

  // ========================================
  // DISCOVER LAYOUT
  // ========================================
  function renderDiscoverLayout() {
    return `
      <div class="app-container">
        ${renderSidebarNav()}
        <div class="main-content">
          <div class="discover-page">
            <h2>Discover People</h2>
            <div class="panel-header" style="border:none;padding:0 0 var(--space-lg)">
              <div class="search-bar">
                <span class="search-icon">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                </span>
                <input type="text" id="discover-search" placeholder="Search by name or username...">
              </div>
            </div>
            <div class="discover-grid" id="discover-grid">
              ${state.discoverUsers.length ? state.discoverUsers.map(u => `
                <div class="discover-card">
                  <img class="avatar" src="${avatarUrl(u.avatar)}" alt="">
                  <div class="name">${escapeHtml(u.display_name || u.displayName)}</div>
                  <div class="username">@${escapeHtml(u.username)}</div>
                  ${u.mutual_friends ? `<div class="mutual">${u.mutual_friends} mutual friends</div>` : ''}
                  <div class="discover-card-actions">
                    <button class="friend-action-btn add action-btn" onclick="app.sendFriendRequest('${u.id}', this)">Add Friend</button>
                    <button class="friend-action-btn message action-btn" onclick="app.openConversation('${u.id}')">Message</button>
                  </div>
                </div>
              `).join('') : `
                <div class="empty-state" style="grid-column:1/-1">
                  <div class="empty-icon">🔍</div>
                  <h3>Discover new people</h3>
                  <p>Search and connect with others on WOS CHAT</p>
                </div>
              `}
            </div>
          </div>
        </div>
      </div>
      ${renderMobileNav()}
    `;
  }

  function bindDiscoverEvents() {
    const searchInput = $('#discover-search');
    if (searchInput) {
      searchInput.addEventListener('input', async () => {
        const q = searchInput.value.trim();
        if (q.length >= 2) {
          try {
            state.discoverUsers = await api.get(`/api/search?q=${encodeURIComponent(q)}`);
            const grid = $('#discover-grid');
            if (grid) grid.innerHTML = renderDiscoverGrid();
          } catch { /* ignore */ }
        } else if (q.length === 0) {
          loadDiscover();
        }
      });
    }
  }

  function renderDiscoverGrid() {
    return state.discoverUsers.map(u => `
      <div class="discover-card">
        <img class="avatar" src="${avatarUrl(u.avatar)}" alt="">
        <div class="name">${escapeHtml(u.display_name || u.displayName)}</div>
        <div class="username">@${escapeHtml(u.username)}</div>
        ${u.mutual_friends ? `<div class="mutual">${u.mutual_friends} mutual friends</div>` : ''}
        <div class="discover-card-actions">
          <button class="friend-action-btn add action-btn" onclick="app.sendFriendRequest('${u.id}', this)">Add Friend</button>
          <button class="friend-action-btn message action-btn" onclick="app.openConversation('${u.id}')">Message</button>
        </div>
      </div>
    `).join('');
  }

  async function sendFriendRequest(userId, btn) {
    try {
      await api.post('/api/friend-requests', { receiverId: userId });
      btn.textContent = 'Sent';
      btn.className = 'friend-action-btn pending action-btn';
      socket.emit('friend_request_sent', { receiverId: userId });
      showToast('Friend request sent!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // ========================================
  // FRIENDS LAYOUT
  // ========================================
  function renderFriendsLayout() {
    const requests = state.friendRequests || [];
    const friends = state.friends || [];

    return `
      <div class="app-container">
        ${renderSidebarNav()}
        <div class="secondary-panel" style="width:100%">
          <div class="panel-header">
            <h2>Friends</h2>
          </div>
          <div class="panel-tabs">
            <button class="panel-tab active" id="tab-requests" onclick="app.switchFriendTab('requests')">
              Requests ${requests.length ? `(${requests.length})` : ''}
            </button>
            <button class="panel-tab" id="tab-all" onclick="app.switchFriendTab('all')">All Friends</button>
          </div>
          <div class="panel-content" id="friends-content">
            ${renderFriendRequests()}
          </div>
        </div>
      </div>
      ${renderMobileNav()}
    `;
  }

  function renderFriendRequests() {
    const requests = state.friendRequests || [];
    if (!requests.length) {
      return `
        <div class="empty-state">
          <div class="empty-icon">🤝</div>
          <h3>No friend requests</h3>
          <p>Pending requests will appear here</p>
        </div>
      `;
    }

    return requests.map(r => `
      <div class="user-card">
        <img class="avatar" src="${avatarUrl(r.avatar)}" alt="">
        <div class="user-info">
          <div class="name">${escapeHtml(r.display_name || r.displayName)}</div>
          <div class="username">@${escapeHtml(r.username)}</div>
        </div>
        <button class="friend-action-btn accept" onclick="app.acceptFriendRequest('${r.id}', '${r.requestId}', this)">Accept</button>
        <button class="friend-action-btn pending" style="background:var(--bg-tertiary);color:var(--text-tertiary)" onclick="app.declineFriendRequest('${r.requestId}', this)">Decline</button>
      </div>
    `).join('');
  }

  function renderAllFriends() {
    const friends = state.friends || [];
    if (!friends.length) {
      return `
        <div class="empty-state">
          <div class="empty-icon">👥</div>
          <h3>No friends yet</h3>
          <p>Discover people to make new friends</p>
        </div>
      `;
    }

    return friends.map(f => `
      <div class="user-card" onclick="app.openConversation('${f.id}')">
        <div class="avatar-wrapper" style="position:relative">
          <img class="avatar" src="${avatarUrl(f.avatar)}" alt="">
          ${state.onlineUsers.has(f.id) ? '<div class="online-dot"></div>' : ''}
        </div>
        <div class="user-info">
          <div class="name">${escapeHtml(f.display_name || f.displayName)}</div>
          <div class="username">@${escapeHtml(f.username)}</div>
        </div>
      </div>
    `).join('');
  }

  function switchFriendTab(tab) {
    $$('.panel-tab').forEach(t => t.classList.remove('active'));
    const tabEl = $(`#tab-${tab === 'requests' ? 'requests' : 'all'}`);
    if (tabEl) tabEl.classList.add('active');

    const content = $('#friends-content');
    if (content) {
      content.innerHTML = tab === 'requests' ? renderFriendRequests() : renderAllFriends();
    }
  }

  async function acceptFriendRequest(userId, requestId, btn) {
    try {
      await api.put(`/api/friend-requests/${requestId}`, { action: 'accept' });
      btn.textContent = 'Friends ✓';
      btn.className = 'friend-action-btn friends';
      showToast('Friend request accepted!', 'success');
      loadFriendRequests();
      loadFriends();
      loadConversations();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function declineFriendRequest(requestId, btn) {
    try {
      await api.put(`/api/friend-requests/${requestId}`, { action: 'decline' });
      btn.closest('.user-card')?.remove();
      showToast('Request declined');
      loadFriendRequests();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function openConversation(userId) {
    try {
      const conv = await api.post('/api/conversations', { participantId: userId });
      state.activeConversation = conv;
      navigate('chat');
      state.mobileShowChat = true;
    } catch (err) {
      showToast('Could not start conversation', 'error');
    }
  }

  function bindFriendsEvents() {
    loadFriends();
    loadFriendRequests();
  }

  // ========================================
  // NOTIFICATIONS LAYOUT
  // ========================================
  function renderNotificationsLayout() {
    return `
      <div class="app-container">
        ${renderSidebarNav()}
        <div class="secondary-panel" style="width:100%">
          <div class="panel-header" style="display:flex;justify-content:space-between;align-items:center">
            <h2>Notifications</h2>
            <button class="icon-btn" onclick="app.markAllRead()" title="Mark all as read">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="20 6 9 17 4 12"/></svg>
            </button>
          </div>
          <div class="panel-content" id="notif-list">
            ${renderNotificationList()}
          </div>
        </div>
      </div>
      ${renderMobileNav()}
    `;
  }

  function renderNotificationList() {
    if (!state.notifications.length) {
      return `
        <div class="empty-state">
          <div class="empty-icon">🔔</div>
          <h3>No notifications</h3>
          <p>You're all caught up!</p>
        </div>
      `;
    }

    return state.notifications.map(n => {
      const iconClass = n.type === 'friend_request' ? 'friend' : n.type === 'message' ? 'message' : 'story';
      const icon = n.type === 'friend_request' ? '👤' : n.type === 'message' ? '💬' : '📸';

      return `
        <div class="notification-item ${n.is_read ? '' : 'unread'}" onclick="app.handleNotification('${n.type}', '${n.reference_id || ''}')">
          <div class="notif-icon ${iconClass}">${icon}</div>
          <div class="notif-content">
            <div class="notif-title">${escapeHtml(n.title)}</div>
            <div class="notif-body">${escapeHtml(n.body)}</div>
          </div>
          <span class="notif-time">${timeAgo(n.created_at)}</span>
        </div>
      `;
    }).join('');
  }

  function handleNotification(type, refId) {
    if (type === 'friend_request') navigate('friends');
    else if (type === 'message') navigate('chat');
    else if (type === 'story') navigate('stories');
  }

  async function markAllRead() {
    try {
      await api.put('/api/notifications/read-all');
      state.notifications.forEach(n => n.is_read = 1);
      render();
    } catch { /* ignore */ }
  }

  function bindNotificationEvents() {
    loadNotifications();
  }

  // ========================================
  // PROFILE LAYOUT
  // ========================================
  function renderProfileLayout() {
    const u = state.user;
    return `
      <div class="app-container">
        ${renderSidebarNav()}
        <div class="main-content">
          <div class="profile-page">
            <div class="profile-banner"></div>
            <div class="profile-info-card">
              <div style="display:flex;align-items:flex-end;gap:var(--space-lg)">
                <img class="profile-avatar-large" src="${avatarUrl(u.avatar)}" alt="">
                <div>
                  <button class="friend-action-btn add" onclick="app.editProfile()">Edit Profile</button>
                </div>
              </div>
              <div class="profile-details" style="margin-top:var(--space-lg)">
                <h1>${escapeHtml(u.display_name || u.displayName)}</h1>
                <div class="username">@${escapeHtml(u.username)}</div>
                <div class="bio">${escapeHtml(u.bio || 'No bio yet')}</div>
              </div>
              <div class="profile-stats">
                <div class="stat"><div class="number">${state.friends.length || 0}</div><div class="label">Friends</div></div>
              </div>
            </div>
          </div>
        </div>
      </div>
      ${renderMobileNav()}
    `;
  }

  function editProfile() {
    const u = state.user;
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal">
        <div class="modal-header"><h3>Edit Profile</h3></div>
        <div class="modal-body">
          <div class="form-group">
            <label>Display Name</label>
            <input type="text" class="form-input" id="edit-name" value="${escapeHtml(u.display_name || u.displayName || '')}">
          </div>
          <div class="form-group">
            <label>Bio</label>
            <textarea class="form-input" id="edit-bio" rows="3" style="resize:vertical">${escapeHtml(u.bio || '')}</textarea>
          </div>
          <div class="form-group">
            <label>Avatar</label>
            <input type="file" accept="image/*" id="edit-avatar" class="form-input" style="padding:8px">
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn-secondary" onclick="this.closest('.modal-overlay').remove()">Cancel</button>
          <button class="btn-primary" style="width:auto" onclick="app.saveProfile()">Save</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  }

  async function saveProfile() {
    const displayName = $('#edit-name').value.trim();
    const bio = $('#edit-bio').value.trim();
    const avatarInput = $('#edit-avatar');

    try {
      if (avatarInput?.files?.[0]) {
        const formData = new FormData();
        formData.append('displayName', displayName);
        formData.append('bio', bio);
        formData.append('avatar', avatarInput.files[0]);
        await api.upload('/api/profile', formData, 'PUT');
      } else {
        await api.put('/api/profile', { displayName, bio });
      }
      await loadMe();
      showToast('Profile updated!', 'success');
      const overlay = $('.modal-overlay');
      if (overlay) overlay.remove();
      render();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function bindProfileEvents() {
    loadFriends();
  }

  // ========================================
  // SETTINGS LAYOUT
  // ========================================
  function renderSettingsLayout() {
    const isDark = state.settings.theme === 'dark';

    return `
      <div class="app-container">
        ${renderSidebarNav()}
        <div class="main-content">
          <div class="settings-page">
            <h1>Settings</h1>

            <div class="settings-section">
              <h2>Appearance</h2>
              <div class="settings-item">
                <div>
                  <div class="label">Dark Mode</div>
                  <div class="description">Use dark theme throughout the app</div>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" ${isDark ? 'checked' : ''} onchange="app.toggleTheme()">
                  <span class="toggle-slider"></span>
                </label>
              </div>
            </div>

            <div class="settings-section">
              <h2>Notifications</h2>
              <div class="settings-item">
                <div>
                  <div class="label">Push Notifications</div>
                  <div class="description">Receive notifications for messages and friend requests</div>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" ${state.settings.notifications ? 'checked' : ''} onchange="app.toggleNotifications()">
                  <span class="toggle-slider"></span>
                </label>
              </div>
            </div>

            <div class="settings-section">
              <h2>Privacy</h2>
              <div class="settings-item">
                <div>
                  <div class="label">Online Status</div>
                  <div class="description">Show when you're online</div>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" checked onchange="app.togglePrivacy('showOnlineStatus', this.checked)">
                  <span class="toggle-slider"></span>
                </label>
              </div>
              <div class="settings-item">
                <div>
                  <div class="label">Read Receipts</div>
                  <div class="description">Let others know when you've read their messages</div>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" checked onchange="app.togglePrivacy('showReadReceipts', this.checked)">
                  <span class="toggle-slider"></span>
                </label>
              </div>
              <div class="settings-item">
                <div>
                  <div class="label">Who Can Message Me</div>
                </div>
                <select class="settings-select" onchange="app.updatePrivacy('whoCanMessage', this.value)">
                  <option value="everyone">Everyone</option>
                  <option value="friends" selected>Friends Only</option>
                </select>
              </div>
            </div>

            <div class="settings-section">
              <h2>Account</h2>
              <div class="settings-item">
                <div>
                  <div class="label">Change Password</div>
                </div>
                <button class="btn-secondary" onclick="app.changePassword()">Change</button>
              </div>
              <div class="settings-item">
                <div>
                  <div class="label" style="color:var(--error)">Delete Account</div>
                  <div class="description">This action cannot be undone</div>
                </div>
                <button class="danger-btn" onclick="app.deleteAccount()">Delete</button>
              </div>
            </div>

            <div class="settings-section">
              <h2>About</h2>
              <div class="settings-item">
                <div><div class="label">WOS CHAT v1.0</div></div>
              </div>
            </div>
          </div>
        </div>
      </div>
      ${renderMobileNav()}
    `;
  }

  function toggleTheme() {
    state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.settings.theme);
    localStorage.setItem('wos-theme', state.settings.theme);
    render();
  }

  function toggleNotifications() {
    state.settings.notifications = !state.settings.notifications;
  }

  async function togglePrivacy(key, value) {
    try {
      await api.put('/api/privacy-settings', { [key]: value ? 1 : 0 });
    } catch { /* ignore */ }
  }

  async function updatePrivacy(key, value) {
    try {
      await api.put('/api/privacy-settings', { [key]: value });
    } catch { /* ignore */ }
  }

  function changePassword() {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal">
        <div class="modal-header"><h3>Change Password</h3></div>
        <div class="modal-body">
          <div class="form-group">
            <label>Current Password</label>
            <input type="password" class="form-input" id="current-pw" required>
          </div>
          <div class="form-group">
            <label>New Password</label>
            <input type="password" class="form-input" id="new-pw" required minlength="6">
          </div>
          <div class="form-group">
            <label>Confirm New Password</label>
            <input type="password" class="form-input" id="confirm-pw" required>
          </div>
          <div id="pw-error" class="form-error" style="display:none"></div>
        </div>
        <div class="modal-footer">
          <button class="btn-secondary" onclick="this.closest('.modal-overlay').remove()">Cancel</button>
          <button class="btn-primary" style="width:auto" onclick="app.submitChangePassword()">Update</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
  }

  async function submitChangePassword() {
    const current = $('#current-pw').value;
    const newPw = $('#new-pw').value;
    const confirm = $('#confirm-pw').value;
    const errEl = $('#pw-error');

    if (newPw !== confirm) {
      errEl.textContent = 'Passwords do not match';
      errEl.style.display = 'block';
      return;
    }

    try {
      await api.put('/api/change-password', { currentPassword: current, newPassword: newPw });
      showToast('Password updated!', 'success');
      $('.modal-overlay')?.remove();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.style.display = 'block';
    }
  }

  async function deleteAccount() {
    if (!confirm('Are you sure? This cannot be undone.')) return;
    try {
      await api.del('/api/account');
      state.user = null;
      state.token = null;
      if (socket) socket.disconnect();
      navigate('auth');
      showToast('Account deleted');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function bindSettingsEvents() {
    // Theme from localStorage
    const savedTheme = localStorage.getItem('wos-theme');
    if (savedTheme) {
      state.settings.theme = savedTheme;
      document.documentElement.setAttribute('data-theme', savedTheme);
    } else if (window.matchMedia('(prefers-color-scheme: light)').matches) {
      state.settings.theme = 'light';
      document.documentElement.setAttribute('data-theme', 'light');
    }
  }

  // ========================================
  // INIT
  // ========================================
  async function init() {
    // Apply saved theme
    const savedTheme = localStorage.getItem('wos-theme');
    if (savedTheme) {
      state.settings.theme = savedTheme;
      document.documentElement.setAttribute('data-theme', savedTheme);
    } else if (window.matchMedia('(prefers-color-scheme: light)').matches) {
      state.settings.theme = 'light';
      document.documentElement.setAttribute('data-theme', 'light');
    }

    await loadMe();
    if (state.user) {
      connectSocket();
      navigate('chat');
    } else {
      navigate('auth');
    }
  }

  // ========================================
  // PUBLIC API
  // ========================================
  window.app = {
    navigate,
    mobileBack,
    openContextMenu,
    replyToMessage,
    editMessage,
    deleteMessage,
    toggleReaction,
    reactToMessage,
    insertEmoji,
    cancelReply,
    sendFriendRequest,
    acceptFriendRequest,
    declineFriendRequest,
    switchFriendTab,
    openConversation,
    viewStory,
    closeStoryViewer,
    prevStory,
    nextStory,
    createStory,
    handleNotification,
    markAllRead,
    editProfile,
    saveProfile,
    toggleTheme,
    toggleNotifications,
    togglePrivacy,
    updatePrivacy,
    changePassword,
    submitChangePassword,
    deleteAccount
  };

  init();

})();