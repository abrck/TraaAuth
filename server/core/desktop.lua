local digest = require("digest")
local desktop = {}

local media = {
    html = "text/html; charset=utf-8",
    webmanifest = "application/manifest+json",
    png = "image/png",
    css = "text/css; charset=utf-8",
    js = "text/javascript; charset=utf-8",
    svg = "image/svg+xml",
    woff2 = "font/woff2",
}

local function read_file(path)
    local file = io.open("ui/dist/" .. path, "rb")
    if not file then
        return nil
    end
    local contents = file:read("*a")
    file:close()
    return contents
end

local function serve(request)
    local path = request.path:sub(2)
    local check = path == "ui-version"
    if path == "" or check then
        path = "index.html"
    elseif path ~= 'manifest.webmanifest' and path ~= 'icon-192.png' and path ~= 'icon-512.png'
        and not path:match("^assets/[%w_%-%.]+$") then
        return { status = 404 }
    end
    local content_type = media[path:match("%.([%w]+)$")]
    local body = content_type and read_file(path)
    if not body then
        return { status = 404 }
    end
    if check then
        body = digest.sha256_hex(body)
        content_type = "text/plain"
    end
    return {
        status = 200,
        headers = {
            ["content-type"] = content_type,
            ["x-traaauth-ui"] = "1",
            ["cache-control"] = "no-store",
            ["content-security-policy"] = "default-src 'self'; script-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; object-src 'none'; frame-src 'none'; base-uri 'none'",
        },
        body = body,
    }
end

function desktop.register(listener)
    listener:route({ method = "GET", path = "/" }, serve)
    for _, path in ipairs({ '/ui-version', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png' }) do
        listener:route({ method = 'GET', path = path }, serve)
    end
    listener:route({ method = "GET", path = "/assets/:filename" }, serve)
end

return desktop
