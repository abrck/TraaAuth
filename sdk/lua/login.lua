-- 从源码或 SDK 包根目录运行。仅限本机服务或已转发的私有授权端口。
local fiber = require("fiber")
local sdk = require("sdk.lua.traaauth")

local function fail(reason)
    io.stderr:write(reason, "\n")
    os.exit(1)
end

local device = os.getenv("TRAAUTH_DEVICE_ID")
if not device or not device:find("%S") or #device > 128 then
    fail("请为本设备设置稳定的 TRAAUTH_DEVICE_ID（1–128 字节）。")
end
local created, client = pcall(sdk.new, os.getenv("TRAAUTH_APP_ID"), {
    host = "127.0.0.1",
    port = 8081,
    public_key = os.getenv("TRAAUTH_PUBLIC_KEY"),
})
if not created then
    fail("请核对 TRAAUTH_APP_ID 和 TRAAUTH_PUBLIC_KEY。")
end
client.on("update", function()
    print("已收到版本通知。")
end)

-- 在建立连接前读取一行，避免等待键盘输入阻塞自动验证。
local card = io.read("*l")
if not card or card == "" then
    fail("请从标准输入提供一张测试卡密。")
end
local ok, reason = client.login(card, device)
if not ok then
    fail(reason)
end
print("已登录，12 秒后自动退出。")
fiber.sleep(12)
if not client.authorized() then
    fail("授权已结束，请核对会话和连接。")
end
ok, reason = client.logout()
if not ok then
    fail(reason)
end
print("已退出。")
os.exit(0)
