# WOS CHAT — Professional Social Chat Platform

A full-stack real-time social chat application built with vanilla JavaScript, Node.js, Express, Socket.io, and SQLite.

## ✨ Features

- **Authentication** — Register, login, JWT cookie-based auth
- **Profiles** — Avatar upload, bio, status editing
- **Friends** — Send/accept/remove friend requests, mutual friends
- **Real-time 1-on-1 Chat** — Emoji reactions, reply, edit, delete, read receipts, typing indicators, image sharing
- **Stories** — 24-hour expiring story posts with image uploads
- **Notifications** — Friend requests, messages, reactions, mentions
- **Discover People** — Browse and add friends, message directly
- **Privacy** — Block, unblock, report users
- **Settings** — Dark/Light mode toggle, account, privacy, notifications
- **Responsive** — Mobile-first with bottom tab nav, desktop sidebar nav
- **Accessibility** — ARIA labels, keyboard navigation, focus management
- **Micro-interactions** — Smooth transitions, hover effects, loading/empty/error states

## 🚀 Quick Start

### Prerequisites
- Node.js v16+
- npm

### Install & Run

```bash
# Navigate to the project directory
cd wos-chat

# Install dependencies
npm install

# Start the server
npm start
```

The app will be running at **http://localhost:3000**

### Environment Variables

A `.env` file is included with defaults:
- `PORT` — Server port (default: 3000)
- `JWT_SECRET` — Change this to a strong random string in production!
- `NODE_ENV` — Set to `production` for deployed instances

> ⚠️ **Important**: Change `JWT_SECRET` before deploying to production.

## 📁 Project Structure

```
wos-chat/
├── server/
│   ├── index.js        # Express + Socket.io entry point
│   ├── db.js           # SQLite database schema & helpers
│   ├── auth.js         # Authentication middleware & routes
│   ├── api.js          # REST API endpoints
│   └── socket.js       # Real-time Socket.io handlers
├── public/
│   ├── index.html      # Single-page HTML shell
│   ├── css/
│   │   └── style.css   # Full stylesheet (dark/light mode)
│   ├── js/
│   │   └── app.js      # Frontend SPA application
│   └── favicon.svg     # WOS CHAT logo
├── uploads/            # User uploads (created on startup)
│   ├── avatars/
│   ├── stories/
│   └── chat/
├── .env
├── package.json
└── README.md
```

## 🎨 Design

- **Brand**: WOS CHAT — dark navy (#0F0F1A), blue-to-magenta gradient (#6C63FF → #FF6B9D)
- **Accent**: #00D4AA (teal)
- **Logo**: Speech bubble in the "O"
- **Default**: Dark mode with system theme detection
- **Layout**: Mobile-first, responsive across all devices

## 🔒 Security

- httpOnly cookie-based JWT authentication
- Image-only uploads with 5MB size limit
- UUID-based filenames for uploaded files
- No secrets or tokens exposed to the frontend
- Friendly error messages (never technical details)

## Tech Stack

- **Frontend**: Vanilla JavaScript (no framework), CSS custom properties, Socket.io client
- **Backend**: Express.js, Socket.io, better-sqlite3
- **Auth**: JSON Web Tokens (httpOnly cookies), bcrypt password hashing
- **Uploads**: Multer (image-only, 5MB limit)
- **Database**: SQLite (serverless, zero-config)

## License

MIT
