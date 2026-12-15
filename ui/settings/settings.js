// The signed-in person's settings: saved to their account, with a copy in this
// browser so the right theme shows before the server answers.

import { api } from '../data/client.js';
import { Emitter } from '../lib/emitter.js';
import { applyAppearance } from './appearance.js';
import { DEFAULTS, sanitizeSettings } from './schema.js';

const APPEARANCE_KEY = 'coax.appearance';
const NETWORK_KEY = 'coax.network';

class Settings extends Emitter {
  values = sanitizeSettings(DEFAULTS);
  /** Where the server thinks we are: 'lan' or 'remote'. */
  detected = 'lan';
  #timer = 0;

  /** Before sign-in: whatever this browser showed last. */
  restoreAppearance() {
    try {
      this.values = sanitizeSettings(JSON.parse(localStorage.getItem(APPEARANCE_KEY)));
    } catch {
      this.values = sanitizeSettings(DEFAULTS);
    }
    applyAppearance(this.values);
  }

  async load(account) {
    this.detected = account.network;
    const { settings } = await api.settings();
    this.values = sanitizeSettings(settings ?? DEFAULTS);
    this.#apply();
  }

  update(changes) {
    this.values = sanitizeSettings({ ...this.values, ...changes });
    this.#apply();
    this.emit('change', changes);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      api.saveSettings(this.values).catch((error) => this.emit('error', `Settings were not saved: ${error.message}`));
    }, 400);
  }

  #apply() {
    applyAppearance(this.values);
    try {
      localStorage.setItem(APPEARANCE_KEY, JSON.stringify(this.values));
    } catch {
      // Private browsing: the theme will just load a moment later.
    }
  }

  /** 'auto', 'lan' or 'remote'. Belongs to this device, not the account. */
  get networkChoice() {
    return localStorage.getItem(NETWORK_KEY) ?? 'auto';
  }

  set networkChoice(value) {
    if (value === 'auto') localStorage.removeItem(NETWORK_KEY);
    else localStorage.setItem(NETWORK_KEY, value);
    this.emit('change', { quality: this.values.quality });
  }

  get network() {
    return this.networkChoice === 'auto' ? this.detected : this.networkChoice;
  }

  /** The quality setting in force right now. */
  get quality() {
    return this.values.quality[this.network];
  }
}

export const settings = new Settings();
