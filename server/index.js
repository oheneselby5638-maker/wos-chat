require('dotenv').config();
const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const http = require('http');

const app = express();
const server = http.createServer(app);

const { setupSocket } = require('./socket');
const apiRouter = require('./api');

// Ensure upload directories exist
const uploadsBase = path.join(__dirname, '..', 'public', 'uploads');
['avatars', 'stories', 'chat'].forEach(dir => {
  const dirPath = path.join(uploadsBase, dir);
  fs.mkdirSync(dirPath, { recursive: true });
});

// Middleware
app.use(cors({ origin: '*', credentials: true }));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Serve static files
app.use('/uploads', express.static(path.join(__dirname, '..', 'public', 'uploads')));
app.use(express.static(path.join(__dirname, '..', 'public')));

// API routes
app.use(apiRouter);

// SPA fallback - serve index.html for all non-API routes
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/')) return;
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// Error handler
app.use((err, req, res, next) => {
  if (err.code === 'LIMIT_FILE_SIZE' || (err instanceof Error && err.message === 'File too large')) {
    return res.status(400).json({ error: 'File is too large. Maximum size is 5MB.' });
  }
  if (err.message === 'Only image files are allowed') {
    return res.status(400).json({ error: 'Only image files (JPG, PNG, GIF, WebP) are allowed.' });
  }
  console.error('Server Error:', err.message);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

// Setup Socket.io
const io = setupSocket(server);

// Clean up expired stories periodically
setInterval(() => {
  try {
    const db = require('./db');
    const expired = db.prepare('SELECT id, image_url FROM stories WHERE expires_at <= datetime("now")').all();
    if (expired.length > 0) {
      expired.forEach(s => {
        const fullPath = path.join(uploadsBase, '..', s.image_url);
        if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
      });
      db.prepare('DELETE FROM stories WHERE expires_at <= datetime("now")').run();
      console.log(`Cleaned up ${expired.length} expired stories`);
    }
  } catch (err) {
    console.error('Story cleanup error:', err.message);
  }
}, 60000); // Every minute

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`\n🚀 WOS CHAT Server running on http://localhost:${PORT}`);
  console.log(`📱 Open in your browser to start chatting!\n`);
});