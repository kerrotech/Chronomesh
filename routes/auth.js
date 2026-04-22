/**
 * Auth Routes — Placeholder for Google OAuth
 *
 * To implement Google authentication:
 * 1. npm install passport passport-google-oauth20 express-session
 * 2. Configure Google OAuth credentials in Google Cloud Console
 * 3. Set up passport strategy with your Google Workspace domain
 * 4. Replace these placeholder routes with real passport.authenticate() calls
 */

const express = require('express');
const router = express.Router();

// GET /auth/login — Placeholder: would redirect to Google OAuth consent screen
router.get('/login', (req, res) => {
  // TODO: Replace with passport.authenticate('google', { scope: ['profile', 'email'] })
  res.redirect('/');
});

// GET /auth/callback — Placeholder: Google OAuth callback
router.get('/callback', (req, res) => {
  // TODO: Replace with passport.authenticate('google', { failureRedirect: '/auth/login' })
  res.redirect('/');
});

// GET /auth/logout — Placeholder: destroy session and redirect
router.get('/logout', (req, res) => {
  // TODO: req.logout() and req.session.destroy()
  res.redirect('/');
});

module.exports = router;
