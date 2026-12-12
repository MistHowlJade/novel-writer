"use strict";
/*
* 墨间 · 章节批量操作数据层（batch-tools）
* 浏览器中挂到 window.MojianBatchTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
* 零依赖，不依赖 DOM / localStorage / 网络。
*
* 数据形状（与 app.js / core.js 一致，字段均可缺省）：
* chapter = { id, title, content, status, trashed?, trashedAt?, outline?, summary?,
* updatedAt?, snapshots?: [{ id, time, title, content}]}
* status 沿用 app 约定：'done' 已完成、'draft' 草稿（其余值在统计/合并时按草稿看待）。
*
* 纯函数约定：
* - 所有函数只读入参、绝不修改入参；返回的 chapters 是深拷贝的新数组，
* 改动返回值（包括 snapshots）不会影响入参。
* - 批量操作统一返回 { chapters, report}（mergeSelectedChapters 另带 mergedId，
* batchExportText 返回 { text, txt, markdown, format, fileName, report}）。
* - ids 可传数组 / Set / 单个 id；重复 id 去重；id 按字符串等值匹配
* （数字 1 与字符串 "1" 视为同一 id，方便 DOM dataset 传值），
* 报告中的 id 一律回填章节自身的 id 原值；找不到的 id 进 report.missingIds。
* - 操作顺序一律按章节在数组中的书序，与 ids 的传入顺序无关
* （导出、合并、连选、报告中的 id 列表都是书序）。
* - 入参类型不对时按空数据容忍处理、不抛错，report.ok=false 并在 message 说明。
* - now 可传毫秒数 / Date / ISO 字符串 / 返回这些的函数；缺省或非法时用 Date.now()。
* 只有带 now 参数的函数（batchTrash / mergeSelectedChapters）会写时间戳，
* 其余函数不凭空改 updatedAt，保证结果可复现。
*
* API：
* batchSetStatus(chapters, ids, status) 批量标完成/草稿
* batchTrash(chapters, ids, now?) 批量移入回收站（至少保留一章未删）
* batchRestore(chapters, ids) 批量移出回收站
* batchExportText(chapters, ids, novelTitle, options?) 选中章节导出 TXT/Markdown
* batchMove(chapters, ids, direction) 多选章节整体上移/下移一步
* selectRange(chapters, fromId, toId) Shift 连选范围 id 列表（只含未删章）
* chapterOutlineStats(chapters) 章纲/摘要覆盖率与缺失清单
* mergeSelectedChapters(chapters, ids, now?) 多章合并为一章
* wordCount(text) 辅助：去空白字数（与 core.js 口径一致）
*
* report 通用字段：
* { ok, action, requestedIds, changedIds, unchangedIds, skippedIds, missingIds,
* changedCount, message}
* 各函数再按需附加字段（如 protectedId / exportedIds / movedIds / snapshots）。
* unchangedIds = 选中但本来已是目标状态、无需改动的章；
* skippedIds = 选中但因回收站状态不适用本次操作的章。
*/
(function (root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    if (root) root.MojianBatchTools = api;
  })(typeof window!== "undefined"? window: typeof globalThis!== "undefined"? globalThis: null, function () {

    /* ================================================================
    * 通用小工具
    * ================================================================ */

    function isPlainObject(v) {
      return v!= null && typeof v === "object" &&!Array.isArray(v);
    }

    function asText(v) { return v == null? "": String(v);}
    function asArray(v) { return Array.isArray(v)? v: [];}

    // 与 core.js 一致：去掉全部空白后的字符数。
    function wordCount(text) {
      return asText(text).replace(/\s/g, "").length;
    }

    function round4(n) { return Math.round(n * 10000) / 10000;}
    function round1(n) { return Math.round(n * 10) / 10;}

    // 深拷贝（处理 Date 与循环引用），保证返回值与入参完全脱钩。
    function deepCopy(value, seen) {
      if (value == null || typeof value!== "object") return value;
      if (value instanceof Date) return new Date(value.getTime());
      seen = seen || new WeakMap();
      if (seen.has(value)) return seen.get(value);
      if (Array.isArray(value)) {
        const arr = [];
        seen.set(value, arr);
        value.forEach(item => arr.push(deepCopy(item, seen)));
        return arr;
      }
      const out = {};
      seen.set(value, out);
      Object.keys(value).forEach(key => { out[key] = deepCopy(value[key], seen);});
      return out;
    }

    function copyChapters(chapters) {
      return asArray(chapters).map(chapter => deepCopy(chapter));
    }

    // now 归一化：毫秒数（含 0）/ Date / 数字或 ISO 字符串 / 函数 -> 毫秒数；
    // 缺省或非法 -> Date.now()。
    function normalizeNow(now) {
      let value = typeof now === "function"? now(): now;
      if (value instanceof Date) value = value.getTime();
      if (typeof value === "string" && value.trim()) {
        const s = value.trim();
        value = /^-?\d+(\.\d+)?$/.test(s)? Number(s): Date.parse(s);
      }
      return typeof value === "number" && Number.isFinite(value)? value: Date.now();
    }

    function isValidId(id) {
      return (typeof id === "string" && id!== "") ||
        (typeof id === "number" && Number.isFinite(id));
    }

    // id 匹配键：数字与数字字符串等值（1 与 "1" 同键）。
    function idKey(id) { return String(id);}

    // ids 入参归一化：数组 / Set / 单个 id -> 去重后的 id 数组（保留传入顺序）。
    function normalizeIds(ids) {
      let list;
      if (Array.isArray(ids)) list = ids;
      else if (ids!= null && typeof ids === "object" && typeof ids[Symbol.iterator] === "function") {
        list = Array.from(ids);
      } else if (isValidId(ids)) list = [ids];
      else list = [];
      const seen = new Set();
      const out = [];
      list.forEach(id => {
          if (!isValidId(id)) return;
          const key = idKey(id);
          if (seen.has(key)) return;
          seen.add(key);
          out.push(id);
        });
      return out;
    }

    /*
    * 把 ids 解析成章节下标集合：
    * - 只匹配每个 id 的第一个章节（id 本应唯一，重复 id 的后续章节不被选中，避免误伤）；
    * - entries 按书序排列：[{ index, chapter}]，chapter 为入参原对象（只读使用）；
    * - missingIds 为找不到对应章节的请求 id（原值）。
    */
    function resolveSelection(chapters, ids) {
      const list = asArray(chapters);
      const requestedIds = normalizeIds(ids);
      const wanted = new Set(requestedIds.map(idKey));
      const foundKeys = new Set();
      const entries = [];
      list.forEach((chapter, index) => {
          if (!isPlainObject(chapter) ||!isValidId(chapter.id)) return;
          const key = idKey(chapter.id);
          if (!wanted.has(key) || foundKeys.has(key)) return;
          foundKeys.add(key);
          entries.push({ index, chapter});
        });
      const missingIds = requestedIds.filter(id =>!foundKeys.has(idKey(id)));
      return {
        requestedIds,
        entries,
        selectedIndexes: new Set(entries.map(e => e.index)),
        missingIds,
      };
    }

    function isLive(chapter) {
      return isPlainObject(chapter) &&!chapter.trashed;
    }

    function chapterTitle(chapter) {
      const title = asText(chapter && chapter.title).trim();
      return title || "未命名章节";
    }

    function baseReport(action, selection) {
      return {
        ok: true,
        action,
        requestedIds: selection.requestedIds.slice(),
        changedIds: [],
        unchangedIds: [],
        skippedIds: [],
        missingIds: selection.missingIds.slice(),
        changedCount: 0,
        message: "",
      };
    }

    function finishReport(report, message) {
      report.changedCount = report.changedIds.length;
      report.message = message;
      return report;
    }

    /* ================================================================
    * 1. batchSetStatus：批量标完成 / 草稿
    *
    * status 接受 'done' / 'draft' 及别名 完成 / 已完成 / 草稿 / 未完成（英文不分大小写）。
    * 只作用于未删章：回收站章进 report.skippedIds；本来已是目标状态的进 unchangedIds。
    * status 非法时不改任何章节，report.ok=false。
    * 返回 { chapters, report}，report 另带 status（归一化后的目标状态，非法为 null）。
    * ================================================================ */

    const STATUS_ALIASES = {
      done: "done", "完成": "done", "已完成": "done", finished: "done", complete: "done",
      draft: "draft", "草稿": "draft", "未完成": "draft",
    };

    function normalizeStatus(status) {
      if (typeof status!== "string") return null;
      return STATUS_ALIASES[status.trim().toLowerCase()] || null;
    }

    function batchSetStatus(chapters, ids, status) {
      const next = copyChapters(chapters);
      const selection = resolveSelection(chapters, ids);
      const report = baseReport("set-status", selection);
      const target = normalizeStatus(status);
      report.status = target;

      if (!target) {
        report.ok = false;
        finishReport(report, "状态无效：只能批量标为完成（done）或草稿（draft），未做任何改动。");
        return { chapters: next, report};
      }

      selection.entries.forEach(({ index, chapter}) => {
          if (chapter.trashed) { report.skippedIds.push(chapter.id); return;}
          const current = chapter.status === "done"? "done": "draft";
          if (current === target) { report.unchangedIds.push(chapter.id); return;}
          next[index].status = target;
          report.changedIds.push(chapter.id);
        });

      const label = target === "done"? "完成": "草稿";
      finishReport(report, report.changedIds.length
          ? "已将 " + report.changedIds.length + " 章标为" + label + "。"
          : "没有章节需要改动（选中章节已是" + label + "、在回收站或不存在）。");
      return { chapters: next, report};
    }

    /* ================================================================
    * 2. batchTrash / batchRestore：批量移入 / 移出回收站
    *
    * batchTrash：未删章 -> trashed=true、trashedAt=now；已在回收站的进 skippedIds。
    * 至少保留一章未删：若本次移入会让未删章清零（典型为全选），
    * 按书序保留第一章未删章不删，其 id 进 report.protectedIds，
    * report.protectedId / protectedTitle 标注该章，message 说明原因。
    * 入参本来就没有未删章时无从保护，protectedId 为 null。
    * batchRestore：回收站章 -> 删除 trashed / trashedAt 字段（与 app 恢复行为一致）；
    * 本来未删的进 unchangedIds。
    * 两者都返回 { chapters, report}。
    * ================================================================ */

    function batchTrash(chapters, ids, now) {
      const list = asArray(chapters);
      const next = copyChapters(chapters);
      const selection = resolveSelection(chapters, ids);
      const report = baseReport("trash", selection);
      const time = normalizeNow(now);
      report.trashedAt = time;
      report.protectedId = null;
      report.protectedTitle = null;
      report.protectedIds = [];

      const liveEntries = selection.entries.filter(e =>!e.chapter.trashed);
      selection.entries.forEach(({ chapter}) => {
          if (chapter.trashed) report.skippedIds.push(chapter.id);
        });

      const liveBefore = list.filter(isLive).length;
      let toTrash = liveEntries;
      if (liveBefore > 0 && liveBefore - liveEntries.length === 0 && liveEntries.length > 0) {
        // 全选保护：保留书序第一章未删章，避免整本书无章可写。
        const protectedEntry = liveEntries[0];
        report.protectedId = protectedEntry.chapter.id;
        report.protectedTitle = chapterTitle(protectedEntry.chapter);
        report.protectedIds = [protectedEntry.chapter.id];
        toTrash = liveEntries.slice(1);
      }

      toTrash.forEach(({ index, chapter}) => {
          next[index].trashed = true;
          next[index].trashedAt = time;
          report.changedIds.push(chapter.id);
        });

      let message;
      if (report.protectedId!= null && report.changedIds.length) {
        message = "已将 " + report.changedIds.length + " 章移入回收站；为保证至少保留一章未删，" +
          "「" + report.protectedTitle + "」未删除。";
      } else if (report.protectedId!= null) {
        message = "只剩一章未删，为保证至少保留一章，「" + report.protectedTitle + "」未删除。";
      } else if (report.changedIds.length) {
        message = "已将 " + report.changedIds.length + " 章移入回收站。";
      } else {
        message = "没有章节移入回收站（选中章节已在回收站或不存在）。";
      }
      finishReport(report, message);
      return { chapters: next, report};
    }

    function batchRestore(chapters, ids) {
      const next = copyChapters(chapters);
      const selection = resolveSelection(chapters, ids);
      const report = baseReport("restore", selection);

      selection.entries.forEach(({ index, chapter}) => {
          if (!chapter.trashed) { report.unchangedIds.push(chapter.id); return;}
          delete next[index].trashed;
          delete next[index].trashedAt;
          report.changedIds.push(chapter.id);
        });

      finishReport(report, report.changedIds.length
          ? "已将 " + report.changedIds.length + " 章移出回收站。"
          : "没有章节移出回收站（选中章节未删除或不存在）。");
      return { chapters: next, report};
    }

    /* ================================================================
    * 3. batchExportText：选中章节导出 TXT / Markdown 文本
    *
    * 只导出未删的选中章，按书序拼接（与 ids 传入顺序无关）；回收站章进 skippedIds。
    * novelTitle 为书名（缺省「未命名作品」）；options 可选：
    * format: 'txt'（默认）| 'markdown' | 'md' —— 决定返回的 text 与 fileName；
    * includeTrashed: true 时连回收站选中章一并导出。
    * 返回 { text, txt, markdown, format, fileName, txtFileName, markdownFileName, report}：
    * txt 与 markdown 两种文本始终同时给出，text 为 format 对应的那一种。
    * 没有可导出章节时 txt / markdown / text 均为空字符串，report.ok=false。
    * 拼接格式（自实现，与 core.novelToText 的标题/正文排布一致、但不带简介）：
    * TXT： 书名 \n\n 章名 \n\n 正文（章间空两行，文末单个换行）
    * Markdown： # 书名 \n\n ## 章名 \n\n 正文
    * 章名为空用「未命名章节」；正文首尾空白裁掉，空正文章只留标题行。
    * report 另带 exportedIds / exportedTitles / chapterCount / wordCount（去空白字数）。
    * ================================================================ */

    function sanitizeFileName(title) {
      const cleaned = asText(title)
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/[.]+$/, "");
      return cleaned || "未命名作品";
    }

    function batchExportText(chapters, ids, novelTitle, options) {
      const opts = isPlainObject(options)? options: {};
      const format = opts.format === "markdown" || opts.format === "md"? "markdown": "txt";
      const includeTrashed = opts.includeTrashed === true;
      const selection = resolveSelection(chapters, ids);
      const report = baseReport("export", selection);
      const bookTitle = asText(novelTitle).replace(/\s+/g, " ").trim() || "未命名作品";

      const exported = [];
      selection.entries.forEach(({ chapter}) => {
          if (chapter.trashed &&!includeTrashed) { report.skippedIds.push(chapter.id); return;}
          exported.push(chapter);
        });

      const baseName = sanitizeFileName(bookTitle);
      const result = {
        text: "",
        txt: "",
        markdown: "",
        format,
        fileName: baseName + (format === "markdown"? ".md": ".txt"),
        txtFileName: baseName + ".txt",
        markdownFileName: baseName + ".md",
        report,
      };

      report.exportedIds = exported.map(c => c.id);
      report.exportedTitles = exported.map(chapterTitle);
      report.chapterCount = exported.length;
      report.wordCount = exported.reduce((sum, c) => sum + wordCount(c.content), 0);
      report.changedIds = report.exportedIds.slice();

      if (!exported.length) {
        report.ok = false;
        finishReport(report, "没有可导出的章节（未选中、选中章节在回收站或不存在）。");
        report.changedIds = [];
        report.changedCount = 0;
        return result;
      }

      const bodyOf = chapter => asText(chapter.content).replace(/^\s+/, "").replace(/\s+$/, "");
      result.txt = bookTitle + "\n\n" + exported.map(chapter => {
          const body = bodyOf(chapter);
          return chapterTitle(chapter) + (body? "\n\n" + body: "");
        }).join("\n\n\n") + "\n";
      result.markdown = "# " + bookTitle + "\n\n" + exported.map(chapter => {
          const body = bodyOf(chapter);
          return "## " + chapterTitle(chapter) + (body? "\n\n" + body: "");
        }).join("\n\n") + "\n";
      result.text = format === "markdown"? result.markdown: result.txt;

      finishReport(report, "已导出 " + exported.length + " 章，共 " +
          report.wordCount.toLocaleString() + " 字。");
      return result;
    }

    /* ================================================================
    * 4. batchMove：多选章节整体上移 / 下移一步
    *
    * direction 接受 'up' / 'down' / -1 / 1 / 上移 / 下移；非法时不改动、report.ok=false。
    *
    * 回收站策略（重要）：回收站章的位置（在 chapters 数组中的下标）纹丝不动。
    * 移动只在「未删章序列」内部进行：先把未删章按书序抽出成序列，
    * 在序列内移动选中章，再把序列按原顺序回填到未删章原来占据的槽位。
    * 因此一章上移时可能在数组里跨过回收站章，但未删章的相对阅读顺序只挪一步，
    * 回收站章下标不变，恢复回收站章时它仍回到原来的位置附近。
    *
    * 多选移动算法（保持选中章之间、未选中章之间的相对顺序不变）：
    * 上移时按书序逐章尝试与前一未删章交换，前一章也是选中章或已到序列首则原地不动；
    * 下移时按逆书序逐章与后一未删章交换，规则对称。
    * 选中章不连续时各自挪一步（如选第 1、3 章上移：第 1 章已在首位不动，
    * 第 3 章与第 2 章交换）；选中章连续时整块挪一步。
    * 选中回收站章进 skippedIds；位置没变的选中章进 unchangedIds。
    * 返回 { chapters, report}，report 另带 direction / movedIds / moved（是否有章真的挪动）。
    * ================================================================ */

    function normalizeDirection(direction) {
      if (direction === -1 || direction === "up" || direction === "上移" || direction === "upwards") return "up";
      if (direction === 1 || direction === "down" || direction === "下移" || direction === "downwards") return "down";
      if (typeof direction === "string") {
        const d = direction.trim().toLowerCase();
        if (d === "up" || d === "-1") return "up";
        if (d === "down" || d === "1") return "down";
      }
      return null;
    }

    function batchMove(chapters, ids, direction) {
      const list = asArray(chapters);
      const next = copyChapters(chapters);
      const selection = resolveSelection(chapters, ids);
      const report = baseReport("move", selection);
      const dir = normalizeDirection(direction);
      report.direction = dir;
      report.movedIds = [];
      report.moved = false;

      if (!dir) {
        report.ok = false;
        finishReport(report, "移动方向无效：只能上移（up）或下移（down），未做任何改动。");
        return { chapters: next, report};
      }

      selection.entries.forEach(({ chapter}) => {
          if (chapter.trashed) report.skippedIds.push(chapter.id);
        });

      // 未删章槽位（原下标）与未删章序列（next 中的对象引用）。
      const liveSlots = [];
      const liveSeq = [];
      list.forEach((chapter, index) => {
          if (!isLive(chapter)) return;
          liveSlots.push(index);
          liveSeq.push(next[index]);
        });
      const selectedLiveIndexes = new Set(
        selection.entries.filter(e =>!e.chapter.trashed).map(e => e.index));

      // 以「槽位下标」标识选中：序列元素先记住它来自哪个槽位，交换时标记跟随元素走。
      const seq = liveSeq.map((chapterObj, i) => ({
            chapterObj,
            selected: selectedLiveIndexes.has(liveSlots[i]),
            fromSlot: liveSlots[i],
          }));

      if (dir === "up") {
        for (let i = 1; i < seq.length; i++) {
          if (seq[i].selected &&!seq[i - 1].selected) {
            const tmp = seq[i - 1]; seq[i - 1] = seq[i]; seq[i] = tmp;
          }
        }
      } else {
        for (let i = seq.length - 2; i >= 0; i--) {
          if (seq[i].selected &&!seq[i + 1].selected) {
            const tmp = seq[i + 1]; seq[i + 1] = seq[i]; seq[i] = tmp;
          }
        }
      }

      // 回填未删槽位；回收站槽位保持原对象不动。
      seq.forEach((item, i) => {
          const slot = liveSlots[i];
          next[slot] = item.chapterObj;
          if (!item.selected) return;
          if (item.fromSlot!== slot) report.movedIds.push(item.chapterObj.id);
          else report.unchangedIds.push(item.chapterObj.id);
        });
      // movedIds / unchangedIds 按移动后的书序给出；changedIds 与 movedIds 一致。
      report.changedIds = report.movedIds.slice();
      report.moved = report.movedIds.length > 0;

      finishReport(report, report.moved
          ? "已将 " + report.movedIds.length + " 章" + (dir === "up"? "上移": "下移") + "一步。"
          : "没有章节移动（已到" + (dir === "up"? "最前": "最后") + "、选中章节在回收站或不存在）。");
      return { chapters: next, report};
    }

    /* ================================================================
    * 5. selectRange：Shift 连选范围
    *
    * 返回 fromId 与 toId 之间（含两端）全部未删章的 id 列表，按书序排列；
    * 两端顺序颠倒（先点后面再 Shift 点前面）结果相同。
    * 范围内的回收站章不包含在结果中。
    * 任一端不存在或是回收站章时返回 []（锚点失效，调用方应退回单选）；
    * fromId === toId 且为未删章时返回 [该 id]。
    * ================================================================ */

    function selectRange(chapters, fromId, toId) {
      const list = asArray(chapters);
      if (!isValidId(fromId) ||!isValidId(toId)) return [];
      let fromIndex = -1;
      let toIndex = -1;
      list.forEach((chapter, index) => {
          if (!isPlainObject(chapter) ||!isValidId(chapter.id)) return;
          if (fromIndex < 0 && idKey(chapter.id) === idKey(fromId)) fromIndex = index;
          if (toIndex < 0 && idKey(chapter.id) === idKey(toId)) toIndex = index;
        });
      if (fromIndex < 0 || toIndex < 0) return [];
      if (!isLive(list[fromIndex]) ||!isLive(list[toIndex])) return [];
      const start = Math.min(fromIndex, toIndex);
      const end = Math.max(fromIndex, toIndex);
      const out = [];
      for (let i = start; i <= end; i++) {
        if (isLive(list[i]) && isValidId(list[i].id)) out.push(list[i].id);
      }
      return out;
    }

    /* ================================================================
    * 6. chapterOutlineStats：章纲 / 摘要覆盖率
    *
    * 只统计未删章（回收站章只计入 trashedCount，不进分母与缺失清单）。
    * chapter.outline 为章纲、chapter.summary 为摘要，非空（去首尾空白后）算已填写。
    * 返回 {
    * totalChapters / total, trashedCount,
    * outlineCount, summaryCount, bothCount, eitherCount, neitherCount,
    * outlineRate, summaryRate, bothRate, eitherRate, // 0~1，保留 4 位小数
    * outlinePercent, summaryPercent, bothPercent, eitherPercent, // 0~100，保留 1 位小数
    * missingOutline, missingSummary, missingBoth, // [{ id, index, title}]，index 为原数组下标
    * missing, // 缺任一项的清单 [{ id, index, title, hasOutline, hasSummary, missing: ['outline'|'summary']}]
    * chapters, // 逐章明细 [{ id, index, title, hasOutline, hasSummary, outlineLength, summaryLength}]
    *}
    * 没有未删章时各比率为 0。
    * ================================================================ */

    function chapterOutlineStats(chapters) {
      const list = asArray(chapters);
      const details = [];
      let trashedCount = 0;

      list.forEach((chapter, index) => {
          if (!isPlainObject(chapter)) return;
          if (chapter.trashed) { trashedCount++; return;}
          const outline = asText(chapter.outline).trim();
          const summary = asText(chapter.summary).trim();
          details.push({
              id: isValidId(chapter.id)? chapter.id: null,
              index,
              title: chapterTitle(chapter),
              hasOutline: outline.length > 0,
              hasSummary: summary.length > 0,
              outlineLength: outline.length,
              summaryLength: summary.length,
            });
        });

      const total = details.length;
      const outlineCount = details.filter(d => d.hasOutline).length;
      const summaryCount = details.filter(d => d.hasSummary).length;
      const bothCount = details.filter(d => d.hasOutline && d.hasSummary).length;
      const eitherCount = details.filter(d => d.hasOutline || d.hasSummary).length;
      const rate = count => (total? round4(count / total): 0);
      const percent = count => (total? round1((count / total) * 100): 0);
      const brief = d => ({ id: d.id, index: d.index, title: d.title});

      return {
        totalChapters: total,
        total,
        trashedCount,
        outlineCount,
        summaryCount,
        bothCount,
        eitherCount,
        neitherCount: total - eitherCount,
        outlineRate: rate(outlineCount),
        summaryRate: rate(summaryCount),
        bothRate: rate(bothCount),
        eitherRate: rate(eitherCount),
        outlinePercent: percent(outlineCount),
        summaryPercent: percent(summaryCount),
        bothPercent: percent(bothCount),
        eitherPercent: percent(eitherCount),
        missingOutline: details.filter(d =>!d.hasOutline).map(brief),
        missingSummary: details.filter(d =>!d.hasSummary).map(brief),
        missingBoth: details.filter(d =>!d.hasOutline &&!d.hasSummary).map(brief),
        missing: details
          .filter(d =>!d.hasOutline ||!d.hasSummary)
          .map(d => ({
              id: d.id,
              index: d.index,
              title: d.title,
              hasOutline: d.hasOutline,
              hasSummary: d.hasSummary,
              missing: [
                ...(d.hasOutline? []: ["outline"]),
                ...(d.hasSummary? []: ["summary"]),
              ],
            })),
        chapters: details,
      };
    }

    /* ================================================================
    * 7. mergeSelectedChapters：多章合并为一章
    *
    * 只合并未删的选中章，按书序合并（与 ids 传入顺序无关）；回收站章进 skippedIds。
    * 可合并章少于 2 章时不做任何改动，mergedId=null、report.ok=false。
    * 合并规则：
    * - 保留书序第一章作为合并章（id、位置、标题不变），其余章移入回收站
    * （trashed=true、trashedAt=now），因此全选合并后仍至少剩合并章一章未删；
    * - 正文：各章正文裁掉首尾空白、跳过空正文，以空行（\n\n）拼接；
    * options.includeTitles=true 时，后续章正文前加一行其章名（第一章不加）；
    * - status：全部为 done 才标 done，否则 draft（合并进了未完成章）；
    * - outline / summary：各章非空内容按书序拼接保留，多段时每段前加章名标注来源，
    * 只有一段时原样保留；全为空则不写该字段（保留第一章原值即空/缺省）；
    * - 合并章 updatedAt=now。
    * 合并前快照：为每一章参与合并的章节各存一份合并前快照
    * { id, time: now, title, content, label: '合并前快照', mergedIntoId}
    * 追加到该章 snapshots（与 app 快照形状一致，额外字段仅作标记），
    * 每章快照总数上限 30（与 app 一致，超限丢最旧）。
    * 快照标记汇总在 report.snapshots：[{ chapterId, snapshotId, title, time, label}]，
    * report.snapshotIds / snapshotMarkedIds 为其 id 列表，report.preMergeSnapshot=true。
    * 返回 { chapters, mergedId, report}；report 另带 sourceIds（参与合并的全部章，书序）、
    * mergedFromIds（被并入回收站的章）、wordCount（合并后正文字数）。
    * ================================================================ */

    const SNAPSHOT_LIMIT = 30;

    function makeSnapshotId(chapter, now, taken) {
      const base = "merge-" + now.toString(36) + "-" + asText(chapter.id);
      let candidate = base;
      let suffix = 2;
      while (taken.has(candidate)) candidate = base + "-" + suffix++;
      taken.add(candidate);
      return candidate;
    }

    function mergeFieldText(entries, field) {
      const segments = entries
        .map(({ chapter}) => ({ title: chapterTitle(chapter), text: asText(chapter[field]).trim()}))
        .filter(segment => segment.text);
      if (!segments.length) return null;
      if (segments.length === 1) return segments[0].text;
      return segments.map(segment => "\u3010" + segment.title + "\u3011\n" + segment.text).join("\n\n");
    }

    function mergeSelectedChapters(chapters, ids, now, options) {
      const opts = isPlainObject(options)? options: {};
      const next = copyChapters(chapters);
      const selection = resolveSelection(chapters, ids);
      const report = baseReport("merge", selection);
      const time = normalizeNow(now);
      report.mergedAt = time;
      report.sourceIds = [];
      report.mergedFromIds = [];
      report.preMergeSnapshot = false;
      report.snapshots = [];
      report.snapshotIds = [];
      report.snapshotMarkedIds = [];
      report.wordCount = 0;

      const liveEntries = selection.entries.filter(e =>!e.chapter.trashed);
      selection.entries.forEach(({ chapter}) => {
          if (chapter.trashed) report.skippedIds.push(chapter.id);
        });
      report.sourceIds = liveEntries.map(e => e.chapter.id);

      if (liveEntries.length < 2) {
        report.ok = false;
        finishReport(report, liveEntries.length === 1
            ? "只选中一章未删章，无需合并，未做任何改动。"
            : "没有可合并的未删章（至少选两章），未做任何改动。");
        return { chapters: next, mergedId: null, report};
      }

      const first = liveEntries[0];
      const mergedId = first.chapter.id;
      const rest = liveEntries.slice(1);
      report.mergedFromIds = rest.map(e => e.chapter.id);

      // 合并前快照：先给每一章参与章存快照，再动正文。
      const takenSnapshotIds = new Set();
      liveEntries.forEach(({ index, chapter}) => {
          const existing = Array.isArray(next[index].snapshots)? next[index].snapshots: [];
          existing.forEach(snap => { if (snap && snap.id!= null) takenSnapshotIds.add(String(snap.id));});
        });
      liveEntries.forEach(({ index, chapter}) => {
          const snapshotId = makeSnapshotId(chapter, time, takenSnapshotIds);
          const snapshot = {
            id: snapshotId,
            time,
            title: asText(chapter.title),
            content: asText(chapter.content),
            label: "合并前快照",
            mergedIntoId: mergedId,
          };
          const existing = Array.isArray(next[index].snapshots)? next[index].snapshots: [];
          next[index].snapshots = existing.concat([snapshot]).slice(-SNAPSHOT_LIMIT);
          report.snapshots.push({
              chapterId: chapter.id,
              snapshotId,
              title: chapterTitle(chapter),
              time,
              label: "合并前快照",
            });
          report.snapshotIds.push(snapshotId);
          report.snapshotMarkedIds.push(chapter.id);
        });
      report.preMergeSnapshot = true;

      // 正文拼接（书序、裁首尾空白、跳过空正文）。
      const parts = [];
      liveEntries.forEach(({ chapter}, i) => {
          const body = asText(chapter.content).replace(/^\s+/, "").replace(/\s+$/, "");
          if (!body) return;
          if (opts.includeTitles === true && i > 0) parts.push(chapterTitle(chapter) + "\n\n" + body);
          else parts.push(body);
        });
      const mergedChapter = next[first.index];
      mergedChapter.content = parts.join("\n\n");
      mergedChapter.status = liveEntries.every(e => e.chapter.status === "done")? "done": "draft";
      const mergedOutline = mergeFieldText(liveEntries, "outline");
      if (mergedOutline!= null) mergedChapter.outline = mergedOutline;
      const mergedSummary = mergeFieldText(liveEntries, "summary");
      if (mergedSummary!= null) mergedChapter.summary = mergedSummary;
      mergedChapter.updatedAt = time;
      delete mergedChapter.trashed;
      delete mergedChapter.trashedAt;

      rest.forEach(({ index}) => {
          next[index].trashed = true;
          next[index].trashedAt = time;
        });

      report.changedIds = report.sourceIds.slice();
      report.wordCount = wordCount(mergedChapter.content);
      finishReport(report, "已将 " + liveEntries.length + " 章合并为「" +
          chapterTitle(first.chapter) + "」，其余 " + rest.length +
          " 章移入回收站；合并前已为每章存快照。");
      return { chapters: next, mergedId, report};
    }

    return {
      batchSetStatus,
      batchTrash,
      batchRestore,
      batchExportText,
      batchMove,
      selectRange,
      chapterOutlineStats,
      mergeSelectedChapters,
      wordCount,
    };
  });
