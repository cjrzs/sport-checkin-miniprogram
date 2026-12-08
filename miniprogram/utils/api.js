// miniprogram/utils/api.js
// 对接自建 Python (FastAPI) + PostgreSQL 后端服务

const OPENID_KEY = 'sport.openid';
const API_BASE_KEY = 'sport.apiBaseUrl';
const ALLOW_DEVTOOLS_PROD_WRITE_KEY = 'sport.allowDevtoolsProdWrite';
const PROD_API_BASE_URL = 'https://sport.whisperer.top';
const LOCAL_API_BASE_URL = 'http://127.0.0.1:8010';
const DEVTOOLS_BLOCKED_WRITE_PREFIXES = [
  '/api/user/profile',
  '/api/checkins',
  '/api/group-card/',
  '/api/teams',
  '/api/official-group/'
];
let inflightLoginPromise = null;

function isDevtools() {
  try {
    if (typeof wx.getDeviceInfo === 'function') {
      const info = wx.getDeviceInfo();
      if (info && info.platform) return info.platform === 'devtools';
    }
    if (typeof wx.getSystemInfoSync === 'function') {
      const info = wx.getSystemInfoSync();
      return Boolean(info && info.platform === 'devtools');
    }
  } catch (err) {
    // ignore
  }
  return false;
}

function isProductionUrl(url) {
  const normalized = String(url || '').trim().toLowerCase().replace(/\/$/, '');
  return normalized === PROD_API_BASE_URL || normalized.includes('sport.whisperer.top');
}

function getApiBaseUrl() {
  const stored = wx.getStorageSync(API_BASE_KEY);
  if (stored) return String(stored).trim().replace(/\/$/, '');

  // 开发者工具默认连接本地后端，防止调试时误写入线上生产数据库
  if (isDevtools()) {
    return LOCAL_API_BASE_URL;
  }

  const app = typeof getApp === 'function' ? getApp() : null;
  if (app && app.globalData && app.globalData.apiBaseUrl) {
    return String(app.globalData.apiBaseUrl).trim().replace(/\/$/, '');
  }
  return PROD_API_BASE_URL;
}

function setApiBaseUrl(url, options) {
  const normalized = String(url || '').trim().replace(/\/$/, '');
  if (normalized) {
    wx.setStorageSync(API_BASE_KEY, normalized);
  } else {
    wx.removeStorageSync(API_BASE_KEY);
  }
  if (!options || !options.preserveProdWriteFlag) {
    wx.removeStorageSync(ALLOW_DEVTOOLS_PROD_WRITE_KEY);
  }
  inflightLoginPromise = null;
  const app = typeof getApp === 'function' ? getApp() : null;
  if (app && app.globalData) {
    app.globalData.apiBaseUrl = getApiBaseUrl();
  }
  return getApiBaseUrl();
}

function isDevtoolsProdWriteBlocked() {
  if (!isDevtools()) return false;
  if (!isProductionUrl(getApiBaseUrl())) return false;
  return wx.getStorageSync(ALLOW_DEVTOOLS_PROD_WRITE_KEY) !== true;
}

function getEnvSummary() {
  const devtools = isDevtools();
  const apiBaseUrl = getApiBaseUrl();
  const isProd = isProductionUrl(apiBaseUrl);
  return {
    isDevtools: devtools,
    apiBaseUrl,
    isProd,
    writeBlocked: isDevtoolsProdWriteBlocked()
  };
}

function request(path, options) {
  const cfg = options || {};
  const method = String(cfg.method || 'GET').toUpperCase();
  const cleanPath = String(path || '').split('?')[0];

  const isBlockedWritePath = DEVTOOLS_BLOCKED_WRITE_PREFIXES.some(
    prefix => cleanPath === prefix || cleanPath.startsWith(prefix)
  );
  if (isDevtoolsProdWriteBlocked() && method !== 'GET' && isBlockedWritePath) {
    const err = new Error('开发者工具已开启生产只读保护，已拦截写入线上数据');
    err.code = 'DEVTOOLS_PROD_WRITE_BLOCKED';
    return Promise.reject(err);
  }

  const url = `${getApiBaseUrl()}${path}`;
  return new Promise((resolve, reject) => {
    wx.request({
      url,
      method,
      data: cfg.data || {},
      timeout: cfg.timeout || 10000,
      header: {
        'Content-Type': 'application/json',
        ...(cfg.header || {})
      },
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(res.data || {});
          return;
        }
        const detail = (res.data && (res.data.detail || res.data.error)) || `请求失败(${res.statusCode})`;
        reject(new Error(detail));
      },
      fail(err) {
        reject(new Error((err && err.errMsg) || '网络连接失败'));
      }
    });
  });
}

function getCachedOpenid() {
  return wx.getStorageSync(OPENID_KEY) || '';
}

/**
 * 微信静默登录：换取 openid 并从 PostgreSQL 拉取该用户的昵称、计划、总打卡日期
 * 并发调用自动复用同一请求，避免启动期重复 wx.login
 */
function loginAndHydrate(nickname, avatarText) {
  if (inflightLoginPromise) {
    return inflightLoginPromise;
  }

  inflightLoginPromise = new Promise((resolve, reject) => {
    wx.login({
      success(loginRes) {
        if (!loginRes.code) {
          reject(new Error('wx.login 未返回 code'));
          return;
        }
        request('/api/wechat/login', {
          method: 'POST',
          data: {
            code: loginRes.code,
            nickname: nickname || undefined,
            avatarText: avatarText || undefined
          }
        })
          .then(res => {
            if (res && res.openid) {
              wx.setStorageSync(OPENID_KEY, res.openid);
            }
            resolve(res);
          })
          .catch(reject);
      },
      fail(err) {
        reject(new Error((err && err.errMsg) || '微信登录失败'));
      }
    });
  }).finally(() => {
    inflightLoginPromise = null;
  });

  return inflightLoginPromise;
}

function ensureOpenid() {
  const cached = getCachedOpenid();
  if (cached) return Promise.resolve(cached);
  return loginAndHydrate()
    .then(res => (res && res.openid) || '')
    .catch(() => '');
}

function syncUserProfile(payload) {
  return request('/api/user/profile', {
    method: 'POST',
    data: payload
  });
}

function prepareGroupCard(payload) {
  return request('/api/group-card/prepare', {
    method: 'POST',
    data: payload
  });
}

function createCheckin(payload) {
  return request('/api/checkins', {
    method: 'POST',
    data: payload
  });
}

function fetchPublicFeed({ dateKey = '', categoryId = 'all', openid = '' }) {
  const q = [
    `dateKey=${encodeURIComponent(dateKey)}`,
    `categoryId=${encodeURIComponent(categoryId)}`,
    `openid=${encodeURIComponent(openid)}`
  ].join('&');
  return request(`/api/feed/public?${q}`, { method: 'GET' });
}

function fetchGroupFeed({ groupId, dateKey, openid = '' }) {
  const q = [
    `groupId=${encodeURIComponent(groupId)}`,
    `dateKey=${encodeURIComponent(dateKey)}`,
    `openid=${encodeURIComponent(openid)}`
  ].join('&');
  return request(`/api/feed/group?${q}`, { method: 'GET' });
}

function toggleCheckinLike(checkinId, openid) {
  return request('/api/checkins/like', {
    method: 'POST',
    data: { checkinId: Number(checkinId), openid }
  });
}

function fetchMyCheckins({ openid = '', categoryId = 'all', dateKey = '', limit = 30, offset = 0 }) {
  const q = [
    `openid=${encodeURIComponent(openid)}`,
    `categoryId=${encodeURIComponent(categoryId)}`,
    `dateKey=${encodeURIComponent(dateKey)}`,
    `limit=${encodeURIComponent(limit)}`,
    `offset=${encodeURIComponent(offset)}`
  ].join('&');
  return request(`/api/checkins/mine?${q}`, { method: 'GET' });
}

function fetchTeams({ openid = '', dateKey = '' }) {
  const q = [
    `openid=${encodeURIComponent(openid)}`,
    `dateKey=${encodeURIComponent(dateKey)}`
  ].join('&');
  return request(`/api/teams?${q}`, { method: 'GET' });
}

function createTeam(payload) {
  return request('/api/teams', {
    method: 'POST',
    data: payload
  });
}

function fetchTeamDetail(teamId, { openid = '', dateKey = '' }) {
  const q = [
    `openid=${encodeURIComponent(openid)}`,
    `dateKey=${encodeURIComponent(dateKey)}`
  ].join('&');
  return request(`/api/teams/${encodeURIComponent(teamId)}?${q}`, { method: 'GET' });
}

function joinTeam(teamId, openid) {
  return request(`/api/teams/${encodeURIComponent(teamId)}/join`, {
    method: 'POST',
    data: { openid }
  });
}

function leaveTeam(teamId, openid) {
  return request(`/api/teams/${encodeURIComponent(teamId)}/leave`, {
    method: 'POST',
    data: { openid }
  });
}

function deleteTeam(teamId, openid) {
  return request(`/api/teams/${encodeURIComponent(teamId)}/delete`, {
    method: 'POST',
    data: { openid }
  });
}

function fetchOfficialGroup(openid = '') {
  return request(`/api/official-group?openid=${encodeURIComponent(openid)}`, {
    method: 'GET'
  });
}

function updateOfficialGroupConfig(payload) {
  return request('/api/official-group/config', {
    method: 'POST',
    data: payload
  });
}

function uploadOfficialGroupQr(payload) {
  return request('/api/official-group/qr', {
    method: 'POST',
    data: payload,
    timeout: 20000
  });
}

module.exports = {
  PROD_API_BASE_URL,
  LOCAL_API_BASE_URL,
  isDevtools,
  isProductionUrl,
  isDevtoolsProdWriteBlocked,
  getEnvSummary,
  getApiBaseUrl,
  setApiBaseUrl,
  getCachedOpenid,
  loginAndHydrate,
  ensureOpenid,
  syncUserProfile,
  prepareGroupCard,
  createCheckin,
  fetchPublicFeed,
  fetchGroupFeed,
  fetchMyCheckins,
  toggleCheckinLike,
  fetchTeams,
  createTeam,
  fetchTeamDetail,
  joinTeam,
  leaveTeam,
  deleteTeam,
  fetchOfficialGroup,
  updateOfficialGroupConfig,
  uploadOfficialGroupQr,
  request
};
