// miniprogram/utils/storage.js
// 正式版数据持久层（零假数据 + 全量同步 PostgreSQL + 公开广场与群动态卡片双模式）

const dateUtil = require('./date');
const api = require('./api');

// 升级存储 Key 版本，自动清掉旧演示假数据
const STORAGE_KEY = 'LV_DONG_CHECKIN_STATE_V2';

function pickAvatarChar(name) {
  const s = (name || '').trim();
  return s ? s.slice(-1) : '运';
}

function createInitialState() {
  const todayKey = dateUtil.getTodayKey();
  return {
    lastActiveDate: todayKey,
    user: {
      name: '运动搭子',
      avatarText: '运',
      nicknameSet: false
    },
    // 正式版从真实 0 天起步
    checkinDates: [],
    plans: [],
    extraCheckins: [],
    // 打卡默认公开展示在「打卡圈 · 公开广场」
    publishToPublic: true,
    // 群打卡为可选增强功能（不强制加群）
    selectedGroupId: '',
    autoSyncGroupCard: true,
    groups: []
  };
}

function loadState() {
  let state = wx.getStorageSync(STORAGE_KEY);
  if (!state || !Array.isArray(state.plans)) {
    state = createInitialState();
    saveState(state);
    return state;
  }

  // 跨天自动重置每日打卡状态
  const todayKey = dateUtil.getTodayKey();
  if (state.lastActiveDate !== todayKey) {
    const now = new Date();
    const weekday = now.getDay();
    const dayOfMonth = now.getDate();

    state.lastActiveDate = todayKey;
    state.extraCheckins = [];
    state.plans = state.plans.map(plan => {
      const matchesToday = plan.cycleType === 'weekly'
        ? (plan.days || []).includes(weekday)
        : (plan.dates || []).includes(dayOfMonth);
      return {
        ...plan,
        forToday: matchesToday,
        completedToday: false,
        checkinData: null
      };
    });

    state.groups = (state.groups || []).map(group => ({
      ...group,
      dailyCard: {
        dateKey: todayKey,
        activityId: '',
        sentToday: false,
        lastSyncTime: '',
        memberCount: 0
      }
    }));

    saveState(state);
  }

  return state;
}

function saveState(state) {
  wx.setStorageSync(STORAGE_KEY, state);
}

function ensureInitialized() {
  return loadState();
}

/**
 * 静默微信登录并从 PostgreSQL 合并该用户的云端数据（昵称、计划、群绑定、总打卡日期）
 */
async function hydrateFromServer() {
  const state = loadState();
  try {
    const res = await api.loginAndHydrate(
      state.user.nicknameSet ? state.user.name : '',
      state.user.nicknameSet ? state.user.avatarText : ''
    );
    if (!res || !res.ok) return state;

    if (res.user && res.user.name) {
      state.user = {
        name: res.user.name,
        avatarText: res.user.avatarText || pickAvatarChar(res.user.name),
        nicknameSet: true
      };
    }

    // 合并云端总打卡日期（并集，防丢失）
    const mergedDates = Array.from(new Set([...(state.checkinDates || []), ...(res.checkinDates || [])])).sort();
    state.checkinDates = mergedDates;

    // 若本地无计划而云端有计划，从云端恢复
    if (state.plans.length === 0 && Array.isArray(res.plans) && res.plans.length > 0) {
      state.plans = res.plans;
    }
    if (state.groups.length === 0 && Array.isArray(res.groups) && res.groups.length > 0) {
      state.groups = res.groups;
    }
    if (!state.selectedGroupId && res.selectedGroupId) {
      state.selectedGroupId = res.selectedGroupId;
    }
    if (typeof res.autoSyncGroupCard === 'boolean') {
      state.autoSyncGroupCard = res.autoSyncGroupCard;
    }
    if (typeof res.publishToPublic === 'boolean') {
      state.publishToPublic = res.publishToPublic;
    }

    saveState(state);
  } catch (err) {
    console.warn('[律动打卡] 云端登录同步暂不可用，使用本地缓存:', err.message);
  }
  return state;
}

/**
 * 同步用户的计划、群偏好等配置到 PostgreSQL
 */
async function pushProfileToServer(stateOverride) {
  const state = stateOverride || loadState();
  const openid = await api.ensureOpenid();
  if (!openid) return;
  try {
    await api.syncUserProfile({
      openid,
      plans: state.plans,
      groups: state.groups,
      selectedGroupId: state.selectedGroupId,
      autoSyncGroupCard: state.autoSyncGroupCard,
      publishToPublic: state.publishToPublic
    });
  } catch (err) {
    console.warn('[律动打卡] 同步用户配置到云端失败:', err.message);
  }
}

/**
 * 更新用户昵称（过微信内容安全检测并写入 PostgreSQL）
 */
async function updateNickname(newName) {
  const trimmed = (newName || '').trim();
  if (!trimmed) {
    throw new Error('昵称不能为空');
  }
  const avatarText = pickAvatarChar(trimmed);
  const openid = await api.ensureOpenid();
  if (openid) {
    await api.syncUserProfile({
      openid,
      nickname: trimmed,
      avatarText
    });
  }
  const state = loadState();
  state.user = {
    name: trimmed,
    avatarText,
    nicknameSet: true
  };
  saveState(state);
  return state.user;
}

/**
 * 为新用户提供一键导入 2 个常用起步计划（仅在用户主动点击时触发）
 */
function importStarterPlans() {
  const state = loadState();
  const starter = [
    {
      id: `p_${Date.now()}_1`,
      categoryId: 'run',
      name: '慢跑 5 公里',
      target: '配速舒适 · 结束后拉伸 10 分钟',
      cycleType: 'weekly',
      days: [1, 3, 5],
      dates: [1, 15],
      active: true,
      forToday: true,
      completedToday: false,
      checkinData: null
    },
    {
      id: `p_${Date.now()}_2`,
      categoryId: 'gym',
      name: '核心与上肢力量训练',
      target: '徒手或哑铃训练 30 分钟',
      cycleType: 'weekly',
      days: [2, 4, 6],
      dates: [5, 20],
      active: true,
      forToday: true,
      completedToday: false,
      checkinData: null
    }
  ];
  state.plans = [...starter, ...state.plans];
  saveState(state);
  pushProfileToServer(state);
  return state;
}

function getBoundGroup(state) {
  if (!state.groups || state.groups.length === 0) return null;
  if (!state.selectedGroupId) return state.groups[0];
  return state.groups.find(g => g.id === state.selectedGroupId) || state.groups[0];
}

function bindIncomingGroupCard({ groupId, groupName, activityId, roomLimit }) {
  const state = loadState();
  const todayKey = dateUtil.getTodayKey();
  let group = state.groups.find(g => g.id === groupId);

  if (!group) {
    group = {
      id: groupId,
      name: groupName || '微信运动打卡群',
      roomLimit: roomLimit || 50,
      dailyCard: {
        dateKey: todayKey,
        activityId: activityId || '',
        sentToday: Boolean(activityId),
        lastSyncTime: dateUtil.getCurrentTimeStr(),
        memberCount: 0
      }
    };
    state.groups.unshift(group);
  } else {
    if (groupName) group.name = groupName;
    if (activityId) {
      group.dailyCard = {
        ...(group.dailyCard || {}),
        dateKey: todayKey,
        activityId,
        sentToday: true,
        lastSyncTime: dateUtil.getCurrentTimeStr()
      };
    }
  }

  state.selectedGroupId = group.id;
  saveState(state);
  pushProfileToServer(state);
  return group;
}

/**
 * 方案 1：获取/创建今日群动态消息 activity_id，并调用 wx.updateShareMenu 激活转发
 */
async function prepareGroupDynamicShare(groupId) {
  const state = loadState();
  const group = state.groups.find(g => g.id === groupId) || getBoundGroup(state);
  if (!group) return null;

  const todayKey = dateUtil.getTodayKey();
  const openid = await api.ensureOpenid();
  const roomLimit = group.roomLimit || 50;
  let memberCount = (group.dailyCard && group.dailyCard.dateKey === todayKey && group.dailyCard.memberCount) || 0;
  let activityId = group.dailyCard && group.dailyCard.dateKey === todayKey ? group.dailyCard.activityId : '';
  let serverReady = false;

  try {
    const res = await api.prepareGroupCard({
      openid,
      groupId: group.id,
      groupName: group.name,
      dateKey: todayKey,
      roomLimit,
      memberCount
    });
    if (res && res.ok && res.activityId) {
      activityId = res.activityId;
      memberCount = Number(res.memberCount || memberCount);
      serverReady = Boolean(res.wechatReady) && !activityId.startsWith('local_');
    }
  } catch (err) {
    console.warn('[律动打卡] 准备群动态卡片失败:', err.message);
  }

  if (!activityId) {
    activityId = `local_${todayKey}_${group.id}`;
  }

  group.dailyCard = {
    ...(group.dailyCard || {}),
    dateKey: todayKey,
    activityId,
    memberCount
  };
  saveState(state);

  if (serverReady && typeof wx.updateShareMenu === 'function') {
    await new Promise(resolve => {
      wx.updateShareMenu({
        withShareTicket: true,
        isUpdatableMessage: true,
        activityId,
        templateInfo: {
          parameterList: [
            { name: 'member_count', value: String(memberCount) },
            { name: 'room_limit', value: String(roomLimit) }
          ]
        },
        complete: () => resolve()
      });
    });
  } else if (typeof wx.updateShareMenu === 'function') {
    wx.updateShareMenu({ withShareTicket: true });
  }

  return {
    group,
    activityId,
    memberCount,
    roomLimit,
    serverReady
  };
}

function markDailyCardSent(groupId) {
  const state = loadState();
  const group = state.groups.find(g => g.id === groupId) || getBoundGroup(state);
  if (!group) return null;
  const todayKey = dateUtil.getTodayKey();
  group.dailyCard = {
    ...(group.dailyCard || {}),
    dateKey: todayKey,
    activityId: (group.dailyCard && group.dailyCard.activityId) || `local_${todayKey}_${group.id}`,
    sentToday: true,
    lastSyncTime: dateUtil.getCurrentTimeStr()
  };
  saveState(state);
  pushProfileToServer(state);
  return group;
}

/**
 * 正式打卡提交：
 * - 写入个人总打卡日期
 * - 上报 PostgreSQL（过微信内容安全检测 -> 同步至公开广场 + 可选绑定群动态卡片自动刷新）
 */
async function submitCheckin(record) {
  const state = loadState();
  const todayKey = dateUtil.getTodayKey();
  const timeStr = record.time || dateUtil.getCurrentTimeStr();
  const group = getBoundGroup(state);
  const openid = (await api.ensureOpenid()) || `local_${state.user.name}`;

  const serverRes = await api.createCheckin({
    openid,
    dateKey: todayKey,
    isPublic: state.publishToPublic !== false,
    groupId: group && state.autoSyncGroupCard ? group.id : '',
    groupName: group ? group.name : '',
    activityId: group && group.dailyCard && group.dailyCard.dateKey === todayKey ? group.dailyCard.activityId : '',
    roomLimit: (group && group.roomLimit) || 50,
    autoSyncGroupCard: Boolean(group && state.autoSyncGroupCard),
    record: {
      userName: state.user.name,
      avatarText: state.user.avatarText || pickAvatarChar(state.user.name),
      categoryId: record.categoryId,
      planName: record.planName,
      actualText: record.actualText,
      isCustom: Boolean(record.isCustom),
      mood: record.mood || '状态爆棚',
      time: timeStr
    }
  });

  if (serverRes && Array.isArray(serverRes.checkinDates)) {
    state.checkinDates = Array.from(new Set([...state.checkinDates, ...serverRes.checkinDates])).sort();
  } else if (!state.checkinDates.includes(todayKey)) {
    state.checkinDates.push(todayKey);
  }

  const totalStats = dateUtil.calculateTotalStats(state.checkinDates);

  let memberCount = Number((serverRes && serverRes.memberCount) || 0);
  let roomLimit = Number((serverRes && serverRes.roomLimit) || (group && group.roomLimit) || 50);
  const cardActiveToday = Boolean(
    group &&
    group.dailyCard &&
    group.dailyCard.dateKey === todayKey &&
    group.dailyCard.sentToday
  );

  if (group && state.autoSyncGroupCard) {
    group.dailyCard = {
      ...(group.dailyCard || {}),
      dateKey: todayKey,
      activityId: (serverRes && serverRes.activityId) || (group.dailyCard && group.dailyCard.activityId) || '',
      memberCount,
      lastSyncTime: timeStr
    };
  }

  saveState(state);
  pushProfileToServer(state);

  return {
    state,
    totalStats,
    group,
    memberCount,
    roomLimit,
    cardActiveToday,
    cardUpdated: Boolean(serverRes && serverRes.cardUpdated),
    publishedPublic: state.publishToPublic !== false
  };
}

async function createGroup(name, roomLimit) {
  const trimmed = (name || '').trim();
  if (!trimmed) throw new Error('请输入群名称');

  const state = loadState();
  const todayKey = dateUtil.getTodayKey();
  const newGroup = {
    id: `g_${Date.now()}`,
    name: trimmed,
    roomLimit: Math.max(2, Number(roomLimit) || 30),
    dailyCard: {
      dateKey: todayKey,
      activityId: '',
      sentToday: false,
      lastSyncTime: '',
      memberCount: 0
    }
  };

  // 先预创建动态卡片（顺带过微信群名安全校验）
  const openid = await api.ensureOpenid();
  try {
    const res = await api.prepareGroupCard({
      openid,
      groupId: newGroup.id,
      groupName: newGroup.name,
      dateKey: todayKey,
      roomLimit: newGroup.roomLimit,
      memberCount: 0
    });
    if (res && res.activityId) {
      newGroup.dailyCard.activityId = res.activityId;
    }
  } catch (err) {
    if (err.message && err.message.includes('敏感')) {
      throw err;
    }
  }

  state.groups.unshift(newGroup);
  state.selectedGroupId = newGroup.id;
  saveState(state);
  pushProfileToServer(state);
  return newGroup;
}

module.exports = {
  ensureInitialized,
  loadState,
  saveState,
  hydrateFromServer,
  pushProfileToServer,
  updateNickname,
  importStarterPlans,
  getBoundGroup,
  bindIncomingGroupCard,
  prepareGroupDynamicShare,
  markDailyCardSent,
  submitCheckin,
  createGroup
};
