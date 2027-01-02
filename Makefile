NPM = cd client && npm
CLANG_FORMAT ?= clang-format

.PHONY: typecheck typos lua-lint c-format check-repo lint test build build-web dev compose-up compose-down

typecheck:
	$(NPM) run typecheck

typos:
	typos

lua-lint:
	luacheck server
	stylua --check server

c-format:
	find sdk/c -type f \( -name '*.c' -o -name '*.h' \) -print0 | xargs -0 $(CLANG_FORMAT) --dry-run --Werror

check-repo:
	python3 scripts/check_repo.py

lint: typecheck typos lua-lint c-format check-repo

test:
	$(NPM) test

build:
	$(NPM) run build

build-web:
	$(NPM) run build:web

dev:
	$(NPM) run dev

compose-up:
	docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build

compose-down:
	docker compose down
