// miniprogram/pages/plans/plans.js
const storage = require('../../utils/storage');
const {
  CATEGORIES,
  WEEKDAYS,
  getCategory,
  formatCycleBadge
} = require('../../utils/constants');

Page({
  data: {
    filterCategory: 'all',
    totalCount: 0,
    filterCategories: [],
    filteredPlans: [],
    emptyEmoji: '📋',
    categories: CATEGORIES,

    showCreateModal: false,
    form: {
      categoryId: 'run',
      name: '',
      target: '',
      cycleType: 'weekly',
      selectedDays: [1, 3, 5],
      selectedDates: [1, 15],
      addToToday: true
    },
    weekdayItems: [],
    monthDateItems: []
  },

  onShow() {
    this.refreshPlans();
    storage.afterHydrateIfPending(() => {
      this.refreshPlans();
    });
  },

  refreshPlans() {
    const state = storage.loadState();
    const { filterCategory } = this.data;

    const filterCategories = CATEGORIES.map(c => ({
      ...c,
      count: state.plans.filter(p => p.categoryId === c.id).length
    }));

    const list = filterCategory === 'all'
      ? state.plans
      : state.plans.filter(p => p.categoryId === filterCategory);

    const filteredPlans = list.map(plan => {
      const cat = getCategory(plan.categoryId);
      return {
        ...plan,
        catName: cat.name,
        catEmoji: cat.emoji,
        catCls: cat.cls,
        cycleLabel: formatCycleBadge(plan)
      };
    });

    const emptyEmoji = filterCategory === 'all' ? '📋' : getCategory(filterCategory).emoji;

    this.setData({
      totalCount: state.plans.length,
      filterCategories,
      filteredPlans,
      emptyEmoji
    });
  },

  noop() {},

  setFilter(e) {
    this.setData({ filterCategory: e.currentTarget.dataset.cat });
    this.refreshPlans();
  },

  togglePlanActive(e) {
    const planId = e.currentTarget.dataset.id;
    const state = storage.loadState();
    const plan = state.plans.find(p => p.id === planId);
    if (!plan) return;
    plan.active = Boolean(e.detail.value);
    storage.saveState(state);
    storage.pushProfileToServer(state, { includePlans: true, includeOther: false });
    this.refreshPlans();
    wx.showToast({
      title: plan.active ? `已启用「${plan.name}」` : `已暂停「${plan.name}」`,
      icon: 'none'
    });
  },

  addPlanToToday(e) {
    const planId = e.currentTarget.dataset.id;
    const state = storage.loadState();
    const plan = state.plans.find(p => p.id === planId);
    if (!plan) return;
    plan.forToday = true;
    plan.active = true;
    storage.saveState(state);
    storage.pushProfileToServer(state, { includePlans: true, includeOther: false });
    this.refreshPlans();
    wx.showToast({ title: '已加入今日打卡', icon: 'success' });
  },

  deletePlan(e) {
    const planId = e.currentTarget.dataset.id;
    const state = storage.loadState();
    const target = state.plans.find(p => p.id === planId);
    if (!target) return;

    wx.showModal({
      title: '删除计划',
      content: `确定要删除「${target.name}」吗？`,
      confirmColor: '#F43F5E',
      success: res => {
        if (!res.confirm) return;
        const latest = storage.loadState();
        latest.plans = latest.plans.filter(p => p.id !== planId);
        storage.saveState(latest);
        storage.pushProfileToServer(latest, {
          includePlans: true,
          includeOther: false,
          allowClearPlans: latest.plans.length === 0
        });
        this.refreshPlans();
        wx.showToast({ title: '已删除计划', icon: 'none' });
      }
    });
  },

  // ================= 新建计划弹窗 =================
  openCreateModal() {
    this.initForm('run');
  },

  openCreateModalForCurrent() {
    const defaultCat = this.data.filterCategory === 'all' ? 'run' : this.data.filterCategory;
    this.initForm(defaultCat);
  },

  initForm(categoryId) {
    const form = {
      categoryId,
      name: '',
      target: '',
      cycleType: 'weekly',
      selectedDays: [1, 3, 5],
      selectedDates: [1, 15],
      addToToday: true
    };
    this.setData({
      showCreateModal: true,
      form,
      weekdayItems: this.buildWeekdayItems(form.selectedDays),
      monthDateItems: this.buildMonthDateItems(form.selectedDates)
    });
  },

  closeCreateModal() {
    this.setData({ showCreateModal: false });
  },

  buildWeekdayItems(selectedDays) {
    return WEEKDAYS.map(w => ({
      ...w,
      selected: selectedDays.includes(w.id)
    }));
  },

  buildMonthDateItems(selectedDates) {
    const arr = [];
    for (let d = 1; d <= 31; d++) {
      arr.push({ num: d, selected: selectedDates.includes(d) });
    }
    return arr;
  },

  selectFormCategory(e) {
    this.setData({ 'form.categoryId': e.currentTarget.dataset.id });
  },

  onNameInput(e) {
    this.setData({ 'form.name': e.detail.value });
  },

  onTargetInput(e) {
    this.setData({ 'form.target': e.detail.value });
  },

  switchCycleMode(e) {
    this.setData({ 'form.cycleType': e.currentTarget.dataset.mode });
  },

  toggleWeekday(e) {
    const dayId = Number(e.currentTarget.dataset.day);
    const days = [...this.data.form.selectedDays];
    const idx = days.indexOf(dayId);
    if (idx > -1) {
      if (days.length === 1) {
        wx.showToast({ title: '每周至少保留 1 天', icon: 'none' });
        return;
      }
      days.splice(idx, 1);
    } else {
      days.push(dayId);
    }
    this.setData({
      'form.selectedDays': days,
      weekdayItems: this.buildWeekdayItems(days)
    });
  },

  toggleMonthDate(e) {
    const num = Number(e.currentTarget.dataset.num);
    const dates = [...this.data.form.selectedDates];
    const idx = dates.indexOf(num);
    if (idx > -1) {
      if (dates.length === 1) {
        wx.showToast({ title: '每月至少选择 1 天', icon: 'none' });
        return;
      }
      dates.splice(idx, 1);
    } else {
      dates.push(num);
    }
    this.setData({
      'form.selectedDates': dates,
      monthDateItems: this.buildMonthDateItems(dates)
    });
  },

  onAddToTodayChange(e) {
    this.setData({ 'form.addToToday': Boolean(e.detail.value) });
  },

  savePlan() {
    const { form } = this.data;
    const name = (form.name || '').trim();
    const target = (form.target || '').trim();
    if (!name) {
      wx.showToast({ title: '请先输入计划名称', icon: 'none' });
      return;
    }

    const cat = getCategory(form.categoryId);
    const now = new Date();
    const matchesToday = form.cycleType === 'weekly'
      ? form.selectedDays.includes(now.getDay())
      : form.selectedDates.includes(now.getDate());

    const defaultTarget = cat.id === 'study'
      ? '坚持完成今日学习任务'
      : (cat.id === 'free' ? '坚持完成今日自由计划' : `坚持完成今日${cat.name}训练`);

    const newPlan = {
      id: `p_${Date.now()}`,
      categoryId: form.categoryId,
      name,
      target: target || defaultTarget,
      cycleType: form.cycleType,
      days: [...form.selectedDays],
      dates: [...form.selectedDates],
      active: true,
      forToday: form.addToToday || matchesToday,
      completedToday: false,
      checkinData: null
    };

    const state = storage.loadState();
    state.plans.unshift(newPlan);
    storage.saveState(state);
    storage.pushProfileToServer(state, { includePlans: true, includeOther: false });

    this.setData({ showCreateModal: false });
    this.refreshPlans();
    wx.showToast({ title: '计划已保存', icon: 'success' });

    if (newPlan.forToday) {
      setTimeout(() => {
        wx.switchTab({ url: '/pages/today/today' });
      }, 450);
    }
  }
});
