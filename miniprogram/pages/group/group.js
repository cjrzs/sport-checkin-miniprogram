// miniprogram/pages/group/group.js
const storage = require('../../utils/storage');
const api = require('../../utils/api');
const dateUtil = require('../../utils/date');
const shareUtil = require('../../utils/share');
const { CATEGORIES, getCategory, getMoodLabel } = require('../../utils/constants');

const AVATAR_COLORS = ['#07C160', '#F59E0B', '#0EA5E9', '#6366F1', '#EC4899', '#14B8A6', '#F97316'];

const DURATION_PRESETS = [
  { days: 7, defaultTarget: 5, label: '7天冲刺' },
  { days: 14, defaultTarget: 10, label: '14天养成' },
  { days: 21, defaultTarget: 15, label: '21天习惯' },
  { days: 30, defaultTarget: 20, label: '30天挑战' }
];

function pickAvatarColor(seed) {
  const s = String(seed || '');
  let sum = 0;
  for (let i = 0; i < s.length; i++) {
    sum += s.charCodeAt(i);
  }
  return AVATAR_COLORS[sum % AVATAR_COLORS.length];
}

function getTeamCategoryMeta(categoryId) {
  if (!categoryId || categoryId === 'all') {
    return { id: 'all', name: '不限项目', emoji: '✨', cls: 'cat-free' };
  }
  return getCategory(categoryId);
}

function formatShortRange(startDate, endDate) {
  const s = String(startDate || '').slice(5);
  const e = String(endDate || '').slice(5);
  if (s && e) return `${s} ~ ${e}`;
  return s || e || '';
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

function decorateTeam(team) {
  if (!team) return null;
  const cat = getTeamCategoryMeta(team.categoryId);
  let statusText = `进行中 · 第 ${team.currentDayIndex || 1}/${team.durationDays || 7} 天`;
  if (team.status === 'ended') {
    statusText = '挑战已收官';
  } else if (team.status === 'upcoming') {
    statusText = '即将开始';
  }
  return {
    ...team,
    catName: cat.name,
    catEmoji: cat.emoji,
    catCls: cat.cls,
    dateRange: formatShortRange(team.startDate, team.endDate),
    statusText
  };
}

function decorateTeamMembers(rawMembers) {
  return (rawMembers || []).map(member => ({
    ...member,
    avatarColor: pickAvatarColor(member.openid || member.userName)
  }));
}

function buildOfficialQrUrl(qrUrl) {
  if (!qrUrl) return '';
  if (/^https?:\/\//i.test(qrUrl)) return qrUrl;
  return `${api.getApiBaseUrl()}${qrUrl}`;
}

Page({
  data: {
    activeMode: 'public', // 'public' (打卡广场) | 'team' (打卡小队)
    categories: CATEGORIES,
    teamCategoryOptions: [{ id: 'all', name: '不限项目', emoji: '✨', cls: 'cat-free' }].concat(CATEGORIES),
    durationPresets: DURATION_PRESETS,

    // 打卡广场
    publicCategory: 'all',
    loadingFeed: false,
    todayUsersCount: 0,
    todayCheckinsCount: 0,
    publicFeed: [],
    sharedCard: null,

    // 官方运动打卡群（数据库动态管理）
    officialGroup: {
      enabled: false,
      isAdmin: false,
      title: '官方运动打卡群',
      subtitle: '加入官方微信群，找运动搭子互相监督',
      notice: '长按下方二维码识别入群，如二维码过期请联系群主更新',
      expireDate: '',
      hasQr: false,
      qrUrl: ''
    },
    officialQrFullUrl: '',
    showOfficialModal: false,
    adminTitleDraft: '',
    adminSubtitleDraft: '',
    adminNoticeDraft: '',
    adminExpireDraft: '',
    uploadingOfficialQr: false,

    // 打卡小队 / 挑战赛
    loadingTeams: false,
    myTeams: [],
    publicTeams: [],
    activeTeamId: '',
    activeTeam: null,
    teamMembers: [],
    teamFeed: [],
    loadingTeamDetail: false,

    // 发起小队弹窗
    showCreateTeamModal: false,
    newTeamName: '',
    newTeamDesc: '',
    newTeamCategoryId: 'all',
    newTeamDuration: 7,
    newTeamTarget: 5,
    newTeamIsPublic: true,
    newTeamMaxMembers: '30'
  },

  onLoad(options) {
    const opts = options || {};
    if (opts.teamId) {
      const tid = shareUtil.safeDecode(opts.teamId);
      this.setData({ activeMode: 'team', activeTeamId: tid });
    } else if (opts.tab === 'team' || opts.tab === 'group' || opts.groupId) {
      this.setData({ activeMode: 'team' });
    }

    const incomingCard = shareUtil.parseIncomingShareCard(opts);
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
    if (app && app.globalData) {
      if (app.globalData.incomingShareCard) {
        this.setData({ sharedCard: app.globalData.incomingShareCard });
        app.globalData.incomingShareCard = null;
      }
      if (app.globalData.incomingTeamId) {
        const tid = app.globalData.incomingTeamId;
        app.globalData.incomingTeamId = '';
        this.setData({ activeMode: 'team', activeTeamId: tid });
      }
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
      await this.loadTeamTab();
    }
  },

  noop() {},

  switchMode(e) {
    const mode = e.currentTarget.dataset.mode;
    if (mode === this.data.activeMode) return;
    this.setData({ activeMode: mode });
    this.refreshAll();
  },

  // ================= 打卡广场 =================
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
      console.warn('[律动打卡] 加载打卡广场失败:', err.message);
    }
    this.setData({ loadingFeed: false });
  },

  // ================= 打卡小队 & 官方群 =================
  async loadTeamTab() {
    const tasks = [this.loadOfficialGroup(), this.loadTeamsList()];
    if (this.data.activeTeamId) {
      tasks.push(this.loadTeamDetail(this.data.activeTeamId));
    }
    await Promise.all(tasks);
  },

  async loadOfficialGroup() {
    try {
      const openid = await api.ensureOpenid();
      const res = await api.fetchOfficialGroup(openid);
      if (res && res.ok) {
        this.applyOfficialGroupData(res);
      }
    } catch (err) {
      console.warn('[律动打卡] 加载官方群配置失败:', err.message);
    }
  },

  applyOfficialGroupData(res) {
    const officialGroup = {
      enabled: Boolean(res.enabled),
      isAdmin: Boolean(res.isAdmin),
      title: res.title || '官方运动打卡群',
      subtitle: res.subtitle || '加入官方微信群，找运动搭子互相监督',
      notice: res.notice || '长按下方二维码识别入群，如二维码过期请联系群主更新',
      expireDate: res.expireDate || '',
      hasQr: Boolean(res.hasQr),
      qrUrl: res.qrUrl || ''
    };
    this.setData({
      officialGroup,
      officialQrFullUrl: buildOfficialQrUrl(officialGroup.qrUrl),
      adminTitleDraft: officialGroup.title,
      adminSubtitleDraft: officialGroup.subtitle,
      adminNoticeDraft: officialGroup.notice,
      adminExpireDraft: officialGroup.expireDate
    });
  },

  openOfficialModal() {
    const og = this.data.officialGroup;
    this.setData({
      showOfficialModal: true,
      adminTitleDraft: og.title,
      adminSubtitleDraft: og.subtitle,
      adminNoticeDraft: og.notice,
      adminExpireDraft: og.expireDate
    });
  },

  closeOfficialModal() {
    this.setData({ showOfficialModal: false });
  },

  previewOfficialQr() {
    const url = this.data.officialQrFullUrl;
    if (!url) return;
    wx.previewImage({
      urls: [url],
      current: url
    });
  },

  onAdminTitleInput(e) {
    this.setData({ adminTitleDraft: e.detail.value });
  },

  onAdminSubtitleInput(e) {
    this.setData({ adminSubtitleDraft: e.detail.value });
  },

  onAdminNoticeInput(e) {
    this.setData({ adminNoticeDraft: e.detail.value });
  },

  onAdminExpireInput(e) {
    this.setData({ adminExpireDraft: e.detail.value });
  },

  async toggleOfficialGroupEnabled(e) {
    const enabled = Boolean(e.detail.value);
    const openid = await api.ensureOpenid();
    if (!openid) return;
    try {
      const res = await api.updateOfficialGroupConfig({ openid, enabled });
      if (res && res.ok) {
        this.applyOfficialGroupData(res);
        wx.showToast({
          title: enabled ? '已对所有用户显示' : '已隐藏官方群入口',
          icon: 'none'
        });
      }
    } catch (err) {
      wx.showToast({ title: err.message || '切换失败', icon: 'none' });
      this.loadOfficialGroup();
    }
  },

  async saveOfficialGroupText() {
    const openid = await api.ensureOpenid();
    if (!openid) return;
    const title = (this.data.adminTitleDraft || '').trim();
    if (!title) {
      wx.showToast({ title: '请输入群名称', icon: 'none' });
      return;
    }
    wx.showLoading({ title: '保存中...' });
    try {
      const res = await api.updateOfficialGroupConfig({
        openid,
        title,
        subtitle: (this.data.adminSubtitleDraft || '').trim(),
        notice: (this.data.adminNoticeDraft || '').trim(),
        expireDate: (this.data.adminExpireDraft || '').trim()
      });
      wx.hideLoading();
      if (res && res.ok) {
        this.applyOfficialGroupData(res);
        wx.showToast({ title: '已保存配置', icon: 'success' });
      }
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: err.message || '保存失败', icon: 'none' });
    }
  },

  chooseAndUploadOfficialQr() {
    if (this.data.uploadingOfficialQr) return;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: async (mediaRes) => {
        const file = mediaRes && mediaRes.tempFiles && mediaRes.tempFiles[0];
        if (!file || !file.tempFilePath) return;
        if (file.size && file.size > 2 * 1024 * 1024) {
          wx.showToast({ title: '图片超过2MB，请截图裁剪后重试', icon: 'none' });
          return;
        }
        const openid = await api.ensureOpenid();
        if (!openid) {
          wx.showToast({ title: '登录状态异常，请稍后重试', icon: 'none' });
          return;
        }
        this.setData({ uploadingOfficialQr: true });
        wx.showLoading({ title: '上传二维码...' });
        try {
          const fs = wx.getFileSystemManager();
          const imageBase64 = await new Promise((resolve, reject) => {
            fs.readFile({
              filePath: file.tempFilePath,
              encoding: 'base64',
              success: r => resolve(r.data),
              fail: err => reject(new Error((err && err.errMsg) || '读取图片失败'))
            });
          });
          const res = await api.uploadOfficialGroupQr({
            openid,
            imageBase64,
            expireDate: (this.data.adminExpireDraft || '').trim(),
            autoEnable: !this.data.officialGroup.hasQr
          });
          wx.hideLoading();
          this.setData({ uploadingOfficialQr: false });
          if (res && res.ok) {
            this.applyOfficialGroupData(res);
            wx.showToast({ title: '群二维码已更新', icon: 'success' });
          }
        } catch (err) {
          wx.hideLoading();
          this.setData({ uploadingOfficialQr: false });
          wx.showToast({ title: err.message || '上传失败', icon: 'none' });
        }
      }
    });
  },

  async loadTeamsList() {
    const todayKey = dateUtil.getTodayKey();
    this.setData({ loadingTeams: true });
    try {
      const openid = await api.ensureOpenid();
      const res = await api.fetchTeams({ openid, dateKey: todayKey });
      if (res && res.ok) {
        this.setData({
          myTeams: (res.myTeams || []).map(decorateTeam),
          publicTeams: (res.publicTeams || []).map(decorateTeam),
          loadingTeams: false
        });
        return;
      }
    } catch (err) {
      console.warn('[律动打卡] 加载打卡小队列表失败:', err.message);
    }
    this.setData({ loadingTeams: false });
  },

  async loadTeamDetail(teamId) {
    if (!teamId) return;
    const todayKey = dateUtil.getTodayKey();
    this.setData({ loadingTeamDetail: true });
    try {
      const openid = await api.ensureOpenid();
      const res = await api.fetchTeamDetail(teamId, { openid, dateKey: todayKey });
      if (res && res.ok) {
        this.setData({
          activeTeamId: teamId,
          activeTeam: decorateTeam(res.team),
          teamMembers: decorateTeamMembers(res.members),
          teamFeed: decorateFeedItems(res.feed, todayKey),
          loadingTeamDetail: false
        });
        return;
      }
    } catch (err) {
      console.warn('[律动打卡] 加载小队看板失败:', err.message);
      wx.showToast({ title: err.message || '小队不存在或已解散', icon: 'none' });
      this.setData({
        activeTeamId: '',
        activeTeam: null,
        teamMembers: [],
        teamFeed: [],
        loadingTeamDetail: false
      });
      return;
    }
    this.setData({ loadingTeamDetail: false });
  },

  openTeamDetail(e) {
    const teamId = e.currentTarget.dataset.id;
    if (!teamId) return;
    this.setData({ activeTeamId: teamId });
    this.loadTeamDetail(teamId);
  },

  backToTeamList() {
    this.setData({
      activeTeamId: '',
      activeTeam: null,
      teamMembers: [],
      teamFeed: []
    });
    this.loadTeamsList();
  },

  async joinTeamById(teamId, openDashboard) {
    if (!teamId) return;
    const openid = await api.ensureOpenid();
    if (!openid) {
      wx.showToast({ title: '请稍后重试', icon: 'none' });
      return;
    }
    wx.showLoading({ title: '加入小队...' });
    try {
      const res = await api.joinTeam(teamId, openid);
      wx.hideLoading();
      if (res && res.ok) {
        wx.showToast({
          title: res.alreadyMember ? '你已在小队中' : '加入小队成功！',
          icon: 'success'
        });
        await this.loadTeamsList();
        if (openDashboard || this.data.activeTeamId === teamId) {
          await this.loadTeamDetail(teamId);
        }
      }
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: err.message || '加入失败', icon: 'none' });
    }
  },

  quickJoinTeam(e) {
    const teamId = e.currentTarget.dataset.id;
    this.joinTeamById(teamId, true);
  },

  joinCurrentTeam() {
    if (!this.data.activeTeam) return;
    this.joinTeamById(this.data.activeTeam.id, true);
  },

  confirmLeaveTeam() {
    const team = this.data.activeTeam;
    if (!team) return;
    wx.showModal({
      title: '退出小队',
      content: `确定要退出「${team.name}」吗？你的个人打卡记录不会受影响。`,
      confirmColor: '#EF4444',
      success: async (res) => {
        if (!res.confirm) return;
        const openid = await api.ensureOpenid();
        if (!openid) return;
        try {
          await api.leaveTeam(team.id, openid);
          wx.showToast({ title: '已退出小队', icon: 'none' });
          this.backToTeamList();
        } catch (err) {
          wx.showToast({ title: err.message || '退出失败', icon: 'none' });
        }
      }
    });
  },

  confirmDeleteTeam() {
    const team = this.data.activeTeam;
    if (!team) return;
    wx.showModal({
      title: '解散小队',
      content: `确定解散「${team.name}」吗？解散后小队看板将删除（队员个人打卡记录保留）。`,
      confirmColor: '#EF4444',
      success: async (res) => {
        if (!res.confirm) return;
        const openid = await api.ensureOpenid();
        if (!openid) return;
        try {
          await api.deleteTeam(team.id, openid);
          wx.showToast({ title: '已解散小队', icon: 'none' });
          this.backToTeamList();
        } catch (err) {
          wx.showToast({ title: err.message || '解散失败', icon: 'none' });
        }
      }
    });
  },

  // ================= 发起小队弹窗 =================
  openCreateTeamModal() {
    this.setData({
      showCreateTeamModal: true,
      newTeamName: '',
      newTeamDesc: '',
      newTeamCategoryId: 'all',
      newTeamDuration: 7,
      newTeamTarget: 5,
      newTeamIsPublic: true,
      newTeamMaxMembers: '30'
    });
  },

  closeCreateTeamModal() {
    this.setData({ showCreateTeamModal: false });
  },

  onNewTeamNameInput(e) {
    this.setData({ newTeamName: e.detail.value });
  },

  onNewTeamDescInput(e) {
    this.setData({ newTeamDesc: e.detail.value });
  },

  selectNewTeamDuration(e) {
    const days = Number(e.currentTarget.dataset.days) || 7;
    const preset = DURATION_PRESETS.find(p => p.days === days);
    this.setData({
      newTeamDuration: days,
      newTeamTarget: preset ? preset.defaultTarget : Math.min(days, this.data.newTeamTarget)
    });
  },

  stepNewTeamTarget(e) {
    const delta = Number(e.currentTarget.dataset.delta) || 0;
    const next = Math.max(1, Math.min(this.data.newTeamDuration, this.data.newTeamTarget + delta));
    this.setData({ newTeamTarget: next });
  },

  selectNewTeamCategory(e) {
    this.setData({ newTeamCategoryId: e.currentTarget.dataset.id || 'all' });
  },

  onNewTeamPublicChange(e) {
    this.setData({ newTeamIsPublic: Boolean(e.detail.value) });
  },

  onNewTeamMaxInput(e) {
    this.setData({ newTeamMaxMembers: e.detail.value });
  },

  async confirmCreateTeam() {
    const name = (this.data.newTeamName || '').trim();
    if (!name) {
      wx.showToast({ title: '请输入小队名称', icon: 'none' });
      return;
    }
    const openid = await api.ensureOpenid();
    if (!openid) {
      wx.showToast({ title: '请稍后重试', icon: 'none' });
      return;
    }

    const maxMembers = Math.max(2, Math.min(100, Number(this.data.newTeamMaxMembers) || 30));
    wx.showLoading({ title: '创建小队...' });
    try {
      const res = await api.createTeam({
        openid,
        name,
        description: (this.data.newTeamDesc || '').trim(),
        categoryId: this.data.newTeamCategoryId,
        durationDays: this.data.newTeamDuration,
        targetDays: this.data.newTeamTarget,
        isPublic: this.data.newTeamIsPublic,
        maxMembers,
        startDate: dateUtil.getTodayKey()
      });
      wx.hideLoading();
      if (res && res.ok && res.team) {
        this.setData({ showCreateTeamModal: false });
        wx.showToast({ title: '小队创建成功！', icon: 'success' });
        await this.loadTeamsList();
        await this.loadTeamDetail(res.team.id);
      }
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: err.message || '创建失败', icon: 'none' });
    }
  },

  // ================= 点赞与跳转 =================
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
        const key = source === 'team' ? 'teamFeed' : 'publicFeed';
        const updated = (this.data[key] || []).map(item =>
          String(item.id) === String(checkinId)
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

  // ================= 微信分享（打卡记录 / 小队邀请） =================
  onShareAppMessage(res) {
    const state = storage.loadState();
    const todayKey = dateUtil.getTodayKey();
    const totalStats = dateUtil.calculateTotalStats(state.checkinDates);
    const userName = (state.user && state.user.name) || '';
    const ds = (res && res.from === 'button' && res.target && res.target.dataset) || {};

    if (ds.shareType === 'team' && this.data.activeTeam) {
      return shareUtil.buildTeamSharePayload({
        team: this.data.activeTeam,
        userName
      });
    }

    if (this.data.activeMode === 'team' && this.data.activeTeam && ds.shareType !== 'feed') {
      return shareUtil.buildTeamSharePayload({
        team: this.data.activeTeam,
        userName
      });
    }

    let shareRecord = null;
    let shareUserName = userName;
    let shareTotalDays = totalStats.totalDays;
    let shareDateKey = todayKey;

    if (ds.shareType === 'feed' && ds.id) {
      const list = ds.source === 'team' ? this.data.teamFeed : this.data.publicFeed;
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

    return shareUtil.buildSharePayload({
      record: shareRecord,
      totalDays: shareTotalDays,
      userName: shareUserName,
      dateKey: shareDateKey,
      todayKey,
      isPublicMode: true
    });
  }
});
