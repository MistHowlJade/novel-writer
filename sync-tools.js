"use strict";
/*
 * 墨间 · 多设备同步数据层（sync-tools）
 * 浏览器中挂到 window.MojianSyncTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 零依赖，不依赖 DOM / localStorage / 网络：只负责同步包的组装、解析校验、
 * 新旧/冲突判定、状态合并，以及 WebDAV 请求描述的组装（不真正发请求）。
 * 所有函数只读入参，不修改传入的 state / payload。
 *
 * 同步包形状（buildSyncPayload 的输出，也是 parseSyncPayload 校验的对象）：
 * {
 *   meta: {
 *     format: "mojian-sync",
 *     version: 1,
 *     exportedAt: "2026-12-12T00:00:00.000Z", // ISO 字符串
 *     exportedAtMs: 1765497600000,            // 同一时刻的毫秒数，便于比较
 *     deviceName: "手机",
 *     novelCount: 3,
 *     totalWords: 12345,                      // 粗算：非回收站章节正文去空白字数之和
 *     novelUpdatedAt: { "<novelId>": 1765497600000, ... }, // 每部作品的 updatedAt 集合
 *     checksum: "fnv1a-0123abcd"              // 见下方校验和说明
 *   },
 *   data: {
 *     novels: [...],                          // 深拷贝，已剔除敏感字段（见下）
 *     daily: { "2026-12-12": 2000, ... },     // 只保留合法日期键与非负有限数字
 *     settings: {...},                        // 非敏感部分；本机字段 lastBackupAt/lastRemindedKey 不上云
 *     ai: { baseUrl, model }                  // 只保留非敏感部分，绝不含 apiKey
 *     inbox: [{ id, text, createdAt, tag? }]  // 灵感速记收件箱（state 级全局字段，旧包无此字段按 []）
 *   }
 * }
 *
 * 敏感字段剔除：组装与解析时都会递归删除键名疑似凭据的字段
 * （apiKey / password / token / secret / authorization 等，含 openaiApiKey、authToken、
 * webdavPwd、secretKey 这类组合键名），settings.webdavUrl 与 ai.baseUrl 中内嵌的
 * URL 凭据（user:pass@、?token=…）同样剔除，因此同步包里不会出现 ai.apiKey 或
 * WebDAV 密码的值。解析时若远端包里混入了这类字段，会先校验 checksum、再剔除并
 * 重算 checksum 与 meta 摘要，返回的 payload 带 sanitizedSensitiveFields: true。
 * 注意：正文里作者自己写下的密钥文本属于稿件内容，不在剔除范围。
 *
 * 校验和说明：checksum 是对 data 的规范化 JSON（键排序后）做的 FNV-1a 32 位哈希，
 * 同步纯函数、零依赖。它只能检出传输损坏与随手篡改，不是加密、不能防伪造，
 * 不要把它当签名用。meta 里的 novelCount/totalWords/novelUpdatedAt 在解析时
 * 会与 data 重新核对，不一致同样视为损坏。
 *
 * 已知局限：没有墓碑（tombstone）记录，某台设备上删除的作品不会传播删除，
 * 合并时会被当作「另一边独有」保留下来；compareSync 也会据此判定。
 *
 * API：
 *   SYNC_VERSION / SYNC_FORMAT
 *   buildSyncPayload(state, deviceName?, now?)        -> 同步包对象（now 可注入：毫秒数/Date/日期字符串）
 *   parseSyncPayload(jsonText)                        -> { ok:true, payload } | { ok:false, error }
 *   compareSync(localMeta, remotePayload)             -> { status, action, suggestion, message, details }
 *        localMeta 可传 meta、整个同步包、或本地 state；remotePayload 同理（也可传 parse 的结果）
 *        status: "same" | "local-newer" | "remote-newer" | "conflict"
 *        action: "none" | "push" | "pull" | "manual-merge"
 *   mergeStates(localState, remotePayload, strategy?, options?)
 *        strategy: "newer-wins"（默认，同 id 取 updatedAt 新者）
 *                | "keep-both"（同 id 内容不同则远端版另存「书名（同步副本）」，不覆盖本地）
 *        options: { idFactory?: (novel) => string }  副本新 id 的生成器，可注入以便测试；
 *                 不注入时用确定性 id "<原id>-sync-copy"（冲突时追加 -2、-3…）
 *        -> { state, report: { strategy, added, updated, kept, conflicts,
 *                              addedIds, updatedIds, keptIds, conflictIds } }
 *        daily 按日期取 max；settings 本地优先（本地缺的才取远端）；本地 ai（含 apiKey）原样保留；
 *        inbox 按 id 并集合并（同 id 同文去重、同 id 异文远端条目加后缀保留两条，删除不传播）。
 *   webdavRequestPlan(config, payload?)               -> 请求描述（不发请求、不含密码）
 *        config: { url, username?, path?, filename?, method? }
 *        不传 method 时返回 { put, get, url, auth, notes }；
 *        传 method: "PUT"|"GET" 时返回单个 { method, url, headers, body?, auth, notes }。
 *        Authorization 不出现在 headers 里，只在 auth 占位说明中描述，由调用方注入；
 *        url 中内嵌的凭据会被剔除并在 notes 里提示。payload 为同步包（对象或 JSON
 *        字符串）时 body 先经 parseSyncPayload 校验+清洗并重算 checksum，校验不过抛
 *        TypeError（拒绝上传坏包覆盖远端）；filename 只取最后一段，不能用 ../ 逃逸目录。
 *   fnv1a(text) / computeChecksum(data) / stableStringify(value) / stripSensitive(value)
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianSyncTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  const SYNC_FORMAT = "mojian-sync";
  const SYNC_VERSION = 1;
  const DEFAULT_FILENAME = "mojian-sync.json";
  // 只在本机有意义、不应上云的 settings 字段
  const LOCAL_ONLY_SETTING_KEYS = new Set(["lastBackupAt", "lastRemindedKey"]);

  /* ================================================================
   * 基础工具：深拷贝 / 敏感字段剔除 / 规范化序列化
   * ================================================================ */

  function isPlainObject(v) {
    return !!v && typeof v === "object" && !Array.isArray(v);
  }

  function isSensitiveKey(key) {
    const norm = String(key).toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!norm) return false;
    const exact = new Set([
      "apikey", "password", "passwd", "pwd", "secret", "clientsecret",
      "token", "accesstoken", "refreshtoken", "idtoken", "bearertoken",
      "authorization", "auth", "credential", "credentials", "privatekey",
      "session", "cookie", "webdavpassword", "syncpassword",
      "bearer", "accesskey", "appkey", "sessionid", "sessionkey",
      "signingkey", "encryptionkey", "masterkey",
    ]);
    if (exact.has(norm)) return true;
    // openaiApiKey / webdavPassword / authToken / webdavPwd / secretKey 这类组合键名。
    // 注意不做 includes("auth")/includes("token")：author（作者）、tokenCount（用量统计）
    // 是正常业务字段，不能误伤；但 apikey/password/secret 出现在键名任何位置都按凭据处理。
    return norm.includes("apikey") || norm.includes("password") || norm.includes("secret") ||
      norm.endsWith("passwd") || norm.endsWith("pwd") || norm.endsWith("token") ||
      norm.endsWith("credential") || norm.endsWith("credentials") ||
      norm.endsWith("privatekey") || norm.endsWith("cookie");
  }

  // 安全赋值：__proto__ 必须成为自有属性，否则会被当作原型设置而丢失/污染继承链。
  function setOwn(obj, key, value) {
    if (key === "__proto__") {
      Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true });
    } else {
      obj[key] = value;
    }
  }

  // 剔除 URL 中内嵌的凭据：userinfo（user:pass@）与敏感查询参数（?token=… 等）。
  // 无关查询参数保留（个别 WebDAV 端点靠它路由）；无法解析的原样返回。
  function scrubUrlCredentials(value) {
    if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim())) {
      return { url: value, scrubbed: false };
    }
    let url;
    try { url = new URL(value.trim()); } catch { return { url: value, scrubbed: false }; }
    let scrubbed = false;
    if (url.username || url.password) { url.username = ""; url.password = ""; scrubbed = true; }
    for (const key of [...url.searchParams.keys()]) {
      const norm = key.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (isSensitiveKey(key) || norm === "key" || norm === "sig" || norm === "signature") {
        url.searchParams.delete(key);
        scrubbed = true;
      }
    }
    return { url: scrubbed ? url.toString() : value, scrubbed };
  }

  // 深拷贝；strip=true 时递归删除敏感键。函数/undefined 值丢弃（state 本就是 JSON 数据）。
  function cloneValue(value, strip) {
    if (Array.isArray(value)) return value.map(v => cloneValue(v, strip));
    if (isPlainObject(value)) {
      const out = {};
      for (const key of Object.keys(value)) {
        if (strip && isSensitiveKey(key)) continue;
        const v = value[key];
        if (v === undefined || typeof v === "function") continue;
        setOwn(out, key, cloneValue(v, strip));
      }
      return out;
    }
    return value;
  }

  function deepClone(value) { return cloneValue(value, false); }
  function stripSensitive(value) { return cloneValue(value, true); }

  // 键排序的规范化 JSON，保证同一数据在任何设备上得到同一字符串（checksum/相等判定用）。
  function stableStringify(value) {
    if (value === null || typeof value !== "object") {
      const s = JSON.stringify(value);
      return s === undefined ? "null" : s;
    }
    if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
    const keys = Object.keys(value).filter(k => value[k] !== undefined && typeof value[k] !== "function").sort();
    return "{" + keys.map(k => JSON.stringify(k) + ":" + stableStringify(value[k])).join(",") + "}";
  }

  /* ================================================================
   * FNV-1a 32 位哈希（非加密，仅检出损坏/随手篡改）
   * 按 UTF-8 字节迭代，中文等多字节字符结果与平台无关。
   * ================================================================ */

  function utf8Bytes(text) {
    const bytes = [];
    const str = String(text);
    for (let i = 0; i < str.length; i++) {
      let code = str.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
          i++;
        }
      }
      if (code < 0x80) bytes.push(code);
      else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
    return bytes;
  }

  function fnv1a(text) {
    let hash = 0x811c9dc5; // FNV offset basis
    for (const byte of utf8Bytes(text)) {
      hash ^= byte;
      hash = Math.imul(hash, 0x01000193); // FNV prime
    }
    return "fnv1a-" + (hash >>> 0).toString(16).padStart(8, "0");
  }

  function computeChecksum(data) {
    return fnv1a(stableStringify(data == null ? null : data));
  }

  /* ================================================================
   * 从 state 提取可同步数据
   * ================================================================ */

  function toMs(now) {
    if (now == null) return Date.now();
    if (now instanceof Date) { const t = now.getTime(); return Number.isFinite(t) ? t : Date.now(); }
    if (typeof now === "number") return Number.isFinite(now) ? now : Date.now();
    const t = Date.parse(String(now));
    return Number.isFinite(t) ? t : Date.now();
  }

  function sanitizeDaily(daily) {
    const out = {};
    if (!isPlainObject(daily)) return out;
    for (const key of Object.keys(daily)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
      const v = daily[key];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[key] = v;
    }
    return out;
  }

  function sanitizeSettings(settings) {
    const out = isPlainObject(settings) ? stripSensitive(settings) : {};
    for (const key of LOCAL_ONLY_SETTING_KEYS) delete out[key];
    // webdavUrl 本身可同步（换设备免重填），但用户若把账号密码写进 URL
    // （https://user:pass@host/… 或 ?token=…），凭据部分绝不能跟着上云。
    if (typeof out.webdavUrl === "string") out.webdavUrl = scrubUrlCredentials(out.webdavUrl).url;
    return out;
  }

  function sanitizeAi(ai) {
    const out = {};
    if (!isPlainObject(ai)) return out;
    if (typeof ai.baseUrl === "string") out.baseUrl = scrubUrlCredentials(ai.baseUrl).url;
    if (typeof ai.model === "string") out.model = ai.model;
    return out; // apiKey 等凭据永不进入同步包，baseUrl 内嵌的凭据同样剔除
  }

  // 灵感收件箱清洗：只保留白名单字段 id/text/createdAt/tag（敏感字段口径不变，
  // 混入的 apiKey 等一律丢弃），空白文本丢弃，text/tag 截断与 glossary-tools 一致；
  // 无 id 的条目保留（合并/展示时由上层补 id），重复 id 原样保留、合并时再消歧。
  function sanitizeInbox(inbox) {
    if (!Array.isArray(inbox)) return [];
    const out = [];
    for (const raw of inbox) {
      const item = typeof raw === "string" ? { text: raw } : raw;
      if (!isPlainObject(item)) continue;
      const text = typeof item.text === "string" ? item.text
        : typeof item.content === "string" ? item.content : "";
      if (!text.trim()) continue;
      const clean = { text: Array.from(text.trim()).slice(0, 2000).join("") };
      if (typeof item.id === "string" && item.id.trim()) clean.id = item.id.trim();
      else if (typeof item.id === "number" && Number.isFinite(item.id)) clean.id = String(item.id);
      const createdAt = Number(item.createdAt);
      if (Number.isFinite(createdAt) && createdAt > 0) clean.createdAt = createdAt;
      if (typeof item.tag === "string" && item.tag.trim())
        clean.tag = Array.from(item.tag.trim()).slice(0, 30).join("");
      // 字段顺序与 glossary-tools normalizeInbox 一致（id 在前），便于 checksum 稳定
      out.push(clean.id != null
        ? { id: clean.id, text: clean.text, ...(clean.createdAt ? { createdAt: clean.createdAt } : {}), ...(clean.tag ? { tag: clean.tag } : {}) }
        : clean);
    }
    return out;
  }

  function extractSyncData(state) {
    const s = isPlainObject(state) ? state : {};
    const novels = Array.isArray(s.novels)
      ? s.novels.filter(isPlainObject).map(n => stripSensitive(n))
      : [];
    return {
      novels,
      daily: sanitizeDaily(s.daily),
      settings: sanitizeSettings(s.settings),
      ai: sanitizeAi(s.ai),
      inbox: sanitizeInbox(s.inbox),
    };
  }

  // 粗算总字数：非回收站章节正文去空白字符数（与 core.wordCount 口径一致）；无章节时看 novel.content。
  function roughTotalWords(novels) {
    let total = 0;
    for (const novel of novels || []) {
      const chapters = Array.isArray(novel.chapters) ? novel.chapters : null;
      if (chapters && chapters.length) {
        for (const c of chapters) {
          if (!c || c.trashed) continue;
          total += String(c.content == null ? "" : c.content).replace(/\s/g, "").length;
        }
      } else if (typeof novel.content === "string") {
        total += novel.content.replace(/\s/g, "").length;
      }
    }
    return total;
  }

  function novelUpdatedAtMap(novels) {
    const map = {};
    for (const novel of novels || []) {
      if (novel && novel.id != null && String(novel.id) !== "") {
        const ts = Number(novel.updatedAt);
        setOwn(map, String(novel.id), Number.isFinite(ts) ? ts : 0);
      }
    }
    return map;
  }

  /* ================================================================
   * 1. buildSyncPayload
   * ================================================================ */

  function buildSyncPayload(state, deviceName, now) {
    const data = extractSyncData(state);
    const exportedAtMs = toMs(now);
    const name = typeof deviceName === "string" && deviceName.trim()
      ? deviceName.trim().slice(0, 64)
      : "未命名设备";
    const meta = {
      format: SYNC_FORMAT,
      version: SYNC_VERSION,
      exportedAt: new Date(exportedAtMs).toISOString(),
      exportedAtMs,
      deviceName: name,
      novelCount: data.novels.length,
      totalWords: roughTotalWords(data.novels),
      novelUpdatedAt: novelUpdatedAtMap(data.novels),
      checksum: computeChecksum(data),
    };
    return { meta, data };
  }

  /* ================================================================
   * 2. parseSyncPayload
   * ================================================================ */

  function parseSyncPayload(jsonText) {
    let parsed;
    if (typeof jsonText === "string") {
      if (!jsonText.trim()) return { ok: false, error: "同步数据为空" };
      try { parsed = JSON.parse(jsonText); }
      catch { return { ok: false, error: "同步数据不是合法的 JSON，可能已损坏" }; }
    } else if (isPlainObject(jsonText)) {
      parsed = jsonText; // 容忍调用方已解析好的对象
    } else {
      return { ok: false, error: "同步数据为空或类型不合法" };
    }

    if (!isPlainObject(parsed) || !isPlainObject(parsed.meta) || !isPlainObject(parsed.data)) {
      return { ok: false, error: "同步数据结构不合法：缺少 meta 或 data" };
    }
    const { meta, data } = parsed;
    if (meta.format != null && meta.format !== SYNC_FORMAT) {
      return { ok: false, error: "不是墨间的同步数据（format 不匹配）" };
    }
    if (meta.version !== SYNC_VERSION) {
      return {
        ok: false,
        error: typeof meta.version === "number" && meta.version > SYNC_VERSION
          ? "同步数据版本过新（v" + meta.version + "），请先升级本设备上的墨间再同步"
          : "同步数据版本不支持（version=" + String(meta.version) + "）",
      };
    }
    if (!Array.isArray(data.novels)) return { ok: false, error: "同步数据结构不合法：data.novels 不是数组" };
    if (data.daily != null && !isPlainObject(data.daily)) return { ok: false, error: "同步数据结构不合法：data.daily 不是对象" };
    if (data.settings != null && !isPlainObject(data.settings)) return { ok: false, error: "同步数据结构不合法：data.settings 不是对象" };
    if (data.inbox != null && !Array.isArray(data.inbox)) return { ok: false, error: "同步数据结构不合法：data.inbox 不是数组" };
    if (typeof meta.checksum !== "string" || !meta.checksum) {
      return { ok: false, error: "同步数据缺少校验和（checksum），无法确认完整性" };
    }
    if (computeChecksum(data) !== meta.checksum) {
      return { ok: false, error: "校验和不匹配：同步数据可能已损坏或被篡改，已拒绝导入" };
    }
    // meta 摘要与 data 重新核对，防止只改 meta 骗过比较判定
    if (meta.novelCount != null && meta.novelCount !== data.novels.length) {
      return { ok: false, error: "同步数据不一致：meta.novelCount 与作品数量对不上" };
    }
    if (meta.totalWords != null && meta.totalWords !== roughTotalWords(data.novels.filter(isPlainObject))) {
      return { ok: false, error: "同步数据不一致：meta.totalWords 与正文对不上" };
    }
    if (meta.novelUpdatedAt != null &&
        stableStringify(meta.novelUpdatedAt) !== stableStringify(novelUpdatedAtMap(data.novels))) {
      return { ok: false, error: "同步数据不一致：meta.novelUpdatedAt 与作品更新时间对不上" };
    }

    // 深拷贝后剔除可能混入的敏感字段（如 apiKey），并据此重算 checksum
    const cleanData = {
      novels: data.novels.filter(isPlainObject).map(n => stripSensitive(n)),
      daily: sanitizeDaily(data.daily),
      settings: sanitizeSettings(data.settings),
      ai: sanitizeAi(data.ai),
      inbox: sanitizeInbox(data.inbox),
    };
    const sanitized = stableStringify(cleanData) !== stableStringify(data);
    const payload = {
      // 清洗可能改变作品集合（如剔除非对象条目），meta 摘要须按清洗后数据重算，
      // 否则清洗过的包重新序列化后再解析会被自己的 meta 核对拒绝。
      meta: {
        ...deepClone(meta),
        novelCount: cleanData.novels.length,
        totalWords: roughTotalWords(cleanData.novels),
        novelUpdatedAt: novelUpdatedAtMap(cleanData.novels),
        checksum: computeChecksum(cleanData),
      },
      data: cleanData,
    };
    if (sanitized) payload.sanitizedSensitiveFields = true;
    return { ok: true, payload };
  }

  /* ================================================================
   * 3. compareSync
   * ================================================================ */

  function metaExportedAtMs(meta) {
    // 注意 Number(null)===0：exportedAtMs 缺失/null 时应为 null（未知），不能读成纪元 0。
    if (meta.exportedAtMs != null && Number.isFinite(Number(meta.exportedAtMs))) {
      return Number(meta.exportedAtMs);
    }
    const parsed = Date.parse(meta.exportedAt || "");
    return Number.isFinite(parsed) ? parsed : null;
  }

  // 把 meta / 同步包 / parse 结果 / 本地 state 统一成可比较的摘要。
  function summarize(input) {
    if (!isPlainObject(input)) return null;
    if (input.ok === true && isPlainObject(input.payload)) input = input.payload;
    if (isPlainObject(input.meta) && isPlainObject(input.data)) {
      return {
        checksum: typeof input.meta.checksum === "string" ? input.meta.checksum : computeChecksum(input.data),
        exportedAtMs: metaExportedAtMs(input.meta),
        novelUpdatedAt: isPlainObject(input.meta.novelUpdatedAt)
          ? { ...input.meta.novelUpdatedAt }
          : novelUpdatedAtMap(input.data.novels),
        deviceName: input.meta.deviceName || null,
      };
    }
    if (Array.isArray(input.novels)) { // 本地 state
      const data = extractSyncData(input);
      return {
        checksum: computeChecksum(data),
        exportedAtMs: null,
        novelUpdatedAt: novelUpdatedAtMap(data.novels),
        deviceName: null,
      };
    }
    if (isPlainObject(input.novelUpdatedAt) || typeof input.checksum === "string") { // 裸 meta
      return {
        checksum: typeof input.checksum === "string" ? input.checksum : null,
        exportedAtMs: metaExportedAtMs(input),
        novelUpdatedAt: isPlainObject(input.novelUpdatedAt) ? { ...input.novelUpdatedAt } : {},
        deviceName: input.deviceName || null,
      };
    }
    return null;
  }

  function compareSync(localMeta, remotePayload) {
    const local = summarize(localMeta);
    const remote = summarize(remotePayload);
    const details = {
      localAhead: [], remoteAhead: [], onlyLocal: [], onlyRemote: [],
      checksumSame: false,
      localExportedAtMs: local ? local.exportedAtMs : null,
      remoteExportedAtMs: remote ? remote.exportedAtMs : null,
      remoteDeviceName: remote ? remote.deviceName : null,
    };
    const result = (status, action, suggestion) =>
      ({ status, action, suggestion, message: suggestion, details });

    if (!remote) return result("conflict", "manual-merge", "远端同步数据无法识别，请确认数据完整后再同步。");
    if (!local) return result("remote-newer", "pull", "本机还没有同步记录，建议拉取远端数据。");

    if (local.checksum && remote.checksum && local.checksum === remote.checksum) {
      details.checksumSame = true;
      return result("same", "none", "两边数据一致，无需同步。");
    }

    const localMap = local.novelUpdatedAt || {};
    const remoteMap = remote.novelUpdatedAt || {};
    const ids = new Set([...Object.keys(localMap), ...Object.keys(remoteMap)]);
    for (const id of ids) {
      const inLocal = Object.prototype.hasOwnProperty.call(localMap, id);
      const inRemote = Object.prototype.hasOwnProperty.call(remoteMap, id);
      if (inLocal && !inRemote) { details.onlyLocal.push(id); details.localAhead.push(id); }
      else if (!inLocal && inRemote) { details.onlyRemote.push(id); details.remoteAhead.push(id); }
      else if (Number(localMap[id]) > Number(remoteMap[id])) details.localAhead.push(id);
      else if (Number(remoteMap[id]) > Number(localMap[id])) details.remoteAhead.push(id);
    }

    const remoteFrom = remote.deviceName ? "（来自「" + remote.deviceName + "」）" : "";
    if (details.localAhead.length && details.remoteAhead.length) {
      return result("conflict", "manual-merge",
        "两边都有更新的作品（本地领先 " + details.localAhead.length + " 部，远端领先 " +
        details.remoteAhead.length + " 部" + remoteFrom + "），直接覆盖会丢稿，建议用「保留两份」合并。");
    }
    if (details.remoteAhead.length) {
      return result("remote-newer", "pull",
        "远端有更新的作品" + remoteFrom + "，建议拉取远端数据合并到本机。");
    }
    if (details.localAhead.length) {
      return result("local-newer", "push",
        "本机作品比远端新，建议把本机数据推送到远端。");
    }
    // 作品更新时间集合相同但 checksum 不同：差异在 daily/settings 等处，按导出时间判定
    if (local.exportedAtMs != null && remote.exportedAtMs != null && local.exportedAtMs !== remote.exportedAtMs) {
      return remote.exportedAtMs > local.exportedAtMs
        ? result("remote-newer", "pull", "作品更新时间相同，但远端导出更晚" + remoteFrom + "，建议拉取远端数据。")
        : result("local-newer", "push", "作品更新时间相同，但本机导出更晚，建议把本机数据推送到远端。");
    }
    return result("conflict", "manual-merge",
      "两边作品更新时间相同但内容不一致，无法自动判定新旧，建议用「保留两份」合并后人工核对。");
  }

  /* ================================================================
   * 4. mergeStates
   * ================================================================ */

  function remoteDataOf(remotePayload) {
    if (!isPlainObject(remotePayload)) return null;
    if (remotePayload.ok === true && isPlainObject(remotePayload.payload)) remotePayload = remotePayload.payload;
    if (isPlainObject(remotePayload.data)) return remotePayload.data;
    if (Array.isArray(remotePayload.novels)) return remotePayload; // 直接传了 data
    return null;
  }

  function mergeStates(localState, remotePayload, strategy, options) {
    let strat = strategy;
    let opts = isPlainObject(options) ? options : {};
    if (isPlainObject(strategy)) { opts = strategy; strat = strategy.strategy; }
    if (strat == null) strat = "newer-wins";
    if (strat !== "newer-wins" && strat !== "keep-both") {
      throw new RangeError("mergeStates: 未知合并策略 " + String(strat) + "（应为 newer-wins 或 keep-both）");
    }
    const idFactory = typeof opts.idFactory === "function" ? opts.idFactory : null;

    const local = isPlainObject(localState) ? localState : {};
    const state = deepClone(local); // 保留 activeNovelId/conversations/ai.apiKey 等本地字段
    if (!Array.isArray(state.novels)) state.novels = [];
    if (!isPlainObject(state.daily)) state.daily = {};
    if (!isPlainObject(state.settings)) state.settings = {};

    const remoteData = remoteDataOf(remotePayload) || {};
    const remoteNovels = Array.isArray(remoteData.novels)
      ? remoteData.novels.filter(isPlainObject).map(n => stripSensitive(n))
      : [];

    const report = {
      strategy: strat, added: 0, updated: 0, kept: 0, conflicts: 0,
      addedIds: [], updatedIds: [], keptIds: [], conflictIds: [],
    };

    const localIndexById = new Map();
    state.novels.forEach((novel, i) => {
      if (novel && novel.id != null && String(novel.id) !== "" && !localIndexById.has(String(novel.id))) {
        localIndexById.set(String(novel.id), i);
      }
    });
    const usedIds = new Set(localIndexById.keys());
    const seenRemoteIds = new Set();

    function freshCopyId(sourceNovel) {
      let candidate = idFactory ? idFactory(deepClone(sourceNovel)) : null;
      if (candidate == null || String(candidate) === "") {
        candidate = String(sourceNovel.id) + "-sync-copy";
      }
      candidate = String(candidate);
      if (!usedIds.has(candidate)) { usedIds.add(candidate); return candidate; }
      let n = 2;
      while (usedIds.has(candidate + "-" + n)) n++;
      const unique = candidate + "-" + n;
      usedIds.add(unique);
      return unique;
    }

    // keep-both 幂等：已有内容相同（仅 id/书名不同）的同步副本时不再重复复制
    function alreadyHasCopy(remoteNovel) {
      const target = { ...remoteNovel };
      delete target.id; delete target.title;
      const targetStr = stableStringify(target);
      return state.novels.some(novel => {
        if (!novel || String(novel.id) === String(remoteNovel.id)) return false;
        const copy = { ...novel };
        delete copy.id; delete copy.title;
        return stableStringify(copy) === targetStr;
      });
    }

    for (const remoteNovel of remoteNovels) {
      const id = remoteNovel.id != null && String(remoteNovel.id) !== "" ? String(remoteNovel.id) : null;
      if (id === null && state.novels.some(n => stableStringify(n) === stableStringify(remoteNovel))) {
        // 无 id 作品无法按 id 对齐：内容完全相同视为同一部，避免重复下载合并时无限复制
        report.kept++;
        continue;
      }
      if (id === null || !localIndexById.has(id)) {
        // 远端独有：直接加入（无 id 的也保留原样加入）
        state.novels.push(deepClone(remoteNovel));
        if (id !== null) { usedIds.add(id); localIndexById.set(id, state.novels.length - 1); }
        report.added++;
        if (id !== null) report.addedIds.push(id);
        continue;
      }
      seenRemoteIds.add(id);
      const idx = localIndexById.get(id);
      const localNovel = state.novels[idx];
      if (stableStringify(localNovel) === stableStringify(remoteNovel)) {
        report.kept++; report.keptIds.push(id);
        continue;
      }
      const localTs = Number(localNovel.updatedAt) || 0;
      const remoteTs = Number(remoteNovel.updatedAt) || 0;

      if (strat === "keep-both") {
        // 同 id 内容不同即视为冲突：本地原样保留，远端另存副本，绝不覆盖
        report.kept++; report.keptIds.push(id);
        report.conflicts++; report.conflictIds.push(id);
        if (alreadyHasCopy(remoteNovel)) continue;
        const copy = deepClone(remoteNovel);
        copy.id = freshCopyId(remoteNovel);
        const baseTitle = typeof remoteNovel.title === "string" && remoteNovel.title.trim()
          ? remoteNovel.title : "未命名";
        copy.title = baseTitle + "（同步副本）";
        state.novels.push(copy);
        localIndexById.set(String(copy.id), state.novels.length - 1);
        report.added++; report.addedIds.push(String(copy.id));
        continue;
      }

      // newer-wins
      if (remoteTs > localTs) {
        state.novels[idx] = deepClone(remoteNovel);
        report.updated++; report.updatedIds.push(id);
      } else {
        report.kept++; report.keptIds.push(id);
        if (remoteTs === localTs) { // 同一时刻内容却不同：保留本地并报冲突，提示人工核对
          report.conflicts++; report.conflictIds.push(id);
        }
      }
    }
    // 本地独有作品：原样保留（删除不传播，见文件头说明）
    for (const novel of state.novels) {
      if (!novel || novel.id == null || String(novel.id) === "") continue;
      const id = String(novel.id);
      if (localIndexById.get(id) != null && !seenRemoteIds.has(id) &&
          !report.addedIds.includes(id) && !report.keptIds.includes(id)) {
        // 只统计合并前就存在的本地独有作品；新加入的已在 added 里计过
        const wasLocal = (Array.isArray(local.novels) ? local.novels : [])
          .some(n => n && String(n.id) === id);
        if (wasLocal) { report.kept++; report.keptIds.push(id); }
      }
    }

    // daily：按日期取 max（两边都记过同一天时取写得多的那个数）
    const remoteDaily = sanitizeDaily(remoteData.daily);
    for (const key of Object.keys(remoteDaily)) {
      const localVal = typeof state.daily[key] === "number" && Number.isFinite(state.daily[key])
        ? state.daily[key] : 0;
      state.daily[key] = Math.max(localVal, remoteDaily[key]);
    }

    // settings：本地优先，本地缺失的键才取远端（本机字段不被远端覆盖）
    const remoteSettings = sanitizeSettings(remoteData.settings);
    state.settings = { ...remoteSettings, ...state.settings };

    // ai：本地优先且保留本地 apiKey；本地为空的 baseUrl/model 才用远端的非敏感值补
    const remoteAi = sanitizeAi(remoteData.ai);
    if (Object.keys(remoteAi).length || isPlainObject(state.ai)) {
      const ai = isPlainObject(state.ai) ? state.ai : {};
      state.ai = {
        ...ai,
        baseUrl: ai.baseUrl || remoteAi.baseUrl || "",
        model: ai.model || remoteAi.model || "",
      };
    }

    // inbox：按 id 并集合并（全局收件箱不分书）。同 id 同文视为同一条去重；
    // 同 id 异文保留两条、远端条目 id 加后缀；无 id 条目按文本+时间去重后加入。
    // 与作品一致没有墓碑：某台设备删掉的速记不会传播删除，合并后可能回来。
    const localInbox = sanitizeInbox(state.inbox);
    const mergedInbox = localInbox.slice();
    const inboxById = new Map();
    mergedInbox.forEach(item => {
      if (item.id != null && !inboxById.has(item.id)) inboxById.set(item.id, item);
    });
    const usedInboxIds = new Set(inboxById.keys());
    for (const remoteItem of sanitizeInbox(remoteData.inbox)) {
      if (remoteItem.id != null && inboxById.has(remoteItem.id)) {
        if (inboxById.get(remoteItem.id).text === remoteItem.text) continue; // 同一条
        let n = 2;
        while (usedInboxIds.has(remoteItem.id + "-" + n)) n++;
        const copy = { ...remoteItem, id: remoteItem.id + "-" + n };
        usedInboxIds.add(copy.id);
        mergedInbox.push(copy);
        continue;
      }
      if (remoteItem.id == null &&
          mergedInbox.some(item => item.text === remoteItem.text &&
            (item.createdAt || 0) === (remoteItem.createdAt || 0))) continue;
      if (remoteItem.id != null) { usedInboxIds.add(remoteItem.id); inboxById.set(remoteItem.id, remoteItem); }
      mergedInbox.push(remoteItem);
    }
    // 存储顺序旧→新（无时间的排最前、同刻保持合并前顺序，稳定排序）
    state.inbox = mergedInbox
      .map((item, index) => ({ item, index }))
      .sort((a, b) => (a.item.createdAt || 0) - (b.item.createdAt || 0) || a.index - b.index)
      .map(row => row.item);
    report.inboxCount = state.inbox.length;

    return { state, report };
  }

  /* ================================================================
   * 5. webdavRequestPlan（只组装请求描述，不发请求、不含密码）
   * ================================================================ */

  function normalizeWebdavUrl(config) {
    const rawUrl = typeof config.url === "string" ? config.url.trim() : "";
    if (!rawUrl) throw new TypeError("webdavRequestPlan: config.url 不能为空");
    let url;
    try { url = new URL(rawUrl); }
    catch { throw new TypeError("webdavRequestPlan: config.url 不是合法 URL：" + rawUrl); }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new TypeError("webdavRequestPlan: 只支持 http/https 的 WebDAV 地址");
    }
    // filename 只取最后一段：它表示目录下的单个同步文件，
    // 不允许用 ../ 或子路径逃逸到配置目录之外（PUT 写到别处）。
    let filename = (typeof config.filename === "string" && config.filename.trim())
      ? config.filename.trim().split(/[\\/]/).filter(Boolean).pop() : DEFAULT_FILENAME;
    if (!filename || filename === "." || filename === "..") filename = DEFAULT_FILENAME;
    let path = typeof config.path === "string" && config.path.trim()
      ? config.path.trim()
      : url.pathname;
    // 路径规范化：折叠重复斜杠、去掉尾部斜杠；已指向 .json 文件则不再追加文件名
    path = ("/" + path.replace(/^\/+/, "")).replace(/\/{2,}/g, "/").replace(/\/+$/, "");
    if (!/\.json$/i.test(path)) path = (path === "" ? "" : path) + "/" + filename;
    // 逐段编码（中文/空格文件名），已编码的 %XX 不重复编码
    url.pathname = path.split("/").map(seg => {
      try { return encodeURIComponent(decodeURIComponent(seg)); }
      catch { return encodeURIComponent(seg); }
    }).join("/");
    url.hash = "";
    // URL 内嵌凭据（user:pass@ / ?token=…）绝不进请求计划：认证只走 Authorization 头，
    // 计划对象可能被日志/界面展示，内嵌密码会随之泄漏。
    const scrubbed = scrubUrlCredentials(url.toString());
    return { url: new URL(scrubbed.url), scrubbedCredentials: scrubbed.scrubbed };
  }

  // 组装 PUT body：同步包形状的 payload 先经 parseSyncPayload 校验+清洗
  // （剔除混入的凭据并重算 checksum），保证上传到服务器的文件下载端一定能解析；
  // 校验不过的同步包直接抛错，宁可不上传也不能覆盖远端好文件。
  // 非同步包对象（如误传的原始 state）退化为剔除敏感字段后序列化，与旧行为一致。
  function syncRequestBody(payload) {
    let obj = payload;
    if (typeof payload === "string") {
      try { obj = JSON.parse(payload); }
      catch {
        throw new TypeError("webdavRequestPlan: payload 字符串不是合法 JSON，拒绝原样上传");
      }
    }
    if (isPlainObject(obj) && isPlainObject(obj.meta) && isPlainObject(obj.data)) {
      const parsed = parseSyncPayload(obj);
      if (!parsed.ok) {
        throw new TypeError("webdavRequestPlan: payload 不是可上传的同步包（" + parsed.error + "）");
      }
      const { meta, data } = parsed.payload;
      return JSON.stringify({ meta, data });
    }
    return JSON.stringify(stripSensitive(obj));
  }

  function webdavRequestPlan(config, payload) {
    const cfg = isPlainObject(config) ? config : {};
    const { url, scrubbedCredentials } = normalizeWebdavUrl(cfg);
    const username = typeof cfg.username === "string" ? cfg.username.trim() : "";

    const notes = [
      "本函数只组装请求描述，不发网络请求；请由调用方用 fetch 等方式真正发送。",
      "密码不在本描述中，也不要把密码明文存进 localStorage 或同步文件；" +
        "发送前由调用方在内存中注入 Authorization 头（Basic base64(用户名:密码)）。",
    ];
    if (scrubbedCredentials) {
      notes.push("地址中内嵌的账号密码/令牌已被剔除：请把用户名填到用户名栏、密码只经 Authorization 头发送，不要写进地址。");
    }
    if (url.protocol === "http:") {
      notes.push("当前是 http 明文地址，稿件与凭据会明文传输，强烈建议改用 https 的 WebDAV 服务。");
    }
    if (!username) notes.push("未提供用户名：若服务器需要登录，请在 config.username 中填写（密码仍由调用方注入）。");

    const auth = username ? {
      type: "basic",
      username,
      header: "Authorization",
      placeholder: "Basic <base64(" + username + ":<密码>)>",
      note: "占位说明：调用方发送前把真实密码拼入并注入该头；密码不要明文落盘。",
    } : null;

    // body 组装前校验+清洗，防止调用方误传含 apiKey 的同步包/state/JSON 字符串
    let body = null;
    if (payload != null) body = syncRequestBody(payload);

    const put = {
      method: "PUT",
      url: url.toString(),
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-Mojian-Sync-Version": String(SYNC_VERSION),
      },
      body,
      auth,
      notes,
    };
    const get = {
      method: "GET",
      url: url.toString(),
      headers: {
        "Accept": "application/json",
        "X-Mojian-Sync-Version": String(SYNC_VERSION),
      },
      auth,
      notes,
    };

    const method = typeof cfg.method === "string" ? cfg.method.trim().toUpperCase() : "";
    if (method === "PUT") return put;
    if (method === "GET") return get;
    if (method) throw new RangeError("webdavRequestPlan: 不支持的 method " + method + "（应为 PUT 或 GET）");
    return { put, get, url: url.toString(), auth, notes };
  }

  return {
    SYNC_FORMAT,
    SYNC_VERSION,
    buildSyncPayload,
    parseSyncPayload,
    compareSync,
    mergeStates,
    webdavRequestPlan,
    fnv1a,
    computeChecksum,
    stableStringify,
    stripSensitive,
  };
});
