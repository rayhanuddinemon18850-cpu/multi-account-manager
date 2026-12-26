'use strict';

// Service presets shown in the Add/Edit account form. URLs are the services'
// main web entry points; the user can override the start URL per account.
const PRESETS = [
  { id: 'muse', name: 'Muse', url: 'https://muse.ai', color: '#7c5cff' },
  { id: 'claude', name: 'Claude', url: 'https://claude.ai', color: '#d97757' },
  { id: 'google', name: 'Google', url: 'https://accounts.google.com', color: '#4285f4' },
  { id: 'gmail', name: 'Gmail', url: 'https://mail.google.com', color: '#ea4335' },
  { id: 'cartesia', name: 'Cartesia', url: 'https://play.cartesia.ai', color: '#0ea5a4' },
  { id: 'fish-audio', name: 'Fish Audio', url: 'https://fish.audio', color: '#2563eb' },
  { id: 'facebook', name: 'Facebook', url: 'https://www.facebook.com', color: '#1877f2' },
  { id: 'custom', name: 'Custom URL', url: '', color: '#64748b' },
];

function presetById(id) {
  return PRESETS.find((p) => p.id === id) || PRESETS[PRESETS.length - 1];
}

module.exports = { PRESETS, presetById };
