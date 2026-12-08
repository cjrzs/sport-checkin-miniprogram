// miniprogram/utils/share.js
// 统一构建与解析带打卡内容的微信分享卡片

const { getCategory } = require('./constants');

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function truncateText(value, maxChars) {
  const text = normalizeText(value);
  if (!maxChars || maxChars <= 0) return text;
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

function safeDecode(value) {
  if (value === undefined || value === null) return '';
  const str = String(value);
  try {
    return decodeURIComponent(str);
  } catch (err) {
    return str;
  }
}

function parseTimeScore(timeStr) {
  const match = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return -1;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * 从本地状态中提取今天最近一条打卡记录（兼容固定计划与临时加练）
 */
function extractLatestTodayCheckin(state) {
  if (!state) return null;
  const candidates = [];

  const extras = Array.isArray(state.extraCheckins) ? state.extraCheckins : [];
  extras.forEach((item, idx) => {
    if (!item) return;
    const cat = getCategory(item.categoryId);
    const defaultPlanName = (cat.id === 'study' || cat.id === 'free')
      ? `${cat.name} · 临时打卡`
      : `${cat.name} · 临时加练`;
    candidates.push({
      categoryId: item.categoryId || cat.id,
      planName: normalizeText(item.planName) || defaultPlanName,
      actualText: normalizeText(item.actualText),
      duration: normalizeText(item.duration),
      mood: normalizeText(item.mood),
      time: normalizeText(item.time),
      score: parseTimeScore(item.time),
      // extraCheckins.unshift 保证索引 0 最新，同分钟优先
      order: 10000 - idx
    });
  });

  const plans = Array.isArray(state.plans) ? state.plans : [];
  plans.forEach((plan, idx) => {
    if (!plan || !plan.completedToday || !plan.checkinData) return;
    candidates.push({
      categoryId: plan.categoryId,
      planName: normalizeText(plan.name),
      actualText: normalizeText(plan.checkinData.actualText),
      duration: normalizeText(plan.checkinData.duration),
      mood: normalizeText(plan.checkinData.mood),
      time: normalizeText(plan.checkinData.time),
      score: parseTimeScore(plan.checkinData.time),
      order: idx
    });
  });

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => (b.score - a.score) || (b.order - a.order));
  const best = candidates[0];
  return {
    categoryId: best.categoryId,
    planName: best.planName,
    actualText: best.actualText,
    duration: best.duration,
    mood: best.mood,
    time: best.time
  };
}

/**
 * 生成适合微信分享标题的精炼打卡内容摘要
 */
function formatCheckinSummary(record, maxChars = 34) {
  if (!record) return '';
  const cat = getCategory(record.categoryId);
  const planName = normalizeText(record.planName);
  const actualText = normalizeText(record.actualText);

  let rawSummary = '';
  if (actualText) {
    const isTempExtra = / · 临时(加练|打卡)$/.test(planName);
    if (planName && actualText.includes(planName)) {
      rawSummary = actualText;
    } else if (isTempExtra) {
      rawSummary = actualText.includes(cat.name) ? actualText : `${cat.name}：${actualText}`;
    } else if (planName) {
      rawSummary = `${planName}：${actualText}`;
    } else {
      rawSummary = actualText;
    }
  } else {
    rawSummary = planName || `${cat.name}打卡`;
  }

  return truncateText(rawSummary, maxChars);
}

/**
 * 构建带打卡内容的 onShareAppMessage 返回值 { title, path }
 */
function buildSharePayload({
  record = null,
  totalDays = 0,
  userName = '',
  group = null,
  activityId = '',
  roomLimit = 50,
  dateKey = '',
  todayKey = '',
  isPublicMode = false
} = {}) {
  const daysNum = Number(totalDays) || 0;
  const useGroup = Boolean(group && group.id && !isPublicMode);
  const groupName = useGroup ? normalizeText(group.name) : '';

  let title = '';
  if (record && (normalizeText(record.actualText) || normalizeText(record.planName))) {
    const cat = getCategory(record.categoryId);
    let prefix = '';
    if (dateKey && todayKey && dateKey !== todayKey) {
      prefix = `${cat.emoji} ${dateKey.slice(5)}打卡`;
    } else if (daysNum > 0) {
      prefix = `${cat.emoji} 打卡第${daysNum}天`;
    } else {
      prefix = `${cat.emoji} 今日打卡`;
    }

    const shortGroup = groupName ? truncateText(groupName, 10) : '';
    const suffix = shortGroup ? ` · ${shortGroup}` : '';
    const summary = formatCheckinSummary(record, shortGroup ? 28 : 34);
    title = `${prefix}｜${summary}${suffix}`;
  } else if (useGroup) {
    title = daysNum > 0
      ? `🔥 我已累计打卡 ${daysNum} 天！「${groupName}」今日打卡接龙`
      : `🔥 「${groupName}」今日打卡接龙`;
  } else if (daysNum > 0) {
    title = `🏅 我已累计打卡 ${daysNum} 天，一起来律动打卡吧！`;
  } else {
    title = '🏃 律动打卡广场：一起来坚持打卡吧！';
  }

  const params = [];
  if (useGroup) {
    params.push('tab=group');
    params.push(`groupId=${encodeURIComponent(group.id)}`);
    if (groupName) params.push(`groupName=${encodeURIComponent(groupName)}`);
    if (activityId) params.push(`activityId=${encodeURIComponent(activityId)}`);
    params.push(`roomLimit=${encodeURIComponent(String(Number(roomLimit) || 50))}`);
  }

  if (record && (normalizeText(record.actualText) || normalizeText(record.planName))) {
    const cleanUser = truncateText(userName, 20);
    const cleanPlan = truncateText(record.planName, 30);
    const cleanText = truncateText(record.actualText, 120);
    const cleanMood = truncateText(record.mood, 12);
    const cleanDate = normalizeText(dateKey || todayKey);

    if (cleanUser) params.push(`sharedUser=${encodeURIComponent(cleanUser)}`);
    if (record.categoryId) params.push(`sharedCat=${encodeURIComponent(record.categoryId)}`);
    if (cleanPlan) params.push(`sharedPlan=${encodeURIComponent(cleanPlan)}`);
    if (cleanText) params.push(`sharedText=${encodeURIComponent(cleanText)}`);
    if (cleanMood) params.push(`sharedMood=${encodeURIComponent(cleanMood)}`);
    if (daysNum > 0) params.push(`sharedDays=${encodeURIComponent(String(daysNum))}`);
    if (cleanDate) params.push(`sharedDate=${encodeURIComponent(cleanDate)}`);
  }

  const path = params.length > 0
    ? `/pages/group/group?${params.join('&')}`
    : '/pages/group/group';

  return { title, path };
}

/**
 * 解析从好友分享卡片进入时携带的打卡内容参数
 */
function parseIncomingShareCard(query) {
  if (!query || typeof query !== 'object') return null;
  const planName = normalizeText(safeDecode(query.sharedPlan));
  const actualText = normalizeText(safeDecode(query.sharedText));
  if (!planName && !actualText) return null;

  const categoryId = normalizeText(safeDecode(query.sharedCat)) || 'run';
  const cat = getCategory(categoryId);
  const userName = normalizeText(safeDecode(query.sharedUser)) || '运动搭子';
  const mood = normalizeText(safeDecode(query.sharedMood));
  const totalDays = Number(safeDecode(query.sharedDays)) || 0;
  const dateKey = normalizeText(safeDecode(query.sharedDate));

  return {
    userName,
    categoryId: cat.id,
    catName: cat.name,
    catEmoji: cat.emoji,
    catCls: cat.cls,
    planName: planName || `${cat.name}打卡`,
    actualText: actualText || planName || `${cat.name}打卡`,
    mood,
    totalDays,
    dateKey
  };
}

/**
 * 构建邀请好友加入打卡小队的分享卡片
 */
function buildTeamSharePayload({ team, userName = '' } = {}) {
  if (!team || !team.id) {
    return {
      title: '🎯 律动打卡小队：一起坚持运动打卡吧！',
      path: '/pages/group/group?tab=team'
    };
  }
  const cleanName = truncateText(team.name, 16);
  const cleanUser = truncateText(userName, 10);
  const goalText = `${team.durationDays || 7}天打卡${team.targetDays || 5}天`;
  const title = cleanUser
    ? `🎯 ${cleanUser}邀你加入「${cleanName}」· ${goalText}`
    : `🎯 邀你加入「${cleanName}」· ${goalText}挑战`;
  return {
    title,
    path: `/pages/group/group?tab=team&teamId=${encodeURIComponent(team.id)}`
  };
}

module.exports = {
  normalizeText,
  truncateText,
  safeDecode,
  extractLatestTodayCheckin,
  formatCheckinSummary,
  buildSharePayload,
  buildTeamSharePayload,
  parseIncomingShareCard
};
