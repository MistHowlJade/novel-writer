"use strict";
/*
 * 墨间 · 新手引导（onboarding-tools）
 * 浏览器中挂到 window.MojianOnboardingTools；Node 中通过 module.exports 导出（供 tests/ 使用）。
 * 纯逻辑、零依赖，不依赖 DOM / localStorage / 网络：只负责「该不该弹引导」的判定
 * 与三步引导文案。读/写 localStorage、渲染卡片、按钮接线由 app.js 负责。
 *
 * API：
 *   ONBOARDING_SEEN_KEY                              -> localStorage 键名（看过引导后由 app.js 写入）
 *   ONBOARDING_STEPS                                 -> 三步文案 [{ id, title, body, actionLabel }, ...]（冻结，只读）
 *   shouldShowOnboarding({ novelCount, seenFlag })   -> boolean
 *        仅当书架为空（novelCount 为 0）且没看过引导时才 true；
 *        有书、看过、或 novelCount 不是合法数字时一律 false（宁可不弹，不打扰）。
 *        seenFlag 直接传 localStorage.getItem(ONBOARDING_SEEN_KEY) 的结果即可：
 *        null / "" / "0" / "false" 视为没看过，其余真值视为看过。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MojianOnboardingTools = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : null, function () {

  const ONBOARDING_SEEN_KEY = "mojian-onboarding-seen";

  const ONBOARDING_STEPS = Object.freeze([
    Object.freeze({
      id: "create",
      title: "第一步：建一本书",
      body: "点「新建作品」填个书名就能开写；没想好写什么，可以点「AI 构思一本书」让 AI 先给几个方向；手头已经有稿子，点「导入已有小说」把 TXT 导进来，会自动按章节切分。",
      actionLabel: "新建第一本书",
    }),
    Object.freeze({
      id: "write",
      title: "第二步：写一章，自动保存",
      body: "打开书后在中间的编辑区直接打字，稿件会自动保存在当前浏览器，不用手动存。左栏是章节列表，写完一章点「新建章节」接着写；记得偶尔导出 JSON 备份，换设备时再导入。",
      actionLabel: "开始写第一章",
    }),
    Object.freeze({
      id: "assist",
      title: "第三步：AI 助手与设定卡在哪",
      body: "写作台右侧就是工具栏：「AI 助手」页签能续写、扩写、润色（没配接口时也能复制提示词去任意 AI 工具）；「设定卡」页签记人物、世界观和大纲，AI 生成时会自动参考这些设定。",
      actionLabel: "知道了，开始写",
    }),
  ]);

  function isSeen(seenFlag) {
    if (seenFlag === true) return true;
    if (typeof seenFlag === "string") {
      const v = seenFlag.trim().toLowerCase();
      return v !== "" && v !== "0" && v !== "false" && v !== "no";
    }
    return !!seenFlag;
  }

  function shouldShowOnboarding(input) {
    const opts = input && typeof input === "object" ? input : {};
    const count = Number(opts.novelCount);
    if (!Number.isFinite(count) || count !== 0) return false;
    return !isSeen(opts.seenFlag);
  }

  return {
    ONBOARDING_SEEN_KEY,
    ONBOARDING_STEPS,
    shouldShowOnboarding,
  };
});
