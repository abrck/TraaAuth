stds.tarantool = {
    read_globals = {
        utf8 = { other_fields = true },
        table = { fields = { copy = {} } },
        string = { fields = { hex = {}, fromhex = {} } },
    },
}
std = "luajit+tarantool"

globals = { "box", "_TARANTOOL", "tonumber64" }

exclude_files = {
    "**/.rocks/**",
    "**/.git/**",
}
