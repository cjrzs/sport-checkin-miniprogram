// miniprogram/app.js
const api = require('./utils/api');
const storage = require('./utils/storage');
const shareUtil = require('./utils/share');

App({
  globalData: {
    // 线上真机默认连接生产服务器；微信开发者工具默认切至本地 127.0.0.1:8010 防污染生产库
    apiBaseUrl: api.PROD_API_BASE_URL,
    incomingGroupId: '',
    incomingActivityId: '',
    incomingShareTicket: '',
    incomingShareCard: null,
    incomingTeamId: ''
  },

  onLaunch(options) {
    storage.ensureInitialized();
    const env = api.getEnvSummary();
    this.globalData.apiBaseUrl = env.apiBaseUrl;
    if (env.isDevtools) {
      console.info(
        `[律动打卡] 开发者工具环境 -> ${env.apiBaseUrl}` +
        (env.writeBlocked ? '（生产只读保护已开启，写操作已拦截）' : '')
      );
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
        groupName: query.groupName ? shareUtil.safeDecode(query.groupName) : '',
        activityId: query.activityId || '',
        roomLimit: Number(query.roomLimit) || 50
      });
    }

    if (query.teamId) {
      this.globalData.incomingTeamId = shareUtil.safeDecode(query.teamId);
    }

    const incomingCard = shareUtil.parseIncomingShareCard(query);
    if (incomingCard) {
      this.globalData.incomingShareCard = incomingCard;
    }
  }
});
