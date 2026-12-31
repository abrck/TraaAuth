-- 声明式动作生命周期钩子（保存即试装并热生效，无需修改核心业务模块）。
-- 执行顺序（洋葱模型，全程与主操作共享同一事务，任意环节 reject 或异常均原子回滚）：
--   before["*"] -> before[action] -> 主操作 -> after[action] -> after["*"]
--
-- 可用作用域：public / manage；可用阶段：before / after。
-- 动作键支持 "*"（通配）或具体动作名（如 login / register / issue），值可为单个函数或最多 16 个函数的数组。
--   before(ctx)         可校验/修改 ctx.input（或返回新 table 替换），或调用 ctx.reject(4xx, "原因") 拦截
--   after(ctx, result)  可执行联动写入、修改 result（或返回新 table 替换），或调用 ctx.reject(4xx, "原因") 回滚
--
-- 示例：
-- public = {
--     before = {
--         login = function(ctx)
--             if ctx.var("MAINTENANCE") == "1" then
--                 ctx.reject(403, "系统维护中，请稍后再试")
--             end
--         end,
--     },
--     after = {
--         login = function(ctx, result)
--             result.notice = ctx.var("LOGIN_NOTICE")
--         end,
--     },
-- }

return {
    public = {
        before = {},
        after = {},
    },
    manage = {
        before = {},
        after = {},
    },
}
