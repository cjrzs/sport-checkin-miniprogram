// cloudfunctions/groupCard/index.js
// 方案 1 核心云函数：基于微信官方 UpdatableMessage（动态消息）
// 实现「每天发一次动态接龙卡片到微信群，之后所有群友打卡自动刷新群内卡片」

const cloud = require('wx-server-sdk');

cloud.init({
  env: cloud.DYNAMIC_CURRENT_ENV
});

const db = cloud.database();

/**
 * 安全写入/读取云数据库（若首次部署尚未手动建集合，不会阻断动态消息接口）
 */
async function safeGetDoc(collectionName, docId) {
  try {
    const res = await db.collection(collectionName).doc(docId).get();
    return res.data || null;
  } catch (err) {
    return null;
  }
}

async function safeSetDoc(collectionName, docId, data) {
  try {
    await db.collection(collectionName).doc(docId).set({ data });
    return true;
  } catch (err) {
    console.warn(`[groupCard] 写入集合 ${collectionName} 失败（请确认已在云开发控制台创建该集合）:`, err.message);
    return false;
  }
}

async function safeAddDoc(collectionName, data) {
  try {
    await db.collection(collectionName).add({ data });
    return true;
  } catch (err) {
    console.warn(`[groupCard] 新增记录到 ${collectionName} 失败:`, err.message);
    return false;
  }
}

/**
 * 1. 获取或创建今日群动态消息 activityId
 * 微信官方限制：每个 activityId 有效期 24 小时，刚好契合「每日群打卡动态卡片」
 */
async function handleGetOrCreateDailyCard(event) {
  const { groupId, groupName = '运动打卡群', dateKey, roomLimit = 50, memberCount = 0 } = event;
  const docId = `${groupId}_${dateKey}`;

  // 优先复用该群今日已经创建的 activityId（确保全群共用同一张可自动更新的动态卡片）
  const existing = await safeGetDoc('group_daily_cards', docId);
  if (existing && existing.activityId) {
    return {
      ok: true,
      reused: true,
      activityId: existing.activityId,
      memberCount: existing.memberCount || memberCount,
      roomLimit: existing.roomLimit || roomLimit
    };
  }

  // 调用微信服务端接口创建新的动态消息 activityId
  const created = await cloud.openapi.updatableMessage.createActivityId({});
  const activityId = created.activityId;

  await safeSetDoc('group_daily_cards', docId, {
    groupId,
    groupName,
    dateKey,
    activityId,
    expirationTime: created.expirationTime || 0,
    roomLimit: Number(roomLimit) || 50,
    memberCount: Number(memberCount) || 0,
    checkedUsers: [],
    updatedAt: db.serverDate()
  });

  return {
    ok: true,
    reused: false,
    activityId,
    memberCount: Number(memberCount) || 0,
    roomLimit: Number(roomLimit) || 50
  };
}

/**
 * 2. 群成员完成打卡后：自动静默更新微信群里的动态消息卡片（零手动转发）
 */
async function handleSyncCheckin(event, wxContext) {
  const {
    groupId,
    groupName = '运动打卡群',
    dateKey,
    activityId: clientActivityId = '',
    memberCount: clientMemberCount = 1,
    roomLimit = 50,
    record = {}
  } = event;

  const openid = wxContext.OPENID || record.userName || 'anonymous';
  const docId = `${groupId}_${dateKey}`;
  const cardDoc = await safeGetDoc('group_daily_cards', docId);

  const activityId = (cardDoc && cardDoc.activityId) || clientActivityId;
  const checkedUsers = Array.isArray(cardDoc && cardDoc.checkedUsers)
    ? [...cardDoc.checkedUsers]
    : [];

  if (!checkedUsers.includes(openid)) {
    checkedUsers.push(openid);
  }

  const finalMemberCount = Math.max(checkedUsers.length, Number(clientMemberCount) || 1);
  const finalRoomLimit = Math.max(Number((cardDoc && cardDoc.roomLimit) || roomLimit) || 50, finalMemberCount);

  // 保存本次群打卡动态流记录
  await safeAddDoc('group_checkins', {
    groupId,
    dateKey,
    openid,
    userName: record.userName || '群友',
    avatarText: record.avatarText || '友',
    categoryId: record.categoryId || 'run',
    planName: record.planName || '运动打卡',
    actualText: record.actualText || '',
    isCustom: Boolean(record.isCustom),
    mood: record.mood || '状态爆棚',
    streak: Number(record.streak) || 1,
    time: record.time || '',
    likes: 1,
    createdAt: db.serverDate()
  });

  // 更新群今日卡片汇总数据
  if (cardDoc) {
    await safeSetDoc('group_daily_cards', docId, {
      ...cardDoc,
      groupName,
      checkedUsers,
      memberCount: finalMemberCount,
      roomLimit: finalRoomLimit,
      updatedAt: db.serverDate()
    });
  }

  // 若已有有效的微信动态消息 activityId，直接调用微信官方 API 刷新群内卡片！
  let cardUpdated = false;
  if (activityId && !activityId.startsWith('local_')) {
    await cloud.openapi.updatableMessage.setUpdatableMsg({
      activityId,
      targetState: 0, // 0 表示进行中，支持持续刷新打卡人数
      templateInfo: {
        parameterList: [
          { name: 'member_count', value: String(finalMemberCount) },
          { name: 'room_limit', value: String(finalRoomLimit) }
        ]
      }
    });
    cardUpdated = true;
  }

  return {
    ok: true,
    cardUpdated,
    activityId,
    memberCount: finalMemberCount,
    roomLimit: finalRoomLimit
  };
}

/**
 * 3. 拉取某个群今日的云端打卡动态流
 */
async function handleGetGroupTodayFeed(event) {
  const { groupId, dateKey } = event;
  try {
    const res = await db.collection('group_checkins')
      .where({ groupId, dateKey })
      .orderBy('createdAt', 'desc')
      .limit(50)
      .get();
    return { ok: true, feed: res.data || [] };
  } catch (err) {
    return { ok: false, feed: [], error: err.message };
  }
}

exports.main = async (event) => {
  const wxContext = cloud.getWXContext();
  const action = event && event.action;

  try {
    if (action === 'getOrCreateDailyCard') {
      return await handleGetOrCreateDailyCard(event);
    }
    if (action === 'syncCheckin') {
      return await handleSyncCheckin(event, wxContext);
    }
    if (action === 'getGroupTodayFeed') {
      return await handleGetGroupTodayFeed(event);
    }
    return { ok: false, error: `未知 action: ${action}` };
  } catch (err) {
    console.error('[groupCard] 执行异常:', err);
    return {
      ok: false,
      error: err.errMsg || err.message || '云函数执行失败'
    };
  }
};
