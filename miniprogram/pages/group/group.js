// miniprogram/pages/group/group.js
const storage = require('../../utils/storage');
const api = require('../../utils/api');
const dateUtil = require('../../utils/date');
const shareUtil = require('../../utils/share');
const { CATEGORIES, getCategory, getMoodLabel } = require('../../utils/constants');

const AVATAR_COLORS = ['#07C160', '#F59E0B', '#0EA5E9', '#6366F1', '#EC4899', '#14B8A6', '#F97316'];

function pickAvatarColor(seed) {
  const s = String(seed || '');
  let sum = 0;
  for (let i = 0; i < s.length; i++) {
    sum += s.charCodeAt(i);
  }
  return AVATAR_COLORS[sum % AVATAR_COLORS.length];
}

function decorateFeedItems(rawList, todayKey) {
  return (rawList || []).map(item => {
    const cat = getCategory(item.categoryId);
    const datePart = item.dateKey === todayKey
      ? '今天'
      : (item.dateKey ? item.dateKey.slice(5) : '');
    return {
      ...item,
      catName: cat.name,
      catEmoji: cat.emoji,
      catCls: cat.cls,
      moodLabel: getMoodLabel(item.mood),
      avatarColor: pickAvatarColor(item.openid || item.userName),
      displayTime: `${datePart} ${item.time || ''}`.trim()
    };
  });
}

Page({
  data: {
    activeMode: 'public', // 默认显示「公开广场」，无需加群即可看到所有人
    categories: CATEGORIES,
    publicCategory: 'all',
    loadingFeed: false,

    // 公开广场数据（来自 PostgreSQL）
    todayUsersCount: 0,
    todayCheckinsCount: 0,
    publicFeed: [],

    // 群打卡圈数据（保留方案 1 动态卡片能力）
    groups: [],
    currentGroup: null,
    autoSyncGroupCard: true,
    groupFeed: [],
    sharePayload: null,
    sharedCard: null,

    // 新建群弹窗
    showCreateGroupModal: false,
    newGroupName: '',
    newGroupLimit: '30'
  },

  onLoad(options) {
    if (options && options.groupId) {
      storage.bindIncomingGroupCard({
        groupId: shareUtil.safeDecode(options.groupId),
        groupName: options.groupName ? shareUtil.safeDecode(options.groupName) : '',
        activityId: options.activityId ? shareUtil.safeDecode(options.activityId) : '',
        roomLimit: Number(options.roomLimit) || 50
      });
      this.setData({ activeMode: 'group' });
    } else if (options && options.tab === 'group') {
      this.setData({ activeMode: 'group' });
    }

    const incomingCard = shareUtil.parseIncomingShareCard(options);
    if (incomingCard) {
      this.setData({ sharedCard: incomingCard });
      const app = typeof getApp === 'function' ? getApp() : null;
      if (app && app.globalData) {
        app.globalData.incomingShareCard = null;
      }
    }
  },

  onShow() {
    const app = typeof getApp === 'function' ? getApp() : null;
    if (app && app.globalData && app.globalData.incomingShareCard) {
      this.setData({ sharedCard: app.globalData.incomingShareCard });
      app.globalData.incomingShareCard = null;
    }
    this.refreshAll();
  },

  dismissSharedCard() {
    this.setData({ sharedCard: null });
  },

  async onPullDownRefresh() {
    await this.refreshAll();
    wx.stopPullDownRefresh();
  },

  async refreshAll() {
    if (this.data.activeMode === 'public') {
      await this.loadPublicFeed();
    } else {
      await this.loadGroupView();
    }
  },

  noop() {},

  switchMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (mode === this.data.activeMode) return;
    this.setData({ activeMode: mode });
    this.refreshAll();
  },

  selectPublicCategory(e) {
    this.setData({ publicCategory: e.currentTarget.dataset.cat });
    this.loadPublicFeed();
  },

  async loadPublicFeed() {
    const todayKey = dateUtil.getTodayKey();
    this.setData({ loadingFeed: true });
    try {
      const openid = await api.ensureOpenid();
      const res = await api.fetchPublicFeed({
        dateKey: todayKey,
        categoryId: this.data.publicCategory,
        openid
      });
      if (res && res.ok) {
        this.setData({
          todayUsersCount: Number(res.todayUsersCount || 0),
          todayCheckinsCount: Number(res.todayCheckinsCount || 0),
          publicFeed: decorateFeedItems(res.feed, todayKey),
          loadingFeed: false
        });
        return;
      }
    } catch (err) {
      console.warn('[律动打卡] 加载公开广场失败:', err.message);
    }
    this.setData({ loadingFeed: false });
  },

  async loadGroupView() {
    const state = storage.loadState();
    const todayKey = dateUtil.getTodayKey();
    const group = storage.getBoundGroup(state);

    if (!group) {
      this.setData({
        groups: [],
        currentGroup: null,
        groupFeed: [],
        sharePayload: null
      });
      return;
    }

    const currentGroup = {
      id: group.id,
      name: group.name,
      roomLimit: group.roomLimit || 50,
      memberCount: (group.dailyCard && group.dailyCard.dateKey === todayKey && group.dailyCard.memberCount) || 0,
      sentToday: Boolean(group.dailyCard && group.dailyCard.dateKey === todayKey && group.dailyCard.sentToday),
      activityId: (group.dailyCard && group.dailyCard.activityId) || ''
    };

    this.setData({
      groups: state.groups,
      currentGroup,
      autoSyncGroupCard: state.autoSyncGroupCard
    });

    try {
      const openid = await api.ensureOpenid();
      const res = await api.fetchGroupFeed({
        groupId: group.id,
        dateKey: todayKey,
        openid
      });
      if (res && res.ok) {
        const updatedGroup = { ...currentGroup };
        if (res.card) {
          updatedGroup.memberCount = Number(res.card.memberCount || 0);
          updatedGroup.roomLimit = Number(res.card.roomLimit || updatedGroup.roomLimit);
          if (res.card.activityId) updatedGroup.activityId = res.card.activityId;
        }
        this.setData({
          currentGroup: updatedGroup,
          groupFeed: decorateFeedItems(res.feed, todayKey)
        });
      }
    } catch (err) {
      console.warn('[律动打卡] 加载群动态失败:', err.message);
    }

    const sharePayload = await storage.prepareGroupDynamicShare(group.id);
    this.setData({ sharePayload });
  },

  selectGroup(e) {
    const groupId = e.currentTarget.dataset.id;
    const state = storage.loadState();
    state.selectedGroupId = groupId;
    storage.saveState(state);
    storage.pushProfileToServer(state, { includePlans: false, includeOther: true });
    this.loadGroupView();
  },

  toggleAutoSync(e) {
    const state = storage.loadState();
    state.autoSyncGroupCard = Boolean(e.detail.value);
    storage.saveState(state);
    storage.pushProfileToServer(state, { includePlans: false, includeOther: true });
    this.setData({ autoSyncGroupCard: state.autoSyncGroupCard });
    wx.showToast({
      title: state.autoSyncGroupCard ? '已开启打卡自动刷新群卡' : '已关闭自动同步',
      icon: 'none'
    });
  },

  async toggleLike(e) {
    const checkinId = e.currentTarget.dataset.id;
    const source = e.currentTarget.dataset.source;
    const openid = await api.ensureOpenid();
    if (!openid) {
      wx.showToast({ title: '请稍后重试', icon: 'none' });
      return;
    }

    try {
      const res = await api.toggleCheckinLike(checkinId, openid);
      if (res && res.ok) {
        const key = source === 'group' ? 'groupFeed' : 'publicFeed';
        const updated = this.data[key].map(item =>
          item.id === String(checkinId)
            ? { ...item, liked: res.liked, likes: res.likes }
            : item
        );
        this.setData({ [key]: updated });
      }
    } catch (err) {
      wx.showToast({
        title: (err && err.code === 'DEVTOOLS_PROD_WRITE_BLOCKED') ? err.message : '点赞失败',
        icon: 'none'
      });
    }
  },

  goTodayTab() {
    wx.switchTab({ url: '/pages/today/today' });
  },

  openCreateGroupModal() {
    this.setData({
      showCreateGroupModal: true,
      newGroupName: '',
      newGroupLimit: '30'
    });
  },

  closeCreateGroupModal() {
    this.setData({ showCreateGroupModal: false });
  },

  onNewGroupNameInput(e) {
    this.setData({ newGroupName: e.detail.value });
  },

  onNewGroupLimitInput(e) {
    this.setData({ newGroupLimit: e.detail.value });
  },

  async confirmCreateGroup() {
    const name = (this.data.newGroupName || '').trim();
    if (!name) {
      wx.showToast({ title: '请输入群名称', icon: 'none' });
      return;
    }
    wx.showLoading({ title: '绑定中...' });
    try {
      await storage.createGroup(name, this.data.newGroupLimit);
      wx.hideLoading();
      this.setData({ showCreateGroupModal: false, activeMode: 'group' });
      this.loadGroupView();
      wx.showToast({ title: '已绑定为默认群', icon: 'success' });
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: err.message || '绑定失败', icon: 'none' });
    }
  },

  onShareAppMessage(res) {
    const state = storage.loadState();
    const todayKey = dateUtil.getTodayKey();
    const totalStats = dateUtil.calculateTotalStats(state.checkinDates);
    const payload = this.data.sharePayload;
    const group = (payload && payload.group) || this.data.currentGroup;
    const isPublicMode = !group || this.data.activeMode === 'public';

    const ds = (res && res.from === 'button' && res.target && res.target.dataset) || {};
    let shareRecord = null;
    let shareUserName = (state.user && state.user.name) || '';
    let shareTotalDays = totalStats.totalDays;
    let shareDateKey = todayKey;

    if (ds.shareType === 'feed' && ds.id) {
      const list = ds.source === 'group' ? this.data.groupFeed : this.data.publicFeed;
      const matched = (list || []).find(item => String(item.id) === String(ds.id));
      if (matched) {
        shareRecord = {
          categoryId: matched.categoryId,
          planName: matched.planName,
          actualText: matched.actualText,
          mood: matched.mood
        };
        shareUserName = matched.userName || shareUserName;
        shareTotalDays = Number(matched.totalDays || shareTotalDays);
        shareDateKey = matched.dateKey || todayKey;
      }
    }

    if (!shareRecord) {
      shareRecord = shareUtil.extractLatestTodayCheckin(state);
    }

    if (!shareRecord) {
      const openid = api.getCachedOpenid();
      const feedCandidates = isPublicMode ? this.data.publicFeed : this.data.groupFeed;
      const myTodayItem = (feedCandidates || []).find(
        item => item && item.dateKey === todayKey && openid && item.openid === openid
      );
      if (myTodayItem) {
        shareRecord = {
          categoryId: myTodayItem.categoryId,
          planName: myTodayItem.planName,
          actualText: myTodayItem.actualText,
          mood: myTodayItem.mood
        };
      }
    }

    const activityId = (!isPublicMode && group)
      ? ((payload && payload.activityId) || group.activityId || '')
      : '';
    const roomLimit = (!isPublicMode && group) ? (group.roomLimit || 50) : 50;

    if (!isPublicMode && group) {
      storage.markDailyCardSent(group.id);
      setTimeout(() => {
        this.loadGroupView();
      }, 500);
    }

    return shareUtil.buildSharePayload({
      record: shareRecord,
      totalDays: shareTotalDays,
      userName: shareUserName,
      group,
      activityId,
      roomLimit,
      dateKey: shareDateKey,
      todayKey,
      isPublicMode
    });
  }
});
