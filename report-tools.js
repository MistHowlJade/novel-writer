"use strict";
/*
 * 墨间 · 写作报表与日历导出纯函数模块（report-tools）
 * 浏览器中挂到 window.MojianReportTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 零依赖，不依赖 DOM / localStorage / 网络。所有函数只读入参、不修改入参，
 * 非法入参一律容忍（回退默认值或空结果），不抛错。文案简体中文。
 *
 * 与已有模块的去重取舍：
 *   - goal-tools.weeklyReport 是「本周（周一起算）」单口径周报；本模块
 *     writingReport 是滚动近 N 天（默认 7、可 30）区间报表，带按书推进占比，
 *     两者口径不同、互不替代。
 *   - planner-tools.calendarMonth 已提供月历网格 + 热力等级（level 0-4），
 *     故本模块不重复做热力图，改为 monthlySummary（自然月汇总 + 与上月环比）。
 *
 * 数据形态：
 *   每日写作记录支持两种（可混传，归一化见 normalizeDailyByNovel）：
 *     扁平：  dailyStats   = { '2026-12-11': 字数 }            （即现有 state.daily）
 *     按书：  dailyByNovel = { novelId: { '2026-12-11': 字数 } }
 *   扁平部分归入 novelId 为 null 的一桶，报表中标题为「全部作品」
 *   （可用 options.flatTitle 覆盖）；按书部分书名从 novels 查，
 *   novels 可为 [{ id, title }] 数组或 { novelId: { title } | '书名' } 映射，
 *   查不到用「已删除作品」。
 *   发布计划 schedule 来自 schedule-tools.stockpilePlan 的输出：
 *     [{ date, weekdayLabel, isPublishDay, titles, count, remainingStockpile }]
 *     （remainingStockpile 为当日发完之后的剩余存稿章数）
 *
 * 日期口径：全部按本地时区用年月日构造 Date（new Date(y, m - 1, d)）做日历运算，
 * 不走 UTC，避免时区偏移差一天；「今天」可通过 options.today 注入
 * （'YYYY-MM-DD' / 带日期前缀的 ISO 字符串 / Date），便于测试。
 * 字数口径：负数 / 非数字按 0 处理，向下取整；「动笔」指某天字数 > 0。
 *
 * API：
 *   writingReport(dailyByNovel, novels, options?)   滚动区间写作报表
 *   reportText(report, options?)                    报表 -> 可复制纯文本
 *   buildIcs(events, options?)                      事件数组 -> iCalendar 文本
 *   publishPlanToIcs(schedule, novelTitle, options?) 发布计划 -> { ics, eventCount, fileName }
 *   monthlySummary(dailyStats, year, month, options?) 自然月汇总 + 与上月环比
 *   normalizeDailyByNovel(input)                    记录归一化（供调用方复用）
 *   parseDateKey / addDaysKey / escapeIcsText / foldIcsLine  小工具
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianReportTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"]; // 下标 = getDay()

  /* ================= 通用小工具 ================= */

  function asText(v) { return v == null ? "" : String(v); }
  function toNum(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
  function toWords(v) { return Math.max(0, Math.floor(toNum(v))); }
  function round1(n) { return Math.round(n * 10) / 10; }
  function round4(n) { return Math.round(n * 10000) / 10000; }
  function optsOf(v) { return v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) ? v : {}; }
  function fmt(n) { return toWords(n).toLocaleString("zh-CN"); }

  /* ================= 本地日期工具 =================
   * 一律用年月日构造本地 Date；不使用 toISOString / UTC 换算日期键。
   */

  function pad2(n) { return String(n).padStart(2, "0"); }
  function formatKey(p) {
    return String(p.year).padStart(4, "0") + "-" + pad2(p.month) + "-" + pad2(p.day);
  }
  function partsOf(date) {
    return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() };
  }
  function localDate(p) { return new Date(p.year, p.month - 1, p.day); }
  function todayParts() { return partsOf(new Date()); }

  // 'YYYY-MM-DD' / ISO 字符串 / Date -> { year, month, day }；非法返回 null（严格校验真实日期）。
  function parseDateInput(v) {
    if (v instanceof Date) {
      return Number.isFinite(v.getTime()) ? partsOf(v) : null;
    }
    if (typeof v !== "string") return null;
    const m = v.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?=$|[T\s])/);
    if (!m) return null;
    const p = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
    const d = localDate(p);
    if (d.getFullYear() !== p.year || d.getMonth() !== p.month - 1 || d.getDate() !== p.day) return null;
    return p;
  }

  // 严格日期键解析：只接受 'YYYY-MM-DD'，返回 { year, month, day } 或 null。
  function parseDateKey(key) {
    if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
    return parseDateInput(key);
  }

  function addDays(p, n) {
    return partsOf(new Date(p.year, p.month - 1, p.day + n));
  }

  // 日期键加减天数；非法键返回 null。
  function addDaysKey(key, days) {
    const p = parseDateKey(key);
    if (!p || !Number.isFinite(Number(days))) return null;
    return formatKey(addDays(p, Math.trunc(Number(days))));
  }

  function weekdayLabelOf(p) { return WEEKDAY_LABELS[localDate(p).getDay()]; }

  // options.today / todayKey / endDate 注入的「今天」；非法回退本地今天。
  function resolveToday(opts) {
    return parseDateInput(opts.today != null ? opts.today
      : opts.todayKey != null ? opts.todayKey : opts.endDate) || todayParts();
  }

  /* ================= 每日记录归一化 =================
   * normalizeDailyByNovel(input) -> { novelId: { 'YYYY-MM-DD': 字数 } }
   *   - 按书结构原样归一（只保留合法日期键，字数归一为非负整数）；
   *   - 扁平结构 { 'YYYY-MM-DD': 字数 } 归入键 ""（空串）一桶；
   *   - 两种混传时分别归入对应桶；其余非法条目忽略。
   * 返回全新对象，不改入参。
   */
  function normalizeDailyByNovel(input) {
    const out = {};
    if (!input || typeof input !== "object" || Array.isArray(input)) return out;
    for (const key of Object.keys(input)) {
      const value = input[key];
      if (parseDateKey(key)) {
        // 扁平记录：键是日期、值是字数。
        if (!out[""]) out[""] = {};
        out[""][key] = toWords(value);
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        const bucket = {};
        for (const dateKey of Object.keys(value)) {
          if (parseDateKey(dateKey)) bucket[dateKey] = toWords(value[dateKey]);
        }
        out[key] = bucket;
      }
      // 其余形态（键非日期、值非对象）忽略。
    }
    return out;
  }

  // 归一化结果 -> [{ novelId|null, daily: Map<dateKey, words> }]；空桶保留（字数全 0 时 byNovel 自然为空）。
  function bucketsOf(input) {
    const normalized = normalizeDailyByNovel(input);
    return Object.keys(normalized).map(id => ({
      novelId: id === "" ? null : id,
      daily: new Map(Object.entries(normalized[id])),
    }));
  }

  // novels 数组 / 映射 -> Map<novelId, title>。已删除（trashed/deleted）的书不收录，
  // 这样其历史记录在报表中显示为「已删除作品」。
  function titleMapOf(novels) {
    const map = new Map();
    const put = (id, novel) => {
      if (id == null || id === "") return;
      if (typeof novel === "string") {
        if (novel.trim()) map.set(String(id), novel.trim());
        return;
      }
      if (!novel || typeof novel !== "object" || novel.trashed || novel.deleted) return;
      const title = asText(novel.title != null ? novel.title : novel.name).trim();
      if (title) map.set(String(id), title);
    };
    if (Array.isArray(novels)) {
      for (const novel of novels) {
        if (novel && typeof novel === "object") put(novel.id != null ? novel.id : novel.novelId, novel);
      }
    } else if (novels && typeof novels === "object") {
      for (const id of Object.keys(novels)) put(id, novels[id]);
    }
    return map;
  }

  // 区间 [start, end]（含两端，parts）逐日序列与汇总；map 为 Map<dateKey, words>。
  function rangeSeries(map, start, days) {
    const daily = [];
    let totalWords = 0, activeDays = 0, bestDay = null;
    let streak = 0, longestStreak = 0;
    for (let i = 0; i < days; i++) {
      const p = addDays(start, i);
      const date = formatKey(p);
      const words = map.get(date) || 0;
      const weekday = localDate(p).getDay();
      daily.push({ date, weekday, weekdayLabel: WEEKDAY_LABELS[weekday], words });
      totalWords += words;
      if (words > 0) {
        activeDays++;
        streak++;
        if (streak > longestStreak) longestStreak = streak;
        if (!bestDay || words > bestDay.words) {
          bestDay = { date, weekday, weekdayLabel: WEEKDAY_LABELS[weekday], words };
        }
      } else {
        streak = 0;
      }
    }
    return { daily, totalWords, activeDays, bestDay, longestStreak };
  }

  // 环比：前区间为 0 时 changePercent 为 null（无从计算百分比）。
  function comparisonOf(totalWords, prevWords, prevStart, prevEnd) {
    const changeWords = totalWords - prevWords;
    return {
      prevStartDate: formatKey(prevStart),
      prevEndDate: formatKey(prevEnd),
      prevWords,
      changeWords,
      changePercent: prevWords > 0 ? round1((changeWords / prevWords) * 100) : null,
    };
  }

  /* ================================================================
   * 1. writingReport —— 滚动区间写作报表
   * ================================================================
   * writingReport(dailyByNovel, novels, options?)
   *   options: { days = 7（非法回退 7，钳制 1..366）, today（可注入，区间末日）,
   *              flatTitle = '全部作品'（扁平记录的桶标题） }
   * 区间为 [today - days + 1, today]；环比与紧邻的前一个等长区间比较。
   * 返回 {
   *   days, startDate, endDate, today,
   *   totalWords, activeDays,               // 区间总字数 / 动笔天数（>0 字）
   *   bestDay: { date, weekday, weekdayLabel, words } | null,  // 最高产日，全 0 为 null
   *   longestStreak,                        // 区间内最长连续动笔天数（不跨区间边界外延）
   *   daily: [{ date, weekday, weekdayLabel, words }],  // 每日序列，含 0 的日子
   *   byNovel: [{ novelId, title, words, share }],      // 各书推进，占比 0~1，字数降序；
   *                                                     // 仅含区间内 >0 字的书；扁平桶 novelId 为 null
   *   comparison: { prevStartDate, prevEndDate, prevWords, changeWords, changePercent },
   *   prevWords, changeWords, changePercent,            // 同 comparison 的顶层别名
   *   averagePerDay,                        // 日均（按区间天数，1 位小数）
   *   averagePerActiveDay,                  // 日均（按动笔天数；未动笔为 0）
   * }
   */
  function writingReport(dailyByNovel, novels, options) {
    const opts = optsOf(options);
    let days = Math.floor(toNum(opts.days));
    if (!Number.isFinite(days) || days < 1) days = 7;
    days = Math.min(366, days);
    const end = resolveToday(opts);
    const start = addDays(end, -(days - 1));
    const prevEnd = addDays(start, -1);
    const prevStart = addDays(prevEnd, -(days - 1));
    const flatTitle = asText(opts.flatTitle).trim() || "全部作品";
    const titles = titleMapOf(novels);

    const buckets = bucketsOf(dailyByNovel);
    const merged = new Map(); // 全部书合并的逐日字数
    const byNovel = [];
    let prevWords = 0;
    for (const bucket of buckets) {
      let words = 0;
      for (let i = 0; i < days; i++) {
        const date = formatKey(addDays(start, i));
        const w = bucket.daily.get(date) || 0;
        words += w;
        if (w) merged.set(date, (merged.get(date) || 0) + w);
        prevWords += bucket.daily.get(formatKey(addDays(prevStart, i))) || 0;
      }
      if (words > 0) {
        byNovel.push({
          novelId: bucket.novelId,
          title: bucket.novelId == null ? flatTitle : (titles.get(bucket.novelId) || "已删除作品"),
          words,
          share: 0, // 待总字数确定后回填
        });
      }
    }

    const series = rangeSeries(merged, start, days);
    for (const entry of byNovel) {
      entry.share = series.totalWords > 0 ? round4(entry.words / series.totalWords) : 0;
    }
    byNovel.sort((a, b) =>
      b.words - a.words ||
      String(a.title).localeCompare(String(b.title), "zh-CN") ||
      String(a.novelId).localeCompare(String(b.novelId)));

    const comparison = comparisonOf(series.totalWords, prevWords, prevStart, prevEnd);
    return {
      days,
      startDate: formatKey(start),
      endDate: formatKey(end),
      today: formatKey(end),
      totalWords: series.totalWords,
      activeDays: series.activeDays,
      bestDay: series.bestDay,
      longestStreak: series.longestStreak,
      daily: series.daily,
      byNovel,
      comparison,
      prevWords: comparison.prevWords,
      changeWords: comparison.changeWords,
      changePercent: comparison.changePercent,
      averagePerDay: round1(series.totalWords / days),
      averagePerActiveDay: series.activeDays > 0 ? round1(series.totalWords / series.activeDays) : 0,
    };
  }

  /* ================================================================
   * 2. reportText —— 报表纯文本（可复制发给编辑）
   * ================================================================
   * reportText(report, options?)
   *   options: { title（覆盖标题）, includeDaily = false（附逐日明细） }
   * 标题按 report.days 判断：<=7「写作周报」、>=28「写作月报」、其余「写作报告」。
   * report 非法（非对象）返回空串。
   */
  function reportText(report, options) {
    if (!report || typeof report !== "object" || Array.isArray(report)) return "";
    const opts = optsOf(options);
    const days = Math.max(1, Math.floor(toNum(report.days)) || 7);
    const title = asText(opts.title).trim() ||
      (days <= 7 ? "写作周报" : days >= 28 ? "写作月报" : "写作报告");
    const totalWords = toWords(report.totalWords);
    const activeDays = toWords(report.activeDays);
    const lines = [title];

    if (report.startDate && report.endDate) {
      lines.push("区间：" + report.startDate + " 至 " + report.endDate + "（共 " + days + " 天）");
    }
    lines.push("总字数：" + fmt(totalWords) + " 字");
    lines.push("动笔天数：" + activeDays + " 天");
    const avgDay = Number.isFinite(Number(report.averagePerDay))
      ? Number(report.averagePerDay) : round1(totalWords / days);
    const avgActive = Number.isFinite(Number(report.averagePerActiveDay))
      ? Number(report.averagePerActiveDay)
      : (activeDays > 0 ? round1(totalWords / activeDays) : 0);
    lines.push("日均：" + fmt(Math.round(avgDay)) + " 字（按区间）/ " +
      fmt(Math.round(avgActive)) + " 字（按动笔日）");

    const best = report.bestDay && typeof report.bestDay === "object" ? report.bestDay : null;
    lines.push(best && toWords(best.words) > 0
      ? "最高产：" + asText(best.date) +
        (best.weekdayLabel ? "（" + best.weekdayLabel + "）" : "") +
        " " + fmt(best.words) + " 字"
      : "最高产：暂无动笔记录");
    lines.push("最长连续动笔：" + toWords(report.longestStreak) + " 天");

    const cmp = report.comparison && typeof report.comparison === "object" ? report.comparison : report;
    const prevWords = toWords(cmp.prevWords);
    const changeWords = Math.trunc(toNum(cmp.changeWords));
    const changePercent = cmp.changePercent == null || !Number.isFinite(Number(cmp.changePercent))
      ? null : Number(cmp.changePercent);
    if (prevWords <= 0) {
      lines.push("环比：上一周期无记录，无法计算环比");
    } else if (changeWords === 0) {
      lines.push("环比：与上一周期持平（" + fmt(prevWords) + " 字）");
    } else {
      lines.push("环比：较上一周期" + (changeWords > 0 ? "多写 " : "少写 ") +
        fmt(Math.abs(changeWords)) + " 字（" +
        (changePercent == null ? "—" : (changePercent > 0 ? "+" : "") + changePercent + "%") +
        "，上一周期 " + fmt(prevWords) + " 字）");
    }

    lines.push("各书推进：");
    const byNovel = Array.isArray(report.byNovel) ? report.byNovel : [];
    const rows = byNovel.filter(e => e && typeof e === "object" && toWords(e.words) > 0);
    if (!rows.length) {
      lines.push("- 暂无");
    } else {
      for (const entry of rows) {
        const share = Number.isFinite(Number(entry.share))
          ? Number(entry.share)
          : (totalWords > 0 ? toWords(entry.words) / totalWords : 0);
        lines.push("- 《" + (asText(entry.title).trim() || "已删除作品") + "》：" +
          fmt(entry.words) + " 字（" + round1(share * 100) + "%）");
      }
    }

    if (opts.includeDaily && Array.isArray(report.daily) && report.daily.length) {
      lines.push("逐日明细：");
      for (const d of report.daily) {
        if (!d || typeof d !== "object") continue;
        lines.push("- " + asText(d.date) +
          (d.weekdayLabel ? "（" + d.weekdayLabel + "）" : "") +
          "：" + fmt(d.words) + " 字");
      }
    }
    return lines.join("\n");
  }

  /* ================================================================
   * 3. buildIcs —— iCalendar（RFC 5545）文本
   * ================================================================
   * buildIcs(events, options?)
   *   events: [{ date: 'YYYY-MM-DD', title, description?, location?, uid? }]
   *           全天事件；date 非法的条目跳过，title 缺省「未命名事件」。
   *   options: { now（DTSTAMP，可注入 Date / 毫秒 / ISO 字符串，缺省当前时刻）,
   *              prodId, calName（写入 X-WR-CALNAME） }
   * 文本转义（反斜杠 / 分号 / 逗号 / 换行）；每行折叠至 ≤75 字节
   * （UTF-8 字节计，续行以 CRLF + 单空格开头，不切碎多字节字符）；CRLF 行尾。
   * UID 缺省由「日期 + 标题」哈希生成，同输入恒同 UID。
   */

  // RFC 5545 TEXT 转义；同时剔除除制表符外的控制字符。
  function escapeIcsText(value) {
    return asText(value)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
      .replace(/\\/g, "\\\\")
      .replace(/;/g, "\\;")
      .replace(/,/g, "\\,")
      .replace(/\r\n|\r|\n/g, "\\n");
  }

  // 单个码点的 UTF-8 字节数（不依赖 TextEncoder，浏览器 / Node 均可）。
  function utf8Bytes(codePoint) {
    return codePoint < 0x80 ? 1 : codePoint < 0x800 ? 2 : codePoint < 0x10000 ? 3 : 4;
  }

  // 逻辑行折叠为物理行数组：首行 ≤75 字节，续行以空格开头且总长 ≤75 字节。
  function foldIcsLine(line) {
    const text = asText(line);
    const chunks = [];
    let current = "";
    let currentBytes = 0;
    let limit = 75;
    for (const ch of text) { // 按码点迭代，不切碎代理对 / 多字节字符
      const bytes = utf8Bytes(ch.codePointAt(0));
      if (currentBytes + bytes > limit && current !== "") {
        chunks.push(current);
        current = " " + ch;
        currentBytes = 1 + bytes;
        limit = 75;
      } else {
        current += ch;
        currentBytes += bytes;
      }
    }
    chunks.push(current);
    return chunks;
  }

  // FNV-1a 32 位哈希（按码点），输出 8 位十六进制；仅用于生成稳定 UID。
  function hashText(text) {
    let hash = 0x811c9dc5;
    for (const ch of asText(text)) {
      hash ^= ch.codePointAt(0);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, "0");
  }

  function compactDate(p) {
    return String(p.year).padStart(4, "0") + pad2(p.month) + pad2(p.day);
  }

  // DTSTAMP：UTC 格式 YYYYMMDDTHHMMSSZ（iCalendar 要求 UTC，此处与日期键口径无关）。
  function formatDtstamp(now) {
    let date = null;
    if (now instanceof Date) date = now;
    else if (typeof now === "number" || typeof now === "string") date = new Date(now);
    if (!date || !Number.isFinite(date.getTime())) date = new Date();
    return String(date.getUTCFullYear()).padStart(4, "0") +
      pad2(date.getUTCMonth() + 1) + pad2(date.getUTCDate()) + "T" +
      pad2(date.getUTCHours()) + pad2(date.getUTCMinutes()) + pad2(date.getUTCSeconds()) + "Z";
  }

  function buildIcs(events, options) {
    const opts = optsOf(options);
    const list = Array.isArray(events) ? events : [];
    const dtstamp = formatDtstamp(opts.now);
    const lines = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:" + (asText(opts.prodId).trim() || "-//Mojian//Novel Writer//ZH-CN"),
      "CALSCALE:GREGORIAN",
    ];
    const calName = asText(opts.calName).trim();
    if (calName) lines.push("X-WR-CALNAME:" + escapeIcsText(calName));

    for (const event of list) {
      if (!event || typeof event !== "object") continue;
      const start = parseDateInput(event.date != null ? event.date : event.dateKey);
      if (!start) continue;
      const title = asText(event.title).trim() || "未命名事件";
      const uid = asText(event.uid).trim() ||
        "mojian-" + hashText(formatKey(start) + "|" + title) + "@mojian.local";
      lines.push("BEGIN:VEVENT");
      lines.push("UID:" + escapeIcsText(uid));
      lines.push("DTSTAMP:" + dtstamp);
      lines.push("DTSTART;VALUE=DATE:" + compactDate(start));
      lines.push("DTEND;VALUE=DATE:" + compactDate(addDays(start, 1))); // 全天事件结束为次日
      lines.push("SUMMARY:" + escapeIcsText(title));
      const description = asText(event.description);
      if (description.trim()) lines.push("DESCRIPTION:" + escapeIcsText(description));
      const location = asText(event.location).trim();
      if (location) lines.push("LOCATION:" + escapeIcsText(location));
      lines.push("END:VEVENT");
    }
    lines.push("END:VCALENDAR");

    const physical = [];
    for (const line of lines) physical.push(...foldIcsLine(line));
    return physical.join("\r\n") + "\r\n";
  }

  /* ================================================================
   * 4. publishPlanToIcs —— 发布计划转 ICS
   * ================================================================
   * publishPlanToIcs(schedule, novelTitle, options?)
   *   schedule 为 stockpilePlan 的 schedule 数组，也可直接传 stockpilePlan 结果对象。
   *   只取 isPublishDay 且 count > 0 的日子（count 缺省时以 titles 长度计）。
   *   options: { now, prodId, calName, fileName,
   *              maxTitleLength = 60（事件标题最大字符数，超出以 … 截断） }
   * 返回 { ics, eventCount, fileName }。
   */
  function publishPlanToIcs(schedule, novelTitle, options) {
    const opts = optsOf(options);
    const list = Array.isArray(schedule) ? schedule
      : (schedule && typeof schedule === "object" && Array.isArray(schedule.schedule)
        ? schedule.schedule : []);
    let book = asText(novelTitle).trim() || "未命名作品";
    book = book.replace(/^《/, "").replace(/》$/, "").trim() || "未命名作品";
    let maxTitleLength = Math.floor(toNum(opts.maxTitleLength));
    if (!Number.isFinite(maxTitleLength) || maxTitleLength < 10) maxTitleLength = 60;

    const events = [];
    for (const item of list) {
      if (!item || typeof item !== "object" || !item.isPublishDay) continue;
      const titles = (Array.isArray(item.titles) ? item.titles : [])
        .map(t => asText(t).trim()).filter(Boolean);
      const count = item.count != null && Number.isFinite(Number(item.count))
        ? toWords(item.count) : titles.length;
      if (count <= 0) continue;
      const start = parseDateInput(item.date);
      if (!start) continue;

      let title = "《" + book + "》更新 " + count + " 章" +
        (titles.length ? "：" + titles.join("、") : "");
      const titleChars = [...title];
      if (titleChars.length > maxTitleLength) {
        title = titleChars.slice(0, maxTitleLength - 1).join("") + "…";
      }
      const descLines = [];
      if (titles.length) descLines.push("发布章节：" + titles.join("、"));
      const remaining = item.remainingStockpile != null ? item.remainingStockpile : item.remainingAfter;
      if (remaining != null && Number.isFinite(Number(remaining))) {
        descLines.push("剩余存稿：" + toWords(remaining) + " 章（当日发完后）");
      }
      events.push({
        date: formatKey(start),
        title,
        description: descLines.join("\n") || undefined,
      });
    }

    const safeBook = book.replace(/[\\/:*?"<>|\u0000-\u001F]/g, "").trim();
    let fileName = asText(opts.fileName).trim() ||
      (safeBook ? safeBook + "-发布计划.ics" : "发布计划.ics");
    if (!/\.ics$/i.test(fileName)) fileName += ".ics";

    return {
      ics: buildIcs(events, {
        now: opts.now,
        prodId: opts.prodId,
        calName: asText(opts.calName).trim() || "《" + book + "》发布计划",
      }),
      eventCount: events.length,
      fileName,
    };
  }

  /* ================================================================
   * 5. monthlySummary —— 自然月汇总（替代热力图，避免与 planner 重复）
   * ================================================================
   * monthlySummary(dailyStats, year, month, options?)
   *   dailyStats 扁平 / 按书均可；也可写 monthlySummary(dailyStats, { year, month, today })。
   *   options: { today（可注入；当月只统计到今天，未来记录忽略）, flatTitle }
   *   year/month 非法返回 null。
   * 返回 {
   *   year, month, startDate, endDate, daysInMonth, elapsedDays（本月已过天数，含今天；
   *     历史月 = 全月，未来月 = 0）,
   *   totalWords, activeDays, bestDay, longestStreak,
   *   daily: [{ date, weekday, weekdayLabel, words, isFuture }],  // 全月逐日，未来日 words 为 0
   *   byNovel: [{ novelId, title, words, share }],   // 需传 options.novels 才有书名，否则「已删除作品」
   *   averagePerDay（按已过天数）, averagePerCalendarDay（按全月天数）,
   *   averagePerActiveDay（按动笔天数）,
   *   previousMonth: { year, month, totalWords, activeDays },
   *   prevWords, changeWords, changePercent（上月为 0 时 null）,
   * }
   */
  function monthlySummary(dailyStats, year, month, options) {
    let opts = optsOf(options);
    if (year && typeof year === "object" && !(year instanceof Date)) {
      opts = Object.assign({}, year, opts);
      month = year.month;
      year = year.year;
    }
    year = Math.trunc(toNum(year));
    month = Math.trunc(toNum(month));
    if (year < 1 || year > 9999 || month < 1 || month > 12) return null;

    const today = resolveToday(opts);
    const todayKey = formatKey(today);
    const start = { year, month, day: 1 };
    const daysInMonth = new Date(year, month, 0).getDate(); // 本地构造，月末日
    const end = { year, month, day: daysInMonth };
    const elapsedDays = todayKey < formatKey(start) ? 0
      : todayKey > formatKey(end) ? daysInMonth
      : today.day;

    const prevYear = month === 1 ? year - 1 : year;
    const prevMonth = month === 1 ? 12 : month - 1;
    const prevStart = { year: prevYear, month: prevMonth, day: 1 };
    const prevDays = new Date(prevYear, prevMonth, 0).getDate();
    const prevEnd = { year: prevYear, month: prevMonth, day: prevDays };

    const flatTitle = asText(opts.flatTitle).trim() || "全部作品";
    const titles = titleMapOf(opts.novels);
    const buckets = bucketsOf(dailyStats);
    const merged = new Map();
    const byNovel = [];
    let prevWords = 0, prevActiveDays = 0;
    const prevMerged = new Map();
    for (const bucket of buckets) {
      let words = 0;
      for (let i = 0; i < elapsedDays; i++) {
        const date = formatKey(addDays(start, i));
        const w = bucket.daily.get(date) || 0;
        words += w;
        if (w) merged.set(date, (merged.get(date) || 0) + w);
      }
      for (let i = 0; i < prevDays; i++) {
        const date = formatKey(addDays(prevStart, i));
        const w = bucket.daily.get(date) || 0;
        if (w) prevMerged.set(date, (prevMerged.get(date) || 0) + w);
      }
      if (words > 0) {
        byNovel.push({
          novelId: bucket.novelId,
          title: bucket.novelId == null ? flatTitle : (titles.get(bucket.novelId) || "已删除作品"),
          words,
          share: 0,
        });
      }
    }
    for (const w of prevMerged.values()) {
      prevWords += w;
      if (w > 0) prevActiveDays++;
    }

    const series = rangeSeries(merged, start, elapsedDays);
    const daily = series.daily.map(d => Object.assign({}, d, { isFuture: false }));
    for (let i = elapsedDays; i < daysInMonth; i++) {
      const p = addDays(start, i);
      const weekday = localDate(p).getDay();
      daily.push({
        date: formatKey(p), weekday, weekdayLabel: WEEKDAY_LABELS[weekday],
        words: 0, isFuture: true,
      });
    }
    for (const entry of byNovel) {
      entry.share = series.totalWords > 0 ? round4(entry.words / series.totalWords) : 0;
    }
    byNovel.sort((a, b) => b.words - a.words ||
      String(a.title).localeCompare(String(b.title), "zh-CN"));

    const comparison = comparisonOf(series.totalWords, prevWords, prevStart, prevEnd);
    return {
      year,
      month,
      startDate: formatKey(start),
      endDate: formatKey(end),
      daysInMonth,
      elapsedDays,
      totalWords: series.totalWords,
      activeDays: series.activeDays,
      bestDay: series.bestDay,
      longestStreak: series.longestStreak,
      daily,
      byNovel,
      averagePerDay: elapsedDays > 0 ? round1(series.totalWords / elapsedDays) : 0,
      averagePerCalendarDay: round1(series.totalWords / daysInMonth),
      averagePerActiveDay: series.activeDays > 0 ? round1(series.totalWords / series.activeDays) : 0,
      previousMonth: {
        year: prevYear, month: prevMonth,
        totalWords: prevWords, activeDays: prevActiveDays,
      },
      prevWords: comparison.prevWords,
      changeWords: comparison.changeWords,
      changePercent: comparison.changePercent,
    };
  }

  return {
    writingReport,
    reportText,
    buildIcs,
    publishPlanToIcs,
    monthlySummary,
    normalizeDailyByNovel,
    parseDateKey,
    addDaysKey,
    escapeIcsText,
    foldIcsLine,
  };
});
