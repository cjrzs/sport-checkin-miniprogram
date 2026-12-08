// miniprogram/pages/history/history.js
const api = require('../../utils/api');
const dateUtil = require('../../utils/date');
const storage = require('../../utils/storage');
const shareUtil = require('../../utils/share');
const { CATEGORIES, getCategory, getMoodLabel } = require('../../utils/constants');

const PAGE_SIZE = 20;

function formatDisplayDate(dateKey, todayKey) {
  if (!dateKey) return '';
  if (dateKey === todayKey) return `今天 (${dateKey.slice(5)})`;
  return dateKey;
}

function decorateRecords(rawList, todayKey) {
  return (rawList || []).map(item => {
    const cat = getCategory(item.categoryId);
    return {
      ...item,
      catName: cat.name,
      catEmoji: cat.emoji,
      catCls: cat.cls,
      moodLabel: getMoodLabel(item.mood),
      displayDate: formatDisplayDate(item.dateKey, todayKey)
    };
  });
}

Page({
  data: {
    categories: CATEGORIES,
    activeCategory: 'all',
    filterDateKey: '',
    summary: {
      totalDays: 0,
      totalCheckins: 0,
      totalLikes: 0
    },
    records: [],
    hasMore: false,
    loading: false,
    loadingMore: false
  },

  onLoad(options) {
    const state = storage.loadState();
    const totalStats = dateUtil.calculateTotalStats(state.checkinDates);
    const filterDateKey = (options && options.dateKey) ? decodeURIComponent(options.dateKey) : '';

    this.setData({
      filterDateKey,
      'summary.totalDays': totalStats.totalDays
    });
    this.loadRecords(true);
  },

  async onPullDownRefresh() {
    await this.loadRecords(true);
    wx.stopPullDownRefresh();
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loading && !this.data.loadingMore) {
      this.loadMore();
    }
  },

  selectCategory(e) {
    const cat = e.currentTarget.dataset.cat;
    if (cat === this.data.activeCategory) return;
    this.setData({ activeCategory: cat });
    this.loadRecords(true);
  },

  clearDateFilter() {
    this.setData({ filterDateKey: '' });
    this.loadRecords(true);
  },

  resetFilters() {
    this.setData({
      activeCategory: 'all',
      filterDateKey: ''
    });
    this.loadRecords(true);
  },

  goTodayTab() {
    wx.switchTab({ url: '/pages/today/today' });
  },

  loadMore() {
    this.loadRecords(false);
  },

  async loadRecords(reset) {
    if (reset) {
      this.setData({ loading: true });
    } else {
      this.setData({ loadingMore: true });
    }

    const offset = reset ? 0 : this.data.records.length;
    const todayKey = dateUtil.getTodayKey();

    try {
      const openid = await api.ensureOpenid();
      if (!openid) {
        this.setData({ loading: false, loadingMore: false });
        return;
      }

      const res = await api.fetchMyCheckins({
        openid,
        categoryId: this.data.activeCategory,
        dateKey: this.data.filterDateKey,
        limit: PAGE_SIZE,
        offset
      });

      if (res && res.ok) {
        const incoming = decorateRecords(res.records, todayKey);
        const nextList = reset ? incoming : this.data.records.concat(incoming);
        this.setData({
          summary: {
            totalDays: Number((res.summary && res.summary.totalDays) || 0),
            totalCheckins: Number((res.summary && res.summary.totalCheckins) || 0),
            totalLikes: Number((res.summary && res.summary.totalLikes) || 0)
          },
          records: nextList,
          hasMore: Boolean(res.hasMore),
          loading: false,
          loadingMore: false
        });
        return;
      }
    } catch (err) {
      console.warn('[律动打卡] 加载个人打卡记录失败:', err.message);
      wx.showToast({ title: '加载记录失败，请稍后重试', icon: 'none' });
    }

    this.setData({ loading: false, loadingMore: false });
  },

  onShareAppMessage(res) {
    const state = storage.loadState();
    const todayKey = dateUtil.getTodayKey();
    const ds = (res && res.from === 'button' && res.target && res.target.dataset) || {};
    let matched = null;

    if (ds.id) {
      matched = (this.data.records || []).find(item => String(item.id) === String(ds.id)) || null;
    }
    if (!matched && this.data.records && this.data.records.length > 0) {
      matched = this.data.records[0];
    }

    const record = matched
      ? {
          categoryId: matched.categoryId,
          planName: matched.planName,
          actualText: matched.actualText,
          mood: matched.mood
        }
      : shareUtil.extractLatestTodayCheckin(state);

    return shareUtil.buildSharePayload({
      record,
      totalDays: (this.data.summary && this.data.summary.totalDays) || dateUtil.calculateTotalStats(state.checkinDates).totalDays,
      userName: (state.user && state.user.name) || '',
      dateKey: (matched && matched.dateKey) || todayKey,
      todayKey,
      isPublicMode: true
    });
  }
});
