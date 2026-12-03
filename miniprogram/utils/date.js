// miniprogram/utils/date.js

const WEEK_NAMES = ['日', '一', '二', '三', '四', '五', '六'];

function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`;
}

function formatDateKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function parseDateKey(key) {
  const parts = String(key).split('-').map(Number);
  return new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 1);
}

function getTodayKey() {
  return formatDateKey(new Date());
}

function getCurrentTimeStr() {
  const now = new Date();
  return `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
}

function getTodayFullLabel() {
  const now = new Date();
  return `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 周${WEEK_NAMES[now.getDay()]}`;
}

function getTodayShortLabel() {
  const now = new Date();
  return `${now.getMonth() + 1}月${now.getDate()}日 周${WEEK_NAMES[now.getDay()]}`;
}

function formatMonthDayCN(key) {
  const d = parseDateKey(key);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function addDays(date, offset) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  next.setDate(next.getDate() + offset);
  return next;
}

/**
 * 生成前 N 天连续打卡日期（用于新用户初始化体验，截止昨天）
 */
function createSeedDatesEndingYesterday(daysCount) {
  const today = new Date();
  const list = [];
  for (let i = daysCount; i >= 1; i--) {
    list.push(formatDateKey(addDays(today, -i)));
  }
  return list;
}

/**
 * 计算连续打卡统计（当前连续天数、历史最长连续天数、连续起止日期、累计天数）
 */
function calculateStreakStats(checkinDates) {
  const uniqueSet = new Set(Array.isArray(checkinDates) ? checkinDates : []);
  const sorted = Array.from(uniqueSet).sort();
  const today = new Date();
  const todayKey = formatDateKey(today);
  const yesterdayKey = formatDateKey(addDays(today, -1));
  const checkedInToday = uniqueSet.has(todayKey);

  // 计算当前连续打卡天数：若今天已打卡从今天倒推，若今天未打卡则从昨天倒推（保留待续卡连胜）
  let currentStreak = 0;
  let anchor = checkedInToday ? today : (uniqueSet.has(yesterdayKey) ? addDays(today, -1) : null);
  let startKey = '';
  let endKey = '';

  if (anchor) {
    endKey = formatDateKey(anchor);
    let cursor = anchor;
    while (uniqueSet.has(formatDateKey(cursor))) {
      startKey = formatDateKey(cursor);
      currentStreak += 1;
      cursor = addDays(cursor, -1);
    }
  }

  // 计算历史最长连续打卡天数
  let longestStreak = 0;
  let running = 0;
  let prevDate = null;
  sorted.forEach(key => {
    const cur = parseDateKey(key);
    if (prevDate && formatDateKey(addDays(prevDate, 1)) === key) {
      running += 1;
    } else {
      running = 1;
    }
    if (running > longestStreak) longestStreak = running;
    prevDate = cur;
  });

  let rangeText = '今日开启你的连续打卡之旅';
  if (currentStreak > 0) {
    rangeText = currentStreak === 1
      ? `${formatMonthDayCN(endKey)} 打卡`
      : `${formatMonthDayCN(startKey)} — ${formatMonthDayCN(endKey)}`;
  }

  return {
    currentStreak,
    longestStreak,
    totalDays: uniqueSet.size,
    checkedInToday,
    streakStartDate: startKey,
    streakEndDate: endKey,
    rangeText
  };
}

/**
 * 构建近 7 天连续打卡日期条（截止今天）
 */
function buildRecent7Days(checkinDates) {
  const set = new Set(Array.isArray(checkinDates) ? checkinDates : []);
  const today = new Date();
  const list = [];

  for (let i = 6; i >= 0; i--) {
    const d = addDays(today, -i);
    const key = formatDateKey(d);
    list.push({
      key,
      weekday: i === 0 ? '今天' : `周${WEEK_NAMES[d.getDay()]}`,
      shortDate: `${d.getMonth() + 1}.${d.getDate()}`,
      dayNum: d.getDate(),
      isToday: i === 0,
      checked: set.has(key)
    });
  }
  return list;
}

/**
 * 构建指定年月的打卡日历矩阵（周一为第一列）
 */
function buildMonthCalendar(year, month, checkinDates) {
  const set = new Set(Array.isArray(checkinDates) ? checkinDates : []);
  const todayKey = getTodayKey();
  const firstDay = new Date(year, month - 1, 1);
  const daysInMonth = new Date(year, month, 0).getDate();

  // 周一=0 ... 周日=6
  const startOffset = (firstDay.getDay() + 6) % 7;
  const cells = [];

  for (let i = 0; i < startOffset; i++) {
    cells.push({ empty: true, key: `blank_${i}` });
  }

  let checkedCountInMonth = 0;
  for (let day = 1; day <= daysInMonth; day++) {
    const key = `${year}-${pad2(month)}-${pad2(day)}`;
    const checked = set.has(key);
    if (checked) checkedCountInMonth += 1;
    cells.push({
      empty: false,
      key,
      day,
      checked,
      isToday: key === todayKey,
      isFuture: key > todayKey
    });
  }

  return {
    year,
    month,
    title: `${year}年${month}月`,
    checkedCountInMonth,
    cells
  };
}

module.exports = {
  formatDateKey,
  getTodayKey,
  getCurrentTimeStr,
  getTodayFullLabel,
  getTodayShortLabel,
  createSeedDatesEndingYesterday,
  calculateStreakStats,
  buildRecent7Days,
  buildMonthCalendar
};
