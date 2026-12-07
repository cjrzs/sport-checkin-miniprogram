// miniprogram/utils/api.js
// 对接自建 Python (FastAPI) + PostgreSQL 后端服务

const OPENID_KEY = 'sport.openid';
const API_BASE_KEY = 'sport.apiBaseUrl';
let inflightLoginPromise = null;

function getApiBaseUrl() {
  const app = getApp();
  const stored = wx.getStorageSync(API_BASE_KEY);
  if (stored) return stored.replace(/\/$/, '');
  if (app && app.globalData && app.globalData.apiBaseUrl) {
    return app.globalData.apiBaseUrl.replace(/\/$/, '');
  }
  return 'https://sport.whisperer.top';
}

function request(path, options) {
  const cfg = options || {};
  const url = `${getApiBaseUrl()}${path}`;
  return new Promise((resolve, reject) => {
    wx.request({
      url,
      method: cfg.method || 'GET',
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

module.exports = {
  getApiBaseUrl,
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
  request
};
