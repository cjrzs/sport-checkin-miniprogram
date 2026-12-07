// miniprogram/utils/date.js

const WEEK_NAMES = ['日', '一', '二', '三', '四', '五', '六'];

function pad2(n) {
  return n < 10 ? `0${n}` : `${n}`;
}

function formatDateKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function getTodayKey() {
  return formatDateKey(new Date());
}

function getCurrentTimeStr() {
  const now = new Date();
  return `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
}

function getTodayShortLabel() {
  const now = new Date();
  return `${now.getMonth() + 1}月${now.getDate()}日 周${WEEK_NAMES[now.getDay()]}`;
}

/**
 * 计算总打卡统计（累计打卡天数 & 今日是否已打卡）
 */
function calculateTotalStats(checkinDates) {
  const uniqueSet = new Set(Array.isArray(checkinDates) ? checkinDates : []);
  const todayKey = getTodayKey();
  return {
    totalDays: uniqueSet.size,
    checkedInToday: uniqueSet.has(todayKey)
  };
}

/**
 * 构建指定年月的完整打卡日历矩阵（周一为第一列）
 */
function buildMonthCalendar(year, month, checkinDates) {
  const set = new Set(Array.isArray(checkinDates) ? checkinDates : []);
  const todayKey = getTodayKey();
  const firstDay = new Date(year, month - 1, 1);
  const daysInMonth = new Date(year, month, 0).getDate();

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
  getTodayShortLabel,
  calculateTotalStats,
  buildMonthCalendar
};
