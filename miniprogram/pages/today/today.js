// miniprogram/pages/today/today.js
const storage = require('../../utils/storage');
const dateUtil = require('../../utils/date');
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
    todayFullLabel: '',
    streakStats: {
      currentStreak: 0,
      longestStreak: 0,
      totalDays: 0,
      checkedInToday: false,
      rangeText: ''
    },
    recent7Days: [],
    boundGroup: null,
    todayPlans: [],
    extraCheckins: [],

    // 完整打卡日历弹窗
    showCalendarModal: false,
    calYear: 0,
    calMonth: 0,
    calendarData: { title: '', checkedCountInMonth: 0, cells: [] },

    // 记录实况 / 临时加练弹窗
    showLogModal: false,
    logMode: 'custom', // 'custom' | 'extra'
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

    // 打卡成功反馈弹窗
    showSuccessModal: false,
    successInfo: null,

    // 当前准备好用于转发的动态消息参数
    sharePayload: null
  },

  onShow() {
    this.refreshPage();
  },

  async refreshPage() {
    const state = storage.loadState();
    const todayKey = dateUtil.getTodayKey();
    const streakStats = dateUtil.calculateStreakStats(state.checkinDates);
    const recent7Days = dateUtil.buildRecent7Days(state.checkinDates);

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

    const extraCheckins = (state.extraCheckins || []).map(item => {
      const cat = getCategory(item.categoryId);
      return {
        ...item,
        catName: cat.name,
        catEmoji: cat.emoji,
        catCls: cat.cls
      };
    });

    const group = storage.getBoundGroup(state);
    const boundGroup = group ? {
      id: group.id,
      name: group.name,
      roomLimit: group.roomLimit || 50,
      memberCount: storage.countGroupTodayMembers(group),
      sentToday: Boolean(group.dailyCard && group.dailyCard.dateKey === todayKey && group.dailyCard.sentToday),
      activityId: (group.dailyCard && group.dailyCard.activityId) || ''
    } : null;

    const now = new Date();
    const calYear = this.data.calYear || now.getFullYear();
    const calMonth = this.data.calMonth || (now.getMonth() + 1);

    this.setData({
      todayFullLabel: dateUtil.getTodayFullLabel(),
      streakStats,
      recent7Days,
      boundGroup,
      todayPlans,
      extraCheckins,
      calYear,
      calMonth,
      calendarData: dateUtil.buildMonthCalendar(calYear, calMonth, state.checkinDates)
    });

    // 提前初始化当前页面的微信动态消息菜单（方案 1）
    if (boundGroup) {
      const sharePayload = await storage.prepareGroupDynamicShare(boundGroup.id);
      this.setData({ sharePayload });
    }
  },

  noop() {},

  goPlansTab() {
    wx.switchTab({ url: '/pages/plans/plans' });
  },

  goGroupTab() {
    wx.switchTab({ url: '/pages/group/group' });
  },

  // ================= 完整连续打卡日历 =================
  openCalendarModal() {
    const state = storage.loadState();
    const now = new Date();
    const calYear = now.getFullYear();
    const calMonth = now.getMonth() + 1;
    this.setData({
      showCalendarModal: true,
      calYear,
      calMonth,
      calendarData: dateUtil.buildMonthCalendar(calYear, calMonth, state.checkinDates)
    });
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
    this.setData({
      calYear,
      calMonth,
      calendarData: dateUtil.buildMonthCalendar(calYear, calMonth, state.checkinDates)
    });
  },

  nextCalendarMonth() {
    let { calYear, calMonth } = this.data;
    calMonth += 1;
    if (calMonth > 12) {
      calMonth = 1;
      calYear += 1;
    }
    const state = storage.loadState();
    this.setData({
      calYear,
      calMonth,
      calendarData: dateUtil.buildMonthCalendar(calYear, calMonth, state.checkinDates)
    });
  },

  // ================= 打卡动作：一键完成 / 记录实况 / 临时加练 =================
  async handleQuickCheckin(e) {
    const planId = e.currentTarget.dataset.id;
    const state = storage.loadState();
    const plan = state.plans.find(p => p.id === planId);
    if (!plan) return;

    const timeStr = dateUtil.getCurrentTimeStr();
    const actualText = `按计划完成：${plan.name}（${plan.target}）`;
    plan.completedToday = true;
    plan.checkinData = {
      time: timeStr,
      isCustom: false,
      duration: '按计划完成',
      actualText,
      mood: '状态爆棚'
    };
    storage.saveState(state);

    await this.afterCheckin({
      categoryId: plan.categoryId,
      planName: plan.name,
      actualText,
      duration: '按计划完成',
      mood: '状态爆棚',
      isCustom: false,
      time: timeStr
    });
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

  async submitLogForm() {
    const { logMode, logPlanId, logCategoryId, logDuration, logMood, logNote } = this.data;
    const noteTrim = (logNote || '').trim();
    const timeStr = dateUtil.getCurrentTimeStr();
    const state = storage.loadState();

    if (logMode === 'custom') {
      const plan = state.plans.find(p => p.id === logPlanId);
      if (!plan) return;
      const cat = getCategory(plan.categoryId);
      const actualText = noteTrim || `微调完成了今日${cat.name}训练，耗时 ${logDuration}。`;
      plan.completedToday = true;
      plan.checkinData = {
        time: timeStr,
        isCustom: true,
        duration: logDuration,
        actualText,
        mood: logMood
      };
      storage.saveState(state);
      this.setData({ showLogModal: false });

      await this.afterCheckin({
        categoryId: plan.categoryId,
        planName: plan.name,
        actualText,
        duration: logDuration,
        mood: logMood,
        isCustom: true,
        time: timeStr
      });
    } else {
      const cat = getCategory(logCategoryId);
      const actualText = noteTrim || `临时加练${cat.name} ${logDuration}，动起来超爽！`;
      const extraItem = {
        id: `ex_${Date.now()}`,
        categoryId: logCategoryId,
        duration: logDuration,
        actualText,
        mood: logMood,
        time: timeStr
      };
      state.extraCheckins.unshift(extraItem);
      storage.saveState(state);
      this.setData({ showLogModal: false });

      await this.afterCheckin({
        categoryId: logCategoryId,
        planName: `${cat.name} · 临时加练`,
        actualText,
        duration: logDuration,
        mood: logMood,
        isCustom: true,
        time: timeStr
      });
    }
  },

  async afterCheckin(record) {
    const syncRes = await storage.completeCheckinAndAutoSync(record);
    await this.refreshPage();

    this.setData({
      showSuccessModal: true,
      successInfo: {
        record,
        streak: syncRes.streakStats.currentStreak,
        rangeText: syncRes.streakStats.rangeText,
        groupName: syncRes.group ? syncRes.group.name : '我的打卡群',
        memberCount: syncRes.memberCount,
        roomLimit: syncRes.roomLimit,
        cardActiveToday: syncRes.cardActiveToday
      }
    });
  },

  closeSuccessModal() {
    this.setData({ showSuccessModal: false });
  },

  copyRelayText() {
    const info = this.data.successInfo;
    if (!info || !info.record) return;
    const state = storage.loadState();
    const cat = getCategory(info.record.categoryId);
    const text = [
      `【律动打卡 · ${dateUtil.getTodayShortLabel()}】`,
      `✅ ${state.user.name} 已完成今日运动！`,
      `${cat.emoji} 项目：${info.record.planName}`,
      `📝 实况：${info.record.actualText}`,
      `🔥 连续打卡第 ${info.streak} 天（${info.rangeText}）`
    ].join('\n');

    wx.setClipboardData({
      data: text,
      success: () => {
        wx.showToast({ title: '接龙文案已复制', icon: 'success' });
      }
    });
  },

  /**
   * 微信原生转发回调（方案 1：发出带有 activityId 的动态消息卡片）
   */
  onShareAppMessage() {
    const payload = this.data.sharePayload;
    const group = (payload && payload.group) || this.data.boundGroup;
    const groupId = group ? group.id : 'g1';
    const groupName = group ? group.name : '自律健身搭子群';
    const activityId = (payload && payload.activityId) || (group && group.activityId) || '';
    const roomLimit = (group && group.roomLimit) || 50;
    const streak = this.data.streakStats.currentStreak;

    // 标记今日动态消息卡片已发出，后续打卡自动走 setUpdatableMsg 刷新
    storage.markDailyCardSent(groupId);
    setTimeout(() => {
      this.setData({ showSuccessModal: false });
      this.refreshPage();
    }, 500);

    return {
      title: `🔥 我已连续打卡 ${streak} 天！点击加入「${groupName}」今日打卡接龙`,
      path: `/pages/group/group?groupId=${encodeURIComponent(groupId)}&groupName=${encodeURIComponent(groupName)}&activityId=${encodeURIComponent(activityId)}&roomLimit=${roomLimit}`
    };
  }
});
