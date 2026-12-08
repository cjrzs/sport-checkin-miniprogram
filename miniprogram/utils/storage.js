// miniprogram/utils/storage.js
// 正式版数据持久层（零假数据 + 全量同步 PostgreSQL + 防并发覆盖与离线补传）

const dateUtil = require('./date');
const api = require('./api');

// 升级存储 Key 版本，自动清掉旧演示假数据
const STORAGE_KEY = 'LV_DONG_CHECKIN_STATE_V2';
const HYDRATE_COOLDOWN_MS = 60 * 1000;

let localMutationSeq = 0;
let localNicknameSeq = 0;
let hydrateInFlight = null;
let lastHydrateAt = 0;
let pushInFlight = null;
let pushRequestedAgain = false;

function pickAvatarChar(name) {
  const s = (name || '').trim();
  if (!s) return '运';
  const chars = Array.from(s);
  return chars[chars.length - 1] || '运';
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
    groups: [],
    // 同步元信息：用于多端冲突判定与失败自动补传
    profileUpdatedAt: 0,
    profileDirty: false
  };
}

function normalizeStateShape(raw) {
  const base = createInitialState();
  const state = Object.assign({}, base, raw || {});
  state.user = Object.assign({}, base.user, (raw && raw.user) || {});
  state.checkinDates = Array.isArray(state.checkinDates) ? state.checkinDates : [];
  state.plans = Array.isArray(state.plans) ? state.plans : [];
  state.extraCheckins = Array.isArray(state.extraCheckins) ? state.extraCheckins : [];
  state.groups = Array.isArray(state.groups) ? state.groups : [];
  state.selectedGroupId = typeof state.selectedGroupId === 'string' ? state.selectedGroupId : '';
  state.autoSyncGroupCard = typeof state.autoSyncGroupCard === 'boolean' ? state.autoSyncGroupCard : true;
  state.publishToPublic = typeof state.publishToPublic === 'boolean' ? state.publishToPublic : true;
  state.profileUpdatedAt = Number(state.profileUpdatedAt) > 0 ? Number(state.profileUpdatedAt) : 0;
  state.profileDirty = Boolean(state.profileDirty);
  return state;
}

function isPlanScheduledToday(plan, now) {
  const cycleType = String((plan && plan.cycleType) || 'weekly').toLowerCase();
  if (cycleType === 'daily') return true;
  if (cycleType === 'weekly') {
    return (plan.days || []).includes(now.getDay());
  }
  return (plan.dates || []).includes(now.getDate());
}

function loadState() {
  const raw = wx.getStorageSync(STORAGE_KEY);
  if (!raw || !Array.isArray(raw.plans)) {
    const initial = createInitialState();
    saveState(initial);
    return initial;
  }

  const state = normalizeStateShape(raw);

  // 跨天自动重置每日打卡状态
  const todayKey = dateUtil.getTodayKey();
  if (state.lastActiveDate !== todayKey) {
    const now = new Date();

    state.lastActiveDate = todayKey;
    state.extraCheckins = [];
    state.plans = state.plans.map(plan => ({
      ...plan,
      forToday: isPlanScheduledToday(plan, now),
      completedToday: false,
      checkinData: null
    }));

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
  wx.setStorageSync(STORAGE_KEY, normalizeStateShape(state));
}

function ensureInitialized() {
  return loadState();
}

function applyServerProfile(state, res, serverTs) {
  if (Array.isArray(res.plans)) {
    state.plans = res.plans;
  }
  if (Array.isArray(res.groups)) {
    state.groups = res.groups;
  }
  if (typeof res.selectedGroupId === 'string') {
    state.selectedGroupId = res.selectedGroupId;
  }
  if (typeof res.autoSyncGroupCard === 'boolean') {
    state.autoSyncGroupCard = res.autoSyncGroupCard;
  }
  if (typeof res.publishToPublic === 'boolean') {
    state.publishToPublic = res.publishToPublic;
  }
  state.lastActiveDate = dateUtil.getTodayKey();
  state.profileUpdatedAt = serverTs;
  state.profileDirty = false;
}

/**
 * 静默微信登录并从 PostgreSQL 安全合并该用户的云端数据：
 * - 并发调用自动复用同一请求
 * - await 返回后重新读取最新本地状态，避免覆盖登录期间产生的本地改动
 * - 基于 profileUpdatedAt + profileDirty 决定云端恢复或本地补传
 */
function hydrateFromServer(options) {
  const force = Boolean(options && options.force);
  if (hydrateInFlight) {
    return hydrateInFlight;
  }

  const initialSnap = loadState();
  const seqBefore = localMutationSeq;
  const nickSeqBefore = localNicknameSeq;

  const task = (async () => {
    try {
      const res = await api.loginAndHydrate(
        initialSnap.user.nicknameSet ? initialSnap.user.name : '',
        initialSnap.user.nicknameSet ? initialSnap.user.avatarText : ''
      );
      if (!res || !res.ok) return loadState();

      // 关键：await 返回后重新读取最新本地状态，严禁写回过期快照
      const state = loadState();

      if (res.user && res.user.name && localNicknameSeq === nickSeqBefore) {
        state.user = {
          name: res.user.name,
          avatarText: res.user.avatarText || pickAvatarChar(res.user.name),
          nicknameSet: true
        };
      }

      // 合并云端总打卡日期（并集，防丢失）
      const mergedDates = Array.from(
        new Set([...(state.checkinDates || []), ...(res.checkinDates || [])])
      ).sort();
      state.checkinDates = mergedDates;

      const localTs = Number(state.profileUpdatedAt || 0);
      const serverTs = Number(res.profileUpdatedAt || 0);
      const mutatedDuringAwait = localMutationSeq !== seqBefore;
      const localHasProfileData = state.plans.length > 0 || state.groups.length > 0;
      const serverHasProfileData =
        (Array.isArray(res.plans) && res.plans.length > 0) ||
        (Array.isArray(res.groups) && res.groups.length > 0);

      let shouldPushLocal = false;

      if (mutatedDuringAwait) {
        // 登录请求在途时用户做了编辑：保留本地最新编辑并补传云端
        state.profileDirty = true;
        shouldPushLocal = true;
      } else if (state.profileDirty) {
        if (serverTs > localTs) {
          // 另一端有更新的保存：采纳云端最新状态
          applyServerProfile(state, res, serverTs);
        } else {
          // 本地有未同步成功的新改动：保留本地并立即重试上传
          shouldPushLocal = true;
        }
      } else if (serverTs > localTs) {
        // 云端版本更新（或新设备/清缓存后 localTs === 0）
        applyServerProfile(state, res, serverTs);
      } else if (serverTs > 0 && serverTs === localTs) {
        // 同版本同步：采纳服务端按北京时间归一化与今日打卡对账后的最新状态
        applyServerProfile(state, res, serverTs);
      } else if (serverTs === 0 && localHasProfileData) {
        // 旧版升级过渡：本地已有数据但云端还是空的，立即补传云端
        state.profileUpdatedAt = Math.max(Date.now(), localTs + 1);
        state.profileDirty = true;
        shouldPushLocal = true;
      } else if (serverTs === 0 && !localHasProfileData && serverHasProfileData) {
        applyServerProfile(state, res, serverTs);
      } else if (localTs > serverTs && localHasProfileData) {
        state.profileDirty = true;
        shouldPushLocal = true;
      }

      saveState(state);
      lastHydrateAt = Date.now();

      if (shouldPushLocal && !api.isDevtoolsProdWriteBlocked()) {
        flushPendingProfileSync();
      }
      return state;
    } catch (err) {
      console.warn('[律动打卡] 云端登录同步暂不可用，使用本地缓存:', err.message);
      return loadState();
    } finally {
      if (hydrateInFlight === task) {
        hydrateInFlight = null;
      }
    }
  })();

  hydrateInFlight = task;
  return task;
}

function waitForHydrate() {
  if (hydrateInFlight) {
    return hydrateInFlight;
  }
  return Promise.resolve(loadState());
}

function afterHydrateIfPending(callback) {
  if (hydrateInFlight && typeof callback === 'function') {
    hydrateInFlight.then(() => callback());
  }
}

function _scheduleProfilePush() {
  if (api.isDevtoolsProdWriteBlocked()) {
    return Promise.resolve();
  }
  if (pushInFlight) {
    pushRequestedAgain = true;
    return pushInFlight;
  }

  pushInFlight = (async () => {
    try {
      do {
        pushRequestedAgain = false;
        const latest = loadState();
        if (!latest.profileDirty) break;

        let targetTs = Number(latest.profileUpdatedAt || 0);
        if (targetTs <= 0) {
          targetTs = Date.now();
          latest.profileUpdatedAt = targetTs;
          saveState(latest);
        }

        const openid = await api.ensureOpenid();
        if (!openid) {
          // 留存 profileDirty=true，待下次联网/登录成功后自动补传
          break;
        }

        const res = await api.syncUserProfile({
          openid,
          plans: latest.plans,
          groups: latest.groups,
          selectedGroupId: latest.selectedGroupId,
          autoSyncGroupCard: latest.autoSyncGroupCard,
          publishToPublic: latest.publishToPublic,
          profileUpdatedAt: targetTs
        });

        const after = loadState();
        const serverTs = Number((res && res.profileUpdatedAt) || targetTs);

        if (res && res.stale) {
          // 服务端已有其他设备提交的更新版本：若本地无更新编辑则重新拉取对齐
          if (Number(after.profileUpdatedAt || 0) <= targetTs) {
            after.profileDirty = false;
            saveState(after);
            hydrateFromServer({ force: true });
          } else {
            pushRequestedAgain = true;
          }
          continue;
        }

        if (Number(after.profileUpdatedAt || 0) <= targetTs) {
          after.profileUpdatedAt = Math.max(targetTs, serverTs);
          after.profileDirty = false;
          saveState(after);
        } else {
          // 上传在途时又有新编辑，继续推下一轮
          pushRequestedAgain = true;
        }
      } while (pushRequestedAgain);
    } catch (err) {
      console.warn('[律动打卡] 同步用户配置到云端失败，将在下次自动重试:', err.message);
    } finally {
      pushInFlight = null;
    }
  })();

  return pushInFlight;
}

/**
 * 补传此前因断网或未登录而未落库的配置改动（不会伪造更新时间戳）
 */
function flushPendingProfileSync() {
  const state = loadState();
  if (!state.profileDirty) {
    return Promise.resolve();
  }
  return _scheduleProfilePush();
}

/**
 * 同步用户的计划、群偏好等配置到 PostgreSQL：
 * - 同步阶段立即更新 profileUpdatedAt 并置 profileDirty=true
 * - 串行化上传并在失败时保留脏标记供下次补传
 */
function pushProfileToServer(stateOverride) {
  const latest = loadState();
  const source = stateOverride || latest;
  const prevTs = Math.max(
    Number(latest.profileUpdatedAt || 0),
    Number(source.profileUpdatedAt || 0)
  );
  const nextTs = Math.max(Date.now(), prevTs + 1);

  localMutationSeq += 1;

  latest.plans = Array.isArray(source.plans) ? source.plans : latest.plans;
  latest.groups = Array.isArray(source.groups) ? source.groups : latest.groups;
  latest.selectedGroupId = typeof source.selectedGroupId === 'string'
    ? source.selectedGroupId
    : latest.selectedGroupId;
  latest.autoSyncGroupCard = typeof source.autoSyncGroupCard === 'boolean'
    ? source.autoSyncGroupCard
    : latest.autoSyncGroupCard;
  latest.publishToPublic = typeof source.publishToPublic === 'boolean'
    ? source.publishToPublic
    : latest.publishToPublic;
  latest.profileUpdatedAt = nextTs;
  latest.profileDirty = true;
  saveState(latest);

  return _scheduleProfilePush();
}

/**
 * App 回到前台时调用：
 * - 若有未上传成功的本地改动，立即补传
 * - 若距离上次拉取超过冷却时间，静默对齐一次云端状态
 */
function onAppShow() {
  const state = loadState();
  if (state.profileDirty) {
    flushPendingProfileSync();
  }
  if (!hydrateInFlight && Date.now() - lastHydrateAt >= HYDRATE_COOLDOWN_MS) {
    hydrateFromServer();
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
  localNicknameSeq += 1;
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
  const initialState = loadState();
  const initialGroup = initialState.groups.find(g => g.id === groupId) || getBoundGroup(initialState);
  if (!initialGroup) return null;

  const targetGroupId = initialGroup.id;
  const targetGroupName = initialGroup.name;
  const todayKey = dateUtil.getTodayKey();
  const openid = await api.ensureOpenid();
  const roomLimit = initialGroup.roomLimit || 50;
  let memberCount = (initialGroup.dailyCard && initialGroup.dailyCard.dateKey === todayKey && initialGroup.dailyCard.memberCount) || 0;
  let activityId = initialGroup.dailyCard && initialGroup.dailyCard.dateKey === todayKey ? initialGroup.dailyCard.activityId : '';
  let serverReady = false;

  try {
    const res = await api.prepareGroupCard({
      openid,
      groupId: targetGroupId,
      groupName: targetGroupName,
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
    activityId = `local_${todayKey}_${targetGroupId}`;
  }

  // 重新读取最新状态，仅更新对应群的 dailyCard，防止覆盖异步期间修改的 plans
  const latestState = loadState();
  const latestGroup = latestState.groups.find(g => g.id === targetGroupId) || initialGroup;
  latestGroup.dailyCard = {
    ...(latestGroup.dailyCard || {}),
    dateKey: todayKey,
    activityId,
    memberCount
  };
  if (latestState.groups.some(g => g.id === targetGroupId)) {
    saveState(latestState);
  }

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
    group: latestGroup,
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
  const snap = loadState();
  const todayKey = dateUtil.getTodayKey();
  const timeStr = record.time || dateUtil.getCurrentTimeStr();
  const snapGroup = getBoundGroup(snap);
  const openid = (await api.ensureOpenid()) || `local_${snap.user.name}`;

  const serverRes = await api.createCheckin({
    openid,
    dateKey: todayKey,
    isPublic: snap.publishToPublic !== false,
    groupId: snapGroup && snap.autoSyncGroupCard ? snapGroup.id : '',
    groupName: snapGroup ? snapGroup.name : '',
    activityId: snapGroup && snapGroup.dailyCard && snapGroup.dailyCard.dateKey === todayKey ? snapGroup.dailyCard.activityId : '',
    roomLimit: (snapGroup && snapGroup.roomLimit) || 50,
    autoSyncGroupCard: Boolean(snapGroup && snap.autoSyncGroupCard),
    record: {
      userName: snap.user.name,
      avatarText: snap.user.avatarText || pickAvatarChar(snap.user.name),
      categoryId: record.categoryId,
      planName: record.planName,
      actualText: record.actualText,
      isCustom: Boolean(record.isCustom),
      mood: record.mood || '状态爆棚',
      time: timeStr
    }
  });

  // 重新读取最新状态再写入，防止覆盖网络期间的计划修改
  const state = loadState();
  const group = snapGroup ? (state.groups.find(g => g.id === snapGroup.id) || getBoundGroup(state)) : getBoundGroup(state);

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

  let groupUpdated = false;
  if (group && state.autoSyncGroupCard) {
    group.dailyCard = {
      ...(group.dailyCard || {}),
      dateKey: todayKey,
      activityId: (serverRes && serverRes.activityId) || (group.dailyCard && group.dailyCard.activityId) || '',
      memberCount,
      lastSyncTime: timeStr
    };
    groupUpdated = true;
  }

  saveState(state);
  if (groupUpdated) {
    pushProfileToServer(state);
  }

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

  // 重新读取最新状态再写入，防止覆盖异步期间修改的计划
  const state = loadState();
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
  waitForHydrate,
  afterHydrateIfPending,
  pushProfileToServer,
  flushPendingProfileSync,
  onAppShow,
  updateNickname,
  importStarterPlans,
  getBoundGroup,
  bindIncomingGroupCard,
  prepareGroupDynamicShare,
  markDailyCardSent,
  submitCheckin,
  createGroup
};
