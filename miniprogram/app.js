// miniprogram/app.js
const storage = require('./utils/storage');

App({
  globalData: {
    // 已部署至你的服务器 (43.129.232.134) 并启用 HTTPS
    apiBaseUrl: 'https://sport.whisperer.top',
    incomingGroupId: '',
    incomingActivityId: '',
    incomingShareTicket: ''
  },

  onLaunch(options) {
    storage.ensureInitialized();
    const configured = wx.getStorageSync('sport.apiBaseUrl');
    if (configured) {
      this.globalData.apiBaseUrl = configured;
    }
    storage.hydrateFromServer();
    this.handleGroupEntry(options);
  },

  onShow(options) {
    this.handleGroupEntry(options);
    storage.onAppShow();
  },

  /**
   * 当用户从微信群里的「动态消息打卡卡片」点进小程序时：
   * 自动绑定该群 ID 与今日 activityId，后续打卡将自动更新群内卡片
   */
  handleGroupEntry(options) {
    if (!options) return;
    const query = options.query || {};
    const shareTicket = options.shareTicket || '';

    if (query.groupId) {
      this.globalData.incomingGroupId = query.groupId;
      this.globalData.incomingActivityId = query.activityId || '';
      this.globalData.incomingShareTicket = shareTicket;

      storage.bindIncomingGroupCard({
        groupId: query.groupId,
        groupName: query.groupName ? decodeURIComponent(query.groupName) : '',
        activityId: query.activityId || '',
        roomLimit: Number(query.roomLimit) || 50
      });
    }
  }
});
