// miniprogram/utils/constants.js

const CATEGORIES = [
  { id: 'run', name: '跑步', emoji: '🏃', cls: 'cat-run', accent: '#F97316' },
  { id: 'gym', name: '力量健身', emoji: '🏋️', cls: 'cat-gym', accent: '#6366F1' },
  { id: 'hike', name: '徒步登山', emoji: '🥾', cls: 'cat-hike', accent: '#10B981' },
  { id: 'ball', name: '球类运动', emoji: '🏀', cls: 'cat-ball', accent: '#F59E0B' },
  { id: 'cycle', name: '骑行', emoji: '🚴', cls: 'cat-cycle', accent: '#06B6D4' },
  { id: 'swim', name: '游泳', emoji: '🏊', cls: 'cat-swim', accent: '#0EA5E9' },
  { id: 'yoga', name: '瑜伽普拉提', emoji: '🧘', cls: 'cat-yoga', accent: '#A855F7' },
  { id: 'hiit', name: '燃脂有氧', emoji: '🔥', cls: 'cat-hiit', accent: '#F43F5E' },
  { id: 'free', name: '自由', emoji: '✨', cls: 'cat-free', accent: '#14B8A6' },
  { id: 'study', name: '学习', emoji: '📚', cls: 'cat-study', accent: '#2563EB' }
];

const WEEKDAYS = [
  { id: 1, label: '一' },
  { id: 2, label: '二' },
  { id: 3, label: '三' },
  { id: 4, label: '四' },
  { id: 5, label: '五' },
  { id: 6, label: '六' },
  { id: 0, label: '日' }
];

const DURATION_OPTIONS = ['20分钟', '30分钟', '45分钟', '60分钟+', '5公里'];

const MOOD_OPTIONS = [
  { value: '状态爆棚', label: '🔥 状态爆棚' },
  { value: '微调计划', label: '🔄 微调计划' },
  { value: '勉强完成', label: '💦 勉强完成' }
];

const QUICK_NOTES = [
  { label: '下雨改室内爬楼', text: '下雨改室内爬楼30分钟，心率拉满' },
  { label: '减量保底完成', text: '状态一般，减量完成核心训练25分钟' },
  { label: '超额加练', text: '超额发挥！额外加了2公里慢跑放松' }
];

function getCategory(id) {
  return CATEGORIES.find(item => item.id === id) || CATEGORIES[0];
}

function getMoodLabel(mood) {
  const val = String(mood || '').trim();
  if (!val) return '';
  const found = MOOD_OPTIONS.find(item => item.value === val || item.label === val);
  return found ? found.label : val;
}

function formatCycleBadge(plan) {
  if (plan.cycleType === 'weekly') {
    if (!plan.days || plan.days.length === 0) return '每周自定义';
    if (plan.days.length === 7) return '每天循环';
    const order = [1, 2, 3, 4, 5, 6, 0];
    const sorted = [...plan.days].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const names = sorted.map(d => {
      const found = WEEKDAYS.find(w => w.id === d);
      return found ? found.label : '';
    });
    return `每周${names.join('、')}`;
  }
  if (!plan.dates || plan.dates.length === 0) return '每月自定义';
  const sorted = [...plan.dates].sort((a, b) => a - b);
  const preview = sorted.length > 4
    ? `${sorted.slice(0, 4).join('、')}等${sorted.length}天`
    : `${sorted.join('、')}号`;
  return `每月 ${preview}`;
}

module.exports = {
  CATEGORIES,
  WEEKDAYS,
  DURATION_OPTIONS,
  MOOD_OPTIONS,
  QUICK_NOTES,
  getCategory,
  getMoodLabel,
  formatCycleBadge
};
