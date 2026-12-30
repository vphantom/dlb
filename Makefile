# SETUP NOTES:
#
# - Pi doesn't handle content filtering gracefully, so we might have to use
#   Google/OpenAI instead of Anthropic with Pi, as of 2026-12-13:
#   - Gemini 4 Neon
#   - GPT 6.3 Astra or 6.2 Sol
#
# TODO:
#
# - Finish and test Rust setup

RUST_ROOT = /usr/local
RUST_ENV = RUSTUP_HOME=$(RUST_ROOT)/rustup CARGO_HOME=$(RUST_ROOT)/cargo

DLB := $(shell command -v dlb 2>/dev/null)
BRIEF = $(if $(DLB),$(DLB) --run --)

SCRIPTS = spi tests/spi-test.sh

# The installed Pi, whose type declarations pi-extensions/ is checked against.
# The helper in spi only needs the Node types that come with it.
# tsc comes from `npm install -g typescript`.
PI_ROOT = $(shell npm root -g 2>/dev/null)/@earendil-works/pi-coding-agent
TSC = tsc

# Where check-spi extracts the TypeScript helper, for tests/tsconfig.json.
SPI_HELPER = tests/.spi-helper.ts

define format
@echo "$(1)"
@out=$$($(1)) || rc=$$?; \
	[ -z "$$out" ] || printf '%s\n\n' "The formatter modified these files, re-read them before editing:" "$$out"; \
	exit $${rc:-0}
endef

help:
	@echo "Available targets:"
	@echo
	@echo "  check-pi      Test Pi extensions"
	@echo "  check-spi     Format, lint and test spi sandbox"
	@echo "  check-dlb     Format, lint and test dlb"
	@echo
	@echo "  build-dlb     Compile dlb in release profile"
	@echo
	@echo "  node-install  Install Node from NodeSource"
	@echo "  rust-install  Install Rust suite using RustUp"

check-pi:
	@ln -sfn $(PI_ROOT) pi-extensions/.pi-install
	@$(TSC) -p pi-extensions; rc=$$?; rm -f pi-extensions/.pi-install; exit $$rc
	$(BRIEF) node --test 'pi-extensions/**/*.test.ts'

check-spi:
	$(call format,shfmt -i 0 -ci -l -w $(SCRIPTS))
	shellcheck $(SCRIPTS)
	@sed -n "/^	cat <<'SPI_TS'$$/,/^SPI_TS$$/{ /^	cat <<'SPI_TS'$$/d; /^SPI_TS$$/d; p; }" spi > $(SPI_HELPER)
	@test -s $(SPI_HELPER) || { rm -f $(SPI_HELPER); echo "Failed to extract SPI_TS from spi" >&2; exit 1; }
	@$(TSC) -p tests --typeRoots $(PI_ROOT)/node_modules/@types; rc=$$?; rm -f $(SPI_HELPER); exit $$rc
	./tests/spi-test.sh

check-dlb:
	$(call format,cargo fmt -- -l)
	$(BRIEF) cargo clippy --all-targets -- -D warnings
	$(BRIEF) cargo test --quiet

build-dlb:
	@$(BRIEF) cargo build --release --target x86_64-unknown-linux-musl

# NOTE: No version checks, just get NodeJS LTS / tsc / Pi / Rust stable if missing.
# NOTE: Does not update after initial installation, for now.

node-install:
	@. /etc/os-release && [ "$$ID" = debian ] && [ "$${VERSION_ID%%.*}" -ge 12 ] 2>/dev/null || \
		{ echo "Debian 12 (bookworm) or later is required" >&2; exit 1; }
	sudo apt-get update
	sudo apt-get install -y curl ca-certificates git bubblewrap
	@test -x /usr/bin/node || { \
		tmp=$$(mktemp) && \
		curl --proto '=https' --tlsv1.2 -fsSL --connect-timeout 15 -o "$$tmp" https://deb.nodesource.com/setup_26.x && \
		sudo -E bash "$$tmp" && \
		sudo apt-get install -y --no-install-recommends --allow-downgrades nodejs; \
		rc=$$?; rm -f "$$tmp"; exit $$rc; }
	@command -v tsc >/dev/null || sudo npm install -g typescript@7.0
	@command -v pi >/dev/null || sudo npm install -g --ignore-scripts @earendil-works/pi-coding-agent

rust-install:
	@. /etc/os-release && [ "$$ID" = debian ] && [ "$${VERSION_ID%%.*}" -ge 12 ] 2>/dev/null || \
		{ echo "Debian 12 (bookworm) or later is required" >&2; exit 1; }
	sudo apt-get update
	sudo apt-get install -y build-essential musl-tools curl ca-certificates git bubblewrap
	@test -x $(RUST_ROOT)/cargo/bin/rustup || { \
		tmp=$$(mktemp) && \
		curl --proto '=https' --tlsv1.2 -fsSL --connect-timeout 15 -o "$$tmp" https://sh.rustup.rs && \
		sudo env $(RUST_ENV) sh "$$tmp" -y --no-modify-path --profile minimal; \
		rc=$$?; rm -f "$$tmp"; exit $$rc; }
	sudo env $(RUST_ENV) $(RUST_ROOT)/cargo/bin/rustup component add rustfmt clippy
	sudo env $(RUST_ENV) $(RUST_ROOT)/cargo/bin/rustup target add x86_64-unknown-linux-musl
	printf 'export RUSTUP_HOME=%s/rustup\nexport PATH=%s/cargo/bin:$$PATH\n' $(RUST_ROOT) $(RUST_ROOT) | sudo tee /etc/profile.d/rust.sh >/dev/null
	@echo "Log in again, or run: . /etc/profile.d/rust.sh"

.PHONY: help check-pi check-spi check-dlb build-dlb node-install rust-install
