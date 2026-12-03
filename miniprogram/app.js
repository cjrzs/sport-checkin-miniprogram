// app.js
const storage = require('./utils/storage');

App({
  globalData: {
    // 填写你在微信开发者工具中开通的云开发环境 ID（如 'cloud1-xxx'）
    // 留空时小程序自动使用本地存储模式，可直接预览体验全部功能
    cloudEnvId: '',
    cloudReady: false,
    // 从微信群动态卡片进入时携带的群绑定信息
    incomingGroupId: '',
    incomingActivityId: '',
    incomingShareTicket: ''
  },

  onLaunch(options) {
    this.initCloud();
    storage.ensureInitialized();
    this.handleGroupEntry(options);
  },

  onShow(options) {
    this.handleGroupEntry(options);
  },

  /**
   * 初始化微信云开发（方案 1 动态消息必须依赖云函数调用微信服务端接口）
   */
  initCloud() {
    if (!wx.cloud) {
      console.warn('[律动打卡] 当前基础库不支持云开发，已切换本地模式');
      return;
    }

    const envId = this.globalData.cloudEnvId;
    if (!envId) {
      console.log('[律动打卡] 未填写 cloudEnvId，当前以本地体验模式运行（详见 README.md 配置云开发）');
      return;
    }

    try {
      wx.cloud.init({
        env: envId,
        traceUser: true
      });
      this.globalData.cloudReady = true;
    } catch (err) {
      console.error('[律动打卡] 云开发初始化失败:', err);
    }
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
