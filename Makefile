CARGO = cd client && cargo
CLANG_FORMAT ?= clang-format

.PHONY: fmt clippy typos lua-lint c-format lint test build msrv deny shear

fmt:
	$(CARGO) fmt --all -- --check

clippy:
	$(CARGO) clippy --locked --all-targets --all-features -- --deny warnings

typos:
	typos

lua-lint:
	luacheck server sdk/lua
	stylua --check server sdk/lua

c-format:
	find sdk/c -type f \( -name '*.c' -o -name '*.h' \) -print0 | xargs -0 $(CLANG_FORMAT) --dry-run --Werror

lint: fmt clippy typos lua-lint c-format

test:
	$(CARGO) test --release --locked

build:
	$(CARGO) build --release --locked

msrv:
	$(CARGO) check --locked --all-targets

deny:
	$(CARGO) deny check

shear:
	$(CARGO) shear --locked
