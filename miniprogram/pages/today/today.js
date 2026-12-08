// miniprogram/pages/today/today.js
const api = require('../../utils/api');
const storage = require('../../utils/storage');
const dateUtil = require('../../utils/date');
const shareUtil = require('../../utils/share');
const {
  CATEGORIES,
  DURATION_OPTIONS,
  MOOD_OPTIONS,
  QUICK_NOTES,
  getCategory,
  formatCycleBadge
} = require('../../utils/constants');

Page({
  data: {
    todayShortLabel: '',
    user: { name: '运动搭子', avatarText: '运' },
    totalDays: 0,
    checkedInToday: false,
    pendingCount: 0,
    publishToPublic: true,
    boundGroup: null,
    todayPlans: [],
    extraCheckins: [],

    // 完整打卡日历弹窗
    showCalendarModal: false,
    calYear: 0,
    calMonth: 0,
    calendarData: { title: '', checkedCountInMonth: 0, cells: [] },
    selectedCalDate: '',
    loadingCalDetail: false,
    calDayRecords: [],

    // 昵称设置弹窗
    showNicknameModal: false,
    nicknameDraft: '',

    // 记录实况 / 临时加练弹窗
    showLogModal: false,
    logMode: 'custom',
    logPlanId: '',
    logOrigPlan: null,
    logCategoryId: 'hiit',
    logDuration: '30分钟',
    logMood: '状态爆棚',
    logNote: '',
    categories: CATEGORIES,
    durationOptions: DURATION_OPTIONS,
    moodOptions: MOOD_OPTIONS,
    quickNotes: QUICK_NOTES,

    // 打卡成功弹窗
    showSuccessModal: false,
    successInfo: null,
    sharePayload: null,

    // 仅在微信开发者工具中展示的环境提示条（真机不展示）
    devEnv: null
  },

  onLoad() {
    // 首次启动等待云端同步后自动刷新界面
    storage.hydrateFromServer().then(() => {
      this.refreshPage();
    });
  },

  onShow() {
    this.refreshPage();
    storage.afterHydrateIfPending(() => {
      this.refreshPage();
    });
  },

  async refreshPage() {
    const state = storage.loadState();
    const todayKey = dateUtil.getTodayKey();
    const totalStats = dateUtil.calculateTotalStats(state.checkinDates);

    const todayPlans = state.plans
      .filter(p => p.active && p.forToday)
      .map(p => {
        const cat = getCategory(p.categoryId);
        return {
          ...p,
          catName: cat.name,
          catEmoji: cat.emoji,
          catCls: cat.cls,
          cycleLabel: formatCycleBadge(p)
        };
      });

    const pendingCount = todayPlans.filter(p => !p.completedToday).length;

    const extraCheckins = (state.extraCheckins || []).map(item => {
      const cat = getCategory(item.categoryId);
      const isGeneral = cat.id === 'study' || cat.id === 'free';
      return {
        ...item,
        catName: cat.name,
        catEmoji: cat.emoji,
        catCls: cat.cls,
        displayName: item.planName || (isGeneral ? `${cat.name} · 打卡` : `${cat.name} · 加练`)
      };
    });

    const group = storage.getBoundGroup(state);
    const boundGroup = group ? {
      id: group.id,
      name: group.name,
      roomLimit: group.roomLimit || 50,
      memberCount: (group.dailyCard && group.dailyCard.dateKey === todayKey && group.dailyCard.memberCount) || 0,
      sentToday: Boolean(group.dailyCard && group.dailyCard.dateKey === todayKey && group.dailyCard.sentToday),
      activityId: (group.dailyCard && group.dailyCard.activityId) || ''
    } : null;

    const now = new Date();
    const calYear = this.data.calYear || now.getFullYear();
    const calMonth = this.data.calMonth || (now.getMonth() + 1);

    const env = api.getEnvSummary();
    const devEnv = env.isDevtools ? env : null;

    this.setData({
      todayShortLabel: dateUtil.getTodayShortLabel(),
      user: state.user,
      totalDays: totalStats.totalDays,
      checkedInToday: totalStats.checkedInToday,
      pendingCount,
      publishToPublic: state.publishToPublic !== false,
      boundGroup,
      todayPlans,
      extraCheckins,
      calYear,
      calMonth,
      calendarData: dateUtil.buildMonthCalendar(calYear, calMonth, state.checkinDates),
      devEnv
    });

    if (boundGroup) {
      const sharePayload = await storage.prepareGroupDynamicShare(boundGroup.id);
      this.setData({ sharePayload });
    } else {
      this.setData({ sharePayload: null });
    }
  },

  noop() {},

  switchDevEnv() {
    if (!api.isDevtools()) return;
    wx.showActionSheet({
      itemList: [
        '本地后端（127.0.0.1:8010，推荐调试）',
        '线上只读模式（看线上数据，拦截写入）'
      ],
      success: res => {
        const target = res.tapIndex === 0 ? api.LOCAL_API_BASE_URL : api.PROD_API_BASE_URL;
        api.setApiBaseUrl(target);
        wx.showToast({
          title: res.tapIndex === 0 ? '已切至本地后端' : '已切至线上只读模式',
          icon: 'none'
        });
        storage.hydrateFromServer({ force: true }).then(() => {
          this.refreshPage();
        });
      }
    });
  },

  goPlansTab() {
    wx.switchTab({ url: '/pages/plans/plans' });
  },

  goGroupTab() {
    wx.switchTab({ url: '/pages/group/group' });
  },

  goHistoryPage() {
    if (this.data.showCalendarModal) {
      this.setData({ showCalendarModal: false });
    }
    wx.navigateTo({ url: '/pages/history/history' });
  },

  handleImportStarter() {
    storage.importStarterPlans();
    this.refreshPage();
    wx.showToast({ title: '已导入 2 项推荐计划', icon: 'success' });
  },

  // ================= 昵称设置 =================
  openNicknameModal() {
    this.setData({
      showNicknameModal: true,
      nicknameDraft: this.data.user.name || ''
    });
  },

  closeNicknameModal() {
    this.setData({ showNicknameModal: false });
  },

  onNicknameInput(e) {
    this.setData({ nicknameDraft: e.detail.value });
  },

  async saveNickname() {
    const val = (this.data.nicknameDraft || '').trim();
    if (!val) {
      wx.showToast({ title: '请输入昵称', icon: 'none' });
      return;
    }
    wx.showLoading({ title: '保存中...' });
    try {
      await storage.updateNickname(val);
      wx.hideLoading();
      this.setData({ showNicknameModal: false });
      this.refreshPage();
      wx.showToast({ title: '昵称已更新', icon: 'success' });
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: err.message || '保存失败', icon: 'none' });
    }
  },

  // ================= 完整打卡日历 =================
  pickDefaultCalendarDate(calendarData) {
    const cells = (calendarData && calendarData.cells) || [];
    const todayCell = cells.find(c => !c.empty && c.isToday && c.checked);
    if (todayCell) return todayCell.key;

    const checkedCells = cells.filter(c => !c.empty && c.checked);
    if (checkedCells.length > 0) {
      return checkedCells[checkedCells.length - 1].key;
    }

    const anyToday = cells.find(c => !c.empty && c.isToday);
    return anyToday ? anyToday.key : '';
  },

  openCalendarModal() {
    const state = storage.loadState();
    const now = new Date();
    const calYear = now.getFullYear();
    const calMonth = now.getMonth() + 1;
    const calendarData = dateUtil.buildMonthCalendar(calYear, calMonth, state.checkinDates);
    const defaultDate = this.pickDefaultCalendarDate(calendarData);

    this.setData({
      showCalendarModal: true,
      calYear,
      calMonth,
      calendarData,
      selectedCalDate: defaultDate,
      calDayRecords: []
    });

    if (defaultDate) {
      this.loadCalendarDateDetail(defaultDate);
    }
  },

  closeCalendarModal() {
    this.setData({ showCalendarModal: false });
  },

  prevCalendarMonth() {
    let { calYear, calMonth } = this.data;
    calMonth -= 1;
    if (calMonth < 1) {
      calMonth = 12;
      calYear -= 1;
    }
    const state = storage.loadState();
    const calendarData = dateUtil.buildMonthCalendar(calYear, calMonth, state.checkinDates);
    const defaultDate = this.pickDefaultCalendarDate(calendarData);

    this.setData({
      calYear,
      calMonth,
      calendarData,
      selectedCalDate: defaultDate,
      calDayRecords: []
    });

    if (defaultDate) {
      this.loadCalendarDateDetail(defaultDate);
    }
  },

  nextCalendarMonth() {
    let { calYear, calMonth } = this.data;
    calMonth += 1;
    if (calMonth > 12) {
      calMonth = 1;
      calYear += 1;
    }
    const state = storage.loadState();
    const calendarData = dateUtil.buildMonthCalendar(calYear, calMonth, state.checkinDates);
    const defaultDate = this.pickDefaultCalendarDate(calendarData);

    this.setData({
      calYear,
      calMonth,
      calendarData,
      selectedCalDate: defaultDate,
      calDayRecords: []
    });

    if (defaultDate) {
      this.loadCalendarDateDetail(defaultDate);
    }
  },

  selectCalendarDate(e) {
    const { key, future } = e.currentTarget.dataset;
    if (!key || future) return;
    if (key === this.data.selectedCalDate && !this.data.loadingCalDetail) return;

    this.setData({
      selectedCalDate: key,
      calDayRecords: []
    });
    this.loadCalendarDateDetail(key);
  },

  async loadCalendarDateDetail(dateKey) {
    if (!dateKey) return;
    this.setData({ loadingCalDetail: true });
    try {
      const openid = await api.ensureOpenid();
      if (!openid) {
        if (this.data.selectedCalDate === dateKey) {
          this.setData({ loadingCalDetail: false, calDayRecords: [] });
        }
        return;
      }
      const res = await api.fetchMyCheckins({
        openid,
        dateKey,
        limit: 20,
        offset: 0
      });
      if (this.data.selectedCalDate !== dateKey) return;
      const records = ((res && res.records) || []).map(item => {
        const cat = getCategory(item.categoryId);
        return {
          ...item,
          catEmoji: cat.emoji,
          catName: cat.name
        };
      });
      this.setData({
        calDayRecords: records,
        loadingCalDetail: false
      });
    } catch (err) {
      console.warn('[律动打卡] 加载日历当日记录失败:', err.message);
      if (this.data.selectedCalDate === dateKey) {
        this.setData({ loadingCalDetail: false, calDayRecords: [] });
      }
    }
  },

  // ================= 打卡动作 =================
  async handleQuickCheckin(e) {
    const planId = e.currentTarget.dataset.id;
    const state = storage.loadState();
    const plan = state.plans.find(p => p.id === planId);
    if (!plan) return;

    const timeStr = dateUtil.getCurrentTimeStr();
    const actualText = `按计划完成：${plan.name}（${plan.target}）`;

    wx.showLoading({ title: '打卡中...' });
    try {
      const syncRes = await storage.submitCheckin({
        categoryId: plan.categoryId,
        planName: plan.name,
        actualText,
        duration: '按计划完成',
        mood: '状态爆棚',
        isCustom: false,
        time: timeStr
      });

      const latest = storage.loadState();
      const target = latest.plans.find(p => p.id === planId);
      if (target) {
        target.completedToday = true;
        target.checkinData = {
          time: timeStr,
          isCustom: false,
          duration: '按计划完成',
          actualText,
          mood: '状态爆棚'
        };
        storage.saveState(latest);
        storage.pushProfileToServer(latest, { includePlans: true, includeOther: false });
      }

      wx.hideLoading();
      await this.refreshPage();
      this.showCheckinSuccess({
        record: {
          categoryId: plan.categoryId,
          planName: plan.name,
          actualText,
          duration: '按计划完成',
          mood: '状态爆棚'
        },
        syncRes
      });
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: err.message || '打卡失败，请重试', icon: 'none' });
    }
  },

  openCustomLogModal(e) {
    const planId = e.currentTarget.dataset.id;
    const state = storage.loadState();
    const plan = state.plans.find(p => p.id === planId);
    if (!plan) return;
    const cat = getCategory(plan.categoryId);

    this.setData({
      showLogModal: true,
      logMode: 'custom',
      logPlanId: plan.id,
      logOrigPlan: {
        name: plan.name,
        target: plan.target,
        catEmoji: cat.emoji,
        catCls: cat.cls
      },
      logCategoryId: plan.categoryId,
      logDuration: (plan.checkinData && plan.checkinData.duration) || '30分钟',
      logMood: (plan.checkinData && plan.checkinData.mood) || '微调计划',
      logNote: (plan.checkinData && plan.checkinData.isCustom) ? plan.checkinData.actualText : ''
    });
  },

  openExtraWorkoutModal() {
    this.setData({
      showLogModal: true,
      logMode: 'extra',
      logPlanId: '',
      logOrigPlan: null,
      logCategoryId: 'hiit',
      logDuration: '30分钟',
      logMood: '状态爆棚',
      logNote: ''
    });
  },

  closeLogModal() {
    this.setData({ showLogModal: false });
  },

  selectLogCategory(e) {
    this.setData({ logCategoryId: e.currentTarget.dataset.id });
  },

  selectLogDuration(e) {
    this.setData({ logDuration: e.currentTarget.dataset.val });
  },

  selectLogMood(e) {
    this.setData({ logMood: e.currentTarget.dataset.val });
  },

  onLogNoteInput(e) {
    this.setData({ logNote: e.detail.value });
  },

  fillQuickNote(e) {
    this.setData({ logNote: e.currentTarget.dataset.text });
  },

  onPublishPublicChange(e) {
    const val = Boolean(e.detail.value);
    const state = storage.loadState();
    state.publishToPublic = val;
    storage.saveState(state);
    this.setData({ publishToPublic: val });
    storage.pushProfileToServer(state, { includePlans: false, includeOther: true });
  },

  async submitLogForm() {
    const { logMode, logPlanId, logCategoryId, logDuration, logMood, logNote } = this.data;
    const noteTrim = (logNote || '').trim();
    const timeStr = dateUtil.getCurrentTimeStr();
    const state = storage.loadState();

    wx.showLoading({ title: '提交中...' });
    try {
      if (logMode === 'custom') {
        const plan = state.plans.find(p => p.id === logPlanId);
        if (!plan) {
          wx.hideLoading();
          return;
        }
        const cat = getCategory(plan.categoryId);
        const defaultCustomText = (cat.id === 'study' || cat.id === 'free')
          ? `微调完成了今日${cat.name}打卡，耗时 ${logDuration}。`
          : `微调完成了今日${cat.name}训练，耗时 ${logDuration}。`;
        const actualText = noteTrim || defaultCustomText;

        const syncRes = await storage.submitCheckin({
          categoryId: plan.categoryId,
          planName: plan.name,
          actualText,
          duration: logDuration,
          mood: logMood,
          isCustom: true,
          time: timeStr
        });

        const latest = storage.loadState();
        const target = latest.plans.find(p => p.id === logPlanId);
        if (target) {
          target.completedToday = true;
          target.checkinData = {
            time: timeStr,
            isCustom: true,
            duration: logDuration,
            actualText,
            mood: logMood
          };
          storage.saveState(latest);
          storage.pushProfileToServer(latest, { includePlans: true, includeOther: false });
        }

        wx.hideLoading();
        this.setData({ showLogModal: false });
        await this.refreshPage();
        this.showCheckinSuccess({
          record: {
            categoryId: plan.categoryId,
            planName: plan.name,
            actualText,
            duration: logDuration,
            mood: logMood
          },
          syncRes
        });
      } else {
        const cat = getCategory(logCategoryId);
        const defaultExtraText = cat.id === 'study'
          ? `临时打卡学习 ${logDuration}，学有所获！`
          : (cat.id === 'free'
            ? `自由打卡 ${logDuration}，充实又自在！`
            : `临时加练${cat.name} ${logDuration}，动起来超爽！`);
        const actualText = noteTrim || defaultExtraText;
        const planName = (cat.id === 'study' || cat.id === 'free')
          ? `${cat.name} · 临时打卡`
          : `${cat.name} · 临时加练`;

        const syncRes = await storage.submitCheckin({
          categoryId: logCategoryId,
          planName,
          actualText,
          duration: logDuration,
          mood: logMood,
          isCustom: true,
          time: timeStr
        });

        const latest = storage.loadState();
        latest.extraCheckins.unshift({
          id: `ex_${Date.now()}`,
          categoryId: logCategoryId,
          planName,
          duration: logDuration,
          actualText,
          mood: logMood,
          time: timeStr
        });
        storage.saveState(latest);

        wx.hideLoading();
        this.setData({ showLogModal: false });
        await this.refreshPage();
        this.showCheckinSuccess({
          record: {
            categoryId: logCategoryId,
            planName,
            actualText,
            duration: logDuration,
            mood: logMood
          },
          syncRes
        });
      }
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: err.message || '提交失败', icon: 'none' });
    }
  },

  showCheckinSuccess({ record, syncRes }) {
    const cat = getCategory(record && record.categoryId);
    this.setData({
      showSuccessModal: true,
      successInfo: {
        record: {
          ...record,
          catName: cat.name,
          catEmoji: cat.emoji,
          catCls: cat.cls
        },
        totalDays: syncRes.totalStats.totalDays,
        hasGroup: Boolean(syncRes.group),
        groupName: syncRes.group ? syncRes.group.name : '',
        memberCount: syncRes.memberCount,
        roomLimit: syncRes.roomLimit,
        cardActiveToday: syncRes.cardActiveToday,
        publishedPublic: syncRes.publishedPublic
      }
    });
  },

  closeSuccessModal() {
    this.setData({ showSuccessModal: false });
  },

  resolveShareRecord(res, state) {
    const ds = (res && res.from === 'button' && res.target && res.target.dataset) || {};
    const shareType = ds.shareType || '';
    const recordId = ds.id || '';

    if (shareType === 'success' && this.data.successInfo && this.data.successInfo.record) {
      return this.data.successInfo.record;
    }

    if (shareType === 'plan' && recordId) {
      const plan = (state.plans || []).find(p => p.id === recordId && p.checkinData);
      if (plan) {
        return {
          categoryId: plan.categoryId,
          planName: plan.name,
          actualText: plan.checkinData.actualText,
          duration: plan.checkinData.duration,
          mood: plan.checkinData.mood
        };
      }
    }

    if (shareType === 'extra' && recordId) {
      const extra = (state.extraCheckins || []).find(item => item.id === recordId);
      if (extra) {
        const cat = getCategory(extra.categoryId);
        return {
          categoryId: extra.categoryId,
          planName: extra.planName || ((cat.id === 'study' || cat.id === 'free') ? `${cat.name} · 临时打卡` : `${cat.name} · 临时加练`),
          actualText: extra.actualText,
          duration: extra.duration,
          mood: extra.mood
        };
      }
    }

    if (this.data.showSuccessModal && this.data.successInfo && this.data.successInfo.record) {
      return this.data.successInfo.record;
    }

    return shareUtil.extractLatestTodayCheckin(state);
  },

  onShareAppMessage(res) {
    const state = storage.loadState();
    const payload = this.data.sharePayload;
    const group = (payload && payload.group) || this.data.boundGroup;
    const totalDays = this.data.totalDays;
    const todayKey = dateUtil.getTodayKey();
    const record = this.resolveShareRecord(res, state);

    const activityId = group ? ((payload && payload.activityId) || group.activityId || '') : '';
    const roomLimit = group ? (group.roomLimit || 50) : 50;

    if (group) {
      storage.markDailyCardSent(group.id);
      setTimeout(() => {
        this.setData({ showSuccessModal: false });
        this.refreshPage();
      }, 500);
    } else if (this.data.showSuccessModal) {
      setTimeout(() => {
        this.setData({ showSuccessModal: false });
      }, 500);
    }

    return shareUtil.buildSharePayload({
      record,
      totalDays,
      userName: state.user && state.user.name,
      group,
      activityId,
      roomLimit,
      dateKey: todayKey,
      todayKey
    });
  }
});
