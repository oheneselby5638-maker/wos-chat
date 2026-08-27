const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const db = require('./db');
const { v4: uuidv4 } = require('uuid');

const JWT_SECRET = process.env.JWT_SECRET || 'wos_chat_super_secret_key';
const JWT_EXPIRES = process.env.JWT_EXPIRES_IN || '7d';

function generateToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username, email: user.email },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES }
  );
}

function hashPassword(password) {
  return bcrypt.hashSync(password, 12);
}

function comparePassword(password, hash) {
  return bcrypt.compareSync(password, hash);
}

function authMiddleware(req, res, next) {
  const token = req.cookies?.token || req.headers.authorization?.replace('Bearer ', '');
  if (!token) {
    return res.status(401).json({ error: 'Please log in to continue' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = db.prepare('SELECT id, username, display_name, email, avatar, bio, is_online FROM users WHERE id = ?').get(decoded.id);
    if (!user) {
      return res.status(401).json({ error: 'Account not found. Please log in again.' });
    }
    req.user = user;
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Your session has expired. Please log in again.' });
    }
    return res.status(401).json({ error: 'Invalid authentication. Please log in again.' });
  }
}

function signup(req, res) {
  const { username, displayName, email, password, confirmPassword } = req.body;

  // Validation
  const errors = [];
  if (!username || username.length < 3) errors.push('Username must be at least 3 characters');
  if (!username || !/^[a-zA-Z0-9_]+$/.test(username)) errors.push('Username can only contain letters, numbers, and underscores');
  if (!displayName || displayName.length < 1) errors.push('Display name is required');
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push('Please enter a valid email address');
  if (!password || password.length < 6) errors.push('Password must be at least 6 characters');
  if (password !== confirmPassword) errors.push('Passwords do not match');

  if (errors.length > 0) {
    return res.status(400).json({ error: errors[0] });
  }

  // Check existing
  const existingUser = db.prepare('SELECT id FROM users WHERE username = ? OR email = ?').get(username, email);
  if (existingUser) {
    return res.status(400).json({ error: 'Username or email already taken' });
  }

  const id = uuidv4();
  const passwordHash = hashPassword(password);
  const avatar = '/uploads/avatars/default.svg';

  const insertUser = db.prepare(
    'INSERT INTO users (id, username, display_name, email, password_hash, avatar) VALUES (?, ?, ?, ?, ?, ?)'
  );
  const insertPrivacy = db.prepare(
    'INSERT INTO privacy_settings (user_id) VALUES (?)'
  );

  const transaction = db.transaction(() => {
    insertUser.run(id, username, displayName, email, passwordHash, avatar);
    insertPrivacy.run(id);
  });

  try {
    transaction();
    const token = generateToken({ id, username, email });
    res.cookie('token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      maxAge: 7 * 24 * 60 * 60 * 1000,
      sameSite: 'lax'
    });
    res.json({
      message: 'Account created successfully',
      token,
      user: { id, username, displayName, email, avatar }
    });
  } catch (err) {
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}

function login(req, res) {
  const { email, password } = req.body;

  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user) {
    return res.status(400).json({ error: 'No account found with this email' });
  }

  if (!comparePassword(password, user.password_hash)) {
    return res.status(400).json({ error: 'Incorrect password' });
  }

  // Update online status
  db.prepare('UPDATE users SET is_online = 1, last_seen = datetime("now") WHERE id = ?').run(user.id);

  const token = generateToken(user);
  res.cookie('token', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    sameSite: 'lax'
  });

  res.json({
    message: 'Welcome back!',
    token,
    user: {
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      email: user.email,
      avatar: user.avatar,
      bio: user.bio
    }
  });
}

function logout(req, res) {
  if (req.user) {
    db.prepare('UPDATE users SET is_online = 0, last_seen = datetime("now") WHERE id = ?').run(req.user.id);
  }
  res.clearCookie('token');
  res.json({ message: 'Logged out successfully' });
}

function forgotPassword(req, res) {
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: 'Please enter your email address' });

  const user = db.prepare('SELECT id, username, email FROM users WHERE email = ?').get(email);
  if (!user) {
    // Don't reveal whether email exists
    return res.json({ message: 'If an account exists with this email, you will receive a reset link.' });
  }

  const resetToken = uuidv4();
  const expires = new Date(Date.now() + 3600000).toISOString();
  db.prepare('UPDATE users SET reset_token = ?, reset_token_expires = ? WHERE id = ?').run(resetToken, expires, user.id);

  // In production, send email. For now, return token for demo.
  res.json({
    message: 'If an account exists with this email, you will receive a reset link.',
    resetToken // Remove in production
  });
}

function resetPassword(req, res) {
  const { token, password, confirmPassword } = req.body;

  if (!token || !password) return res.status(400).json({ error: 'Token and new password are required' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });
  if (password !== confirmPassword) return res.status(400).json({ error: 'Passwords do not match' });

  const user = db.prepare('SELECT id FROM users WHERE reset_token = ? AND reset_token_expires > datetime("now")').get(token);
  if (!user) return res.status(400).json({ error: 'Reset link has expired. Please request a new one.' });

  const hash = hashPassword(password);
  db.prepare('UPDATE users SET password_hash = ?, reset_token = NULL, reset_token_expires = NULL WHERE id = ?').run(hash, user.id);

  res.json({ message: 'Password updated successfully. Please log in.' });
}

function changePassword(req, res) {
  const { currentPassword, newPassword, confirmPassword } = req.body;

  if (!currentPassword || !newPassword) return res.status(400).json({ error: 'All fields are required' });
  if (newPassword.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' });
  if (newPassword !== confirmPassword) return res.status(400).json({ error: 'Passwords do not match' });

  const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!comparePassword(currentPassword, user.password_hash)) {
    return res.status(400).json({ error: 'Current password is incorrect' });
  }

  const hash = hashPassword(newPassword);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, req.user.id);

  res.json({ message: 'Password changed successfully' });
}

function deleteAccount(req, res) {
  const { password } = req.body;
  if (!password) return res.status(400).json({ error: 'Please confirm your password' });

  const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!comparePassword(password, user.password_hash)) {
    return res.status(400).json({ error: 'Incorrect password' });
  }

  db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
  res.clearCookie('token');
  res.json({ message: 'Account deleted successfully' });
}

module.exports = {
  generateToken,
  hashPassword,
  comparePassword,
  authMiddleware,
  signup,
  login,
  logout,
  forgotPassword,
  resetPassword,
  changePassword,
  deleteAccount
};