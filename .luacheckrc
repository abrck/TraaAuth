stds.tarantool = {
    read_globals = {
        box = { other_fields = true },
        utf8 = { other_fields = true },
        table = { fields = { copy = {} } },
        string = {
            fields = {
                hex = {},
                fromhex = {},
                startswith = {},
                endswith = {},
                strip = {},
            },
        },
    },
}
std = "luajit+tarantool"

exclude_files = {
    "**/.rocks/**",
}
