// [pujok-dsh] 重启闸门：自动化测试/无头环境里可以要求"只决策、不执行"。
//
// 为什么要这个开关：恢复链路（settle → 延迟恢复 → apply → 重启）在真实机器上会
// 结束/重开宿主进程；测试夹具用真实 Electron 运行时，Windows 的 helper 又按映像名
// 结束进程（tasklist IMAGENAME），会误伤同一台机器上正在使用的客户端。
// 打开 PUJOK_RESTART_PLAN_ONLY=1 后，所有重启入口只返回"本该做什么"，不 spawn、
// 不重命名 app.asar、不杀进程；磁盘状态与不再重启的判定仍照常记录。

export function restartPlanOnly(env = process.env) {
  const v = String(env.PUJOK_RESTART_PLAN_ONLY || "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

export function planOnlyResult(action, extra = {}) {
  return { restarting: false, planOnly: true, plannedAction: action, ...extra };
}
