CARGO = cd client && cargo
CLANG_FORMAT ?= clang-format

.PHONY: fmt clippy typos lua-lint c-format lint test build recipes msrv deny shear

fmt:
	$(CARGO) fmt --all -- --check

clippy:
	$(CARGO) clippy --locked --all-targets --all-features -- --deny warnings
	$(CARGO) clippy --locked -p traaauth-recipes --all-targets --all-features -- --deny warnings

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

recipes:
	$(CARGO) test --release --locked -p traaauth-recipes

msrv:
	$(CARGO) check --locked --all-targets
	$(CARGO) check --locked --all-targets -p traaauth-recipes

deny:
	$(CARGO) deny check

shear:
	$(CARGO) shear --locked
