/**
 * Twiggy Genie — Global configuration
 * ------------------------------------------------------------------
 * MOCK_MODE = true  → the app runs fully client-side against a
 *                     realistic mock API (see js/api.js + mocks/demo-data.js).
 * MOCK_MODE = false → point API_BASE_URL at your real backend and the
 *                     same api.* interface will hit it over HTTP.
 */
const _API_HOST = (typeof window !== 'undefined' && window.location && window.location.hostname)
  ? window.location.hostname
  : '127.0.0.1';
const _API_BASE = (typeof window !== 'undefined' && window.location && window.location.port === '8000')
  ? `${window.location.origin}/api`
  : `http://${_API_HOST}:8000/api`;

const CONFIG = {
  APP_NAME: 'Twiggy Genie',
  APP_TAGLINE: 'Crave. Tap. Eat.',
  API_BASE_URL: 'https://twiggy-genie-food-delivery-mcp-web.onrender.com/api',
  MOCK_MODE: false,
  MOCK_LATENCY: [200, 550],          // simulated network latency (ms)
  TOKEN_KEY: 'fh_token',
  USER_KEY: 'fh_user',
  CART_KEY: 'fh_cart',
  DB_KEY: 'fh_db_v1',
  SESSION_TTL_HOURS: 12,
  CURRENCY: '\u20B9',
  FREE_DELIVERY_ABOVE: 499,
  DELIVERY_FEE: 30,
  PLATFORM_FEE: 10,
  GST_PERCENT: 5,
  RIDER_PAYOUT_PER_ORDER: 40,
};
