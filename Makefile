NPM = cd client && npm
CLANG_FORMAT ?= clang-format

.PHONY: typecheck typos lua-lint c-format lint test build dev

typecheck:
	$(NPM) run typecheck

typos:
	typos

lua-lint:
	luacheck server sdk/lua
	stylua --check server sdk/lua

c-format:
	find sdk/c -type f \( -name '*.c' -o -name '*.h' \) -print0 | xargs -0 $(CLANG_FORMAT) --dry-run --Werror

lint: typecheck typos lua-lint c-format

test:
	$(NPM) test

build:
	$(NPM) run build

dev:
	$(NPM) run dev
