// miniprogram/pages/group/group.js
const storage = require('../../utils/storage');
const dateUtil = require('../../utils/date');
const { getCategory } = require('../../utils/constants');

Page({
  data: {
    todayShortLabel: '',
    groups: [],
    currentGroup: null,
    autoSyncGroupCard: true,
    feedList: [],
    sharePayload: null,

    showCreateGroupModal: false,
    newGroupName: '',
    newGroupLimit: '30'
  },

  onLoad(options) {
    if (options && options.groupId) {
      storage.bindIncomingGroupCard({
        groupId: decodeURIComponent(options.groupId),
        groupName: options.groupName ? decodeURIComponent(options.groupName) : '',
        activityId: options.activityId ? decodeURIComponent(options.activityId) : '',
        roomLimit: Number(options.roomLimit) || 50
      });
    }
  },

  onShow() {
    this.refreshGroupView();
  },

  async refreshGroupView() {
    const state = storage.loadState();
    const todayKey = dateUtil.getTodayKey();
    const group = storage.getBoundGroup(state);

    const feedList = (group && Array.isArray(group.feed) ? group.feed : []).map(item => {
      const cat = getCategory(item.categoryId);
      return {
        ...item,
        catName: cat.name,
        catEmoji: cat.emoji,
        catCls: cat.cls,
        avatarColor: item.avatarColor || '#07C160'
      };
    });

    const currentGroup = group ? {
      id: group.id,
      name: group.name,
      roomLimit: group.roomLimit || 50,
      memberCount: storage.countGroupTodayMembers(group),
      sentToday: Boolean(group.dailyCard && group.dailyCard.dateKey === todayKey && group.dailyCard.sentToday),
      activityId: (group.dailyCard && group.dailyCard.activityId) || '',
      lastSyncTime: (group.dailyCard && group.dailyCard.lastSyncTime) || ''
    } : null;

    this.setData({
      todayShortLabel: dateUtil.getTodayShortLabel(),
      groups: state.groups,
      currentGroup,
      autoSyncGroupCard: state.autoSyncGroupCard,
      feedList
    });

    if (currentGroup) {
      const sharePayload = await storage.prepareGroupDynamicShare(currentGroup.id);
      this.setData({ sharePayload });
    }
  },

  noop() {},

  selectGroup(e) {
    const groupId = e.currentTarget.dataset.id;
    const state = storage.loadState();
    state.selectedGroupId = groupId;
    storage.saveState(state);
    this.refreshGroupView();
  },

  toggleAutoSync(e) {
    const state = storage.loadState();
    state.autoSyncGroupCard = Boolean(e.detail.value);
    storage.saveState(state);
    this.setData({ autoSyncGroupCard: state.autoSyncGroupCard });
    wx.showToast({
      title: state.autoSyncGroupCard ? '已开启打卡自动刷新群卡片' : '已关闭自动同步',
      icon: 'none'
    });
  },

  toggleLike(e) {
    const feedId = e.currentTarget.dataset.id;
    const state = storage.loadState();
    const group = storage.getBoundGroup(state);
    if (!group) return;
    const item = group.feed.find(f => f.id === feedId);
    if (!item) return;
    item.liked = !item.liked;
    item.likes += item.liked ? 1 : -1;
    storage.saveState(state);
    this.refreshGroupView();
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

  confirmCreateGroup() {
    const name = (this.data.newGroupName || '').trim();
    if (!name) {
      wx.showToast({ title: '请输入群名称', icon: 'none' });
      return;
    }
    const limit = Math.max(2, Number(this.data.newGroupLimit) || 30);
    storage.createGroup(name, limit);
    this.setData({ showCreateGroupModal: false });
    this.refreshGroupView();
    wx.showToast({ title: '已绑定为默认同步群', icon: 'success' });
  },

  /**
   * 微信原生转发回调（方案 1：发出带有 activityId 的动态消息卡片）
   */
  onShareAppMessage() {
    const payload = this.data.sharePayload;
    const group = (payload && payload.group) || this.data.currentGroup;
    const groupId = group ? group.id : 'g1';
    const groupName = group ? group.name : '自律健身搭子群';
    const activityId = (payload && payload.activityId) || (group && group.activityId) || '';
    const roomLimit = (group && group.roomLimit) || 50;

    storage.markDailyCardSent(groupId);
    setTimeout(() => {
      this.refreshGroupView();
    }, 500);

    return {
      title: `🔥 「${groupName}」今日运动打卡接龙（打卡自动更新人数）`,
      path: `/pages/group/group?groupId=${encodeURIComponent(groupId)}&groupName=${encodeURIComponent(groupName)}&activityId=${encodeURIComponent(activityId)}&roomLimit=${roomLimit}`
    };
  }
});
