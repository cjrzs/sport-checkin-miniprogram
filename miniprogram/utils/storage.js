// miniprogram/utils/storage.js
// 数据持久层 + 方案1（微信动态消息 UpdatableMessage）同步封装

const dateUtil = require('./date');
const { getCategory } = require('./constants');

const STORAGE_KEY = 'LV_DONG_CHECKIN_STATE_V1';

function createInitialState() {
  const todayKey = dateUtil.getTodayKey();
  return {
    lastActiveDate: todayKey,
    user: {
      name: '阿凯',
      avatarText: '凯'
    },
    // 预置截止昨天的 11 天连续打卡记录，首次打卡即可体验点亮今天 -> 连续 12 天
    checkinDates: dateUtil.createSeedDatesEndingYesterday(11),
    plans: [
      {
        id: 'p1',
        categoryId: 'run',
        name: '5公里节奏跑',
        target: '配速 5\'40" · 晨跑唤醒心肺',
        cycleType: 'weekly',
        days: [1, 3, 5],
        dates: [1, 15],
        active: true,
        forToday: true,
        completedToday: false,
        checkinData: null
      },
      {
        id: 'p2',
        categoryId: 'gym',
        name: '上肢推拉力量训练',
        target: '哑铃卧推 + 引体向上 · 45 分钟',
        cycleType: 'weekly',
        days: [2, 4, 6],
        dates: [5, 20],
        active: true,
        forToday: true,
        completedToday: false,
        checkinData: null
      },
      {
        id: 'p3',
        categoryId: 'hike',
        name: '公园 10 公里拉练',
        target: '累计爬升 300m · 户外有氧耐力',
        cycleType: 'monthly',
        days: [6, 0],
        dates: [1, 15, 28],
        active: true,
        forToday: true,
        completedToday: false,
        checkinData: null
      },
      {
        id: 'p4',
        categoryId: 'ball',
        name: '羽毛球双打约球',
        target: '球馆实战对抗 2 小时',
        cycleType: 'weekly',
        days: [6, 0],
        dates: [10],
        active: true,
        forToday: false,
        completedToday: false,
        checkinData: null
      },
      {
        id: 'p5',
        categoryId: 'yoga',
        name: '睡前肩颈放松拉伸',
        target: '缓解久坐僵硬 · 20 分钟',
        cycleType: 'weekly',
        days: [1, 2, 3, 4, 5, 6, 0],
        dates: [1],
        active: false,
        forToday: false,
        completedToday: false,
        checkinData: null
      }
    ],
    extraCheckins: [],
    // 当前默认自动同步的微信群
    selectedGroupId: 'g1',
    autoSyncGroupCard: true,
    groups: [
      {
        id: 'g1',
        name: '自律健身搭子群',
        roomLimit: 20,
        avatars: ['🏃', '🏋️', '🧘', '🔥'],
        // 方案1核心：今日已发到微信群的动态消息卡片状态
        dailyCard: {
          dateKey: todayKey,
          activityId: '',
          sentToday: false,
          lastSyncTime: ''
        },
        feed: [
          {
            id: 'f1',
            userName: '林小鹿',
            avatarText: '鹿',
            avatarColor: '#F59E0B',
            categoryId: 'yoga',
            planName: '核心普拉提塑形',
            actualText: '按计划跟练了 40 分钟核心普拉提，腹部酸爽！',
            isCustom: false,
            mood: '状态爆棚',
            streak: 19,
            time: '14:22',
            likes: 7,
            liked: false
          },
          {
            id: 'f2',
            userName: '大鹏展翅',
            avatarText: '鹏',
            avatarColor: '#0EA5E9',
            categoryId: 'hiit',
            planName: '晚间跳绳 2000 个',
            actualText: '加班回家太晚，实况改成了室内 HIIT 燃脂 20 分钟，保底不断卡！',
            isCustom: true,
            mood: '微调计划',
            streak: 8,
            time: '12:05',
            likes: 5,
            liked: true
          }
        ]
      },
      {
        id: 'g2',
        name: '周末跑团',
        roomLimit: 50,
        avatars: ['🏃', '🚴', '🥾', '🏅'],
        dailyCard: {
          dateKey: todayKey,
          activityId: '',
          sentToday: false,
          lastSyncTime: ''
        },
        feed: [
          {
            id: 'f4',
            userName: '老陈配速430',
            avatarText: '陈',
            avatarColor: '#4F46E5',
            categoryId: 'run',
            planName: '10公里有氧慢跑',
            actualText: '晨跑 10 公里，心率控制在 145 以内，微风太舒服了。',
            isCustom: false,
            mood: '状态爆棚',
            streak: 34,
            time: '06:50',
            likes: 15,
            liked: false
          }
        ]
      }
    ]
  };
}

function loadState() {
  let state = wx.getStorageSync(STORAGE_KEY);
  if (!state || !state.plans) {
    state = createInitialState();
    saveState(state);
    return state;
  }

  // 跨天自动重置每日打卡状态与动态卡片日期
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
        lastSyncTime: ''
      },
      feed: []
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

function getBoundGroup(state) {
  return state.groups.find(g => g.id === state.selectedGroupId) || state.groups[0];
}

/**
 * 统计群今日唯一打卡人数（用于动态消息卡片的 member_count）
 */
function countGroupTodayMembers(group) {
  if (!group || !Array.isArray(group.feed)) return 0;
  const names = new Set(group.feed.map(item => item.userName));
  return names.size;
}

/**
 * 从微信群动态卡片点进小程序时，自动绑定该群及其今日 activityId
 */
function bindIncomingGroupCard({ groupId, groupName, activityId, roomLimit }) {
  const state = loadState();
  const todayKey = dateUtil.getTodayKey();
  let group = state.groups.find(g => g.id === groupId);

  if (!group) {
    group = {
      id: groupId,
      name: groupName || '微信运动打卡群',
      roomLimit: roomLimit || 50,
      avatars: ['🏃', '🔥', '💪', '🏅'],
      dailyCard: {
        dateKey: todayKey,
        activityId: activityId || '',
        sentToday: Boolean(activityId),
        lastSyncTime: ''
      },
      feed: []
    };
    state.groups.unshift(group);
  } else {
    if (groupName) group.name = groupName;
    if (activityId) {
      group.dailyCard = {
        dateKey: todayKey,
        activityId,
        sentToday: true,
        lastSyncTime: dateUtil.getCurrentTimeStr()
      };
    }
  }

  state.selectedGroupId = group.id;
  saveState(state);
  return group;
}

/**
 * 方案 1 核心：获取/创建今日群动态消息 activityId，并调用 wx.updateShareMenu 激活当前页动态卡片分享
 */
async function prepareGroupDynamicShare(groupId) {
  const state = loadState();
  const group = state.groups.find(g => g.id === groupId) || getBoundGroup(state);
  const todayKey = dateUtil.getTodayKey();
  const app = getApp();
  const memberCount = countGroupTodayMembers(group);
  const roomLimit = group.roomLimit || 50;

  let activityId = group.dailyCard && group.dailyCard.dateKey === todayKey
    ? group.dailyCard.activityId
    : '';
  let cloudMode = false;

  if (app && app.globalData && app.globalData.cloudReady) {
    try {
      const res = await wx.cloud.callFunction({
        name: 'groupCard',
        data: {
          action: 'getOrCreateDailyCard',
          groupId: group.id,
          groupName: group.name,
          dateKey: todayKey,
          roomLimit,
          memberCount
        }
      });
      if (res && res.result && res.result.ok && res.result.activityId) {
        activityId = res.result.activityId;
        cloudMode = true;
      }
    } catch (err) {
      console.warn('[律动打卡] 获取云端动态消息 activityId 失败，已回退本地模式:', err);
    }
  }

  if (!activityId) {
    activityId = `local_${todayKey}_${group.id}`;
  }

  group.dailyCard = {
    ...(group.dailyCard || {}),
    dateKey: todayKey,
    activityId
  };
  saveState(state);

  // 调用微信官方 API，将当前页面转发升级为「可自动实时更新的动态消息卡片」
  if (cloudMode && typeof wx.updateShareMenu === 'function') {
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
    cloudMode
  };
}

/**
 * 标记今日动态消息卡片已发送到微信群
 */
function markDailyCardSent(groupId) {
  const state = loadState();
  const group = state.groups.find(g => g.id === groupId) || getBoundGroup(state);
  const todayKey = dateUtil.getTodayKey();
  group.dailyCard = {
    ...(group.dailyCard || {}),
    dateKey: todayKey,
    activityId: (group.dailyCard && group.dailyCard.activityId) || `local_${todayKey}_${group.id}`,
    sentToday: true,
    lastSyncTime: dateUtil.getCurrentTimeStr()
  };
  saveState(state);
  return group;
}

/**
 * 打卡完成后：记录今日连续打卡日期 + 自动同步更新绑定微信群的动态消息卡片
 */
async function completeCheckinAndAutoSync(record) {
  const state = loadState();
  const todayKey = dateUtil.getTodayKey();

  // 1. 记录今日连续打卡日期
  if (!state.checkinDates.includes(todayKey)) {
    state.checkinDates.push(todayKey);
  }
  const streakStats = dateUtil.calculateStreakStats(state.checkinDates);

  // 2. 同步写入绑定群的「群打卡圈」Feed
  const group = getBoundGroup(state);
  const timeStr = record.time || dateUtil.getCurrentTimeStr();
  const feedItem = {
    id: `f_${Date.now()}`,
    userName: state.user.name,
    avatarText: state.user.avatarText,
    avatarColor: '#07C160',
    categoryId: record.categoryId,
    planName: record.planName,
    actualText: record.actualText,
    isCustom: Boolean(record.isCustom),
    mood: record.mood || '状态爆棚',
    streak: streakStats.currentStreak,
    time: timeStr,
    likes: 1,
    liked: false
  };

  if (state.autoSyncGroupCard && group) {
    group.feed.unshift(feedItem);
  }

  const memberCount = countGroupTodayMembers(group);
  const roomLimit = (group && group.roomLimit) || 50;
  const cardActiveToday = Boolean(
    group &&
    group.dailyCard &&
    group.dailyCard.dateKey === todayKey &&
    group.dailyCard.sentToday
  );

  let cloudSynced = false;
  const app = getApp();

  // 3. 若云开发已配置且已启用自动同步：直接调用云函数更新微信群里的动态消息卡片（用户零额外操作）
  if (state.autoSyncGroupCard && group && app && app.globalData && app.globalData.cloudReady) {
    try {
      const res = await wx.cloud.callFunction({
        name: 'groupCard',
        data: {
          action: 'syncCheckin',
          groupId: group.id,
          groupName: group.name,
          dateKey: todayKey,
          activityId: group.dailyCard ? group.dailyCard.activityId : '',
          memberCount,
          roomLimit,
          record: {
            ...feedItem,
            categoryName: getCategory(record.categoryId).name
          }
        }
      });
      if (res && res.result && res.result.ok) {
        cloudSynced = Boolean(res.result.cardUpdated);
        if (res.result.activityId) {
          group.dailyCard.activityId = res.result.activityId;
        }
      }
    } catch (err) {
      console.warn('[律动打卡] 云端自动更新群动态卡片失败:', err);
    }
  }

  if (group && group.dailyCard && cardActiveToday) {
    group.dailyCard.lastSyncTime = timeStr;
  }

  saveState(state);

  return {
    state,
    streakStats,
    group,
    memberCount,
    roomLimit,
    cardActiveToday,
    cloudSynced,
    autoSyncEnabled: state.autoSyncGroupCard
  };
}

/**
 * 创建新的打卡群（供不同跑团/运动搭子群绑定）
 */
function createGroup(name, roomLimit) {
  const state = loadState();
  const todayKey = dateUtil.getTodayKey();
  const newGroup = {
    id: `g_${Date.now()}`,
    name: name.trim(),
    roomLimit: Number(roomLimit) || 30,
    avatars: ['🏃', '🔥', '💪', '🏅'],
    dailyCard: {
      dateKey: todayKey,
      activityId: '',
      sentToday: false,
      lastSyncTime: ''
    },
    feed: []
  };
  state.groups.unshift(newGroup);
  state.selectedGroupId = newGroup.id;
  saveState(state);
  return newGroup;
}

module.exports = {
  ensureInitialized,
  loadState,
  saveState,
  getBoundGroup,
  countGroupTodayMembers,
  bindIncomingGroupCard,
  prepareGroupDynamicShare,
  markDailyCardSent,
  completeCheckinAndAutoSync,
  createGroup
};
