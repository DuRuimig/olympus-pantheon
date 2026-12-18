# OLYMPUS · II HERMES v16.2 — Pure C11 Privileged Transaction Broker Makefile
# Zero external dependencies; compiles strictly with -std=c11 -O2 -Wall -Wextra -Werror.

CC ?= cc
ALLOWED_UID ?= $(shell id -u)
CFLAGS ?= -std=c11 -O2 -Wall -Wextra -Werror
BUILD_DIR ?= ./build
INSTALL_ROOT ?= /Library/Application Support/Olympus/hermes

SRCS := hermes_tun_guard_main.c guard_http_tx.c guard_schema.c cjson_strict.c
HDRS := guard_http_tx.h guard_schema.h cjson_strict.h

.PHONY: all test-bin check clean install

all: $(BUILD_DIR)/hermes-tun-guard

$(BUILD_DIR)/hermes-tun-guard: $(SRCS) $(HDRS)
	@mkdir -p "$(BUILD_DIR)"
	$(CC) $(CFLAGS) -DALLOWED_UID=$(ALLOWED_UID) $(SRCS) -o "$@"

test-bin: $(BUILD_DIR)/hermes-tun-guard-test

$(BUILD_DIR)/hermes-tun-guard-test: $(SRCS) $(HDRS)
	@mkdir -p "$(BUILD_DIR)"
	$(CC) $(CFLAGS) -DALLOWED_UID=$(ALLOWED_UID) -DCANDIDATE_TEST_MODE=1 $(SRCS) -o "$@"

check:
	$(CC) $(CFLAGS) -DALLOWED_UID=$(ALLOWED_UID) -fsyntax-only $(SRCS)
	@$(MAKE) --no-print-directory all test-bin

# Manual privileged installation for macOS users who provide their own Mihomo binary.
# Example: sudo make ALLOWED_UID=$(stat -f '%u' /dev/console) install
install: all
	@if [ "$$(id -u)" -ne 0 ]; then \
		echo "Error: 'make install' requires root privileges to set root:wheel 04755 ownership." >&2; \
		exit 1; \
	fi
	install -d -o root -g wheel -m 0755 "$(INSTALL_ROOT)" "$(INSTALL_ROOT)/bin"
	install -d -o root -g wheel -m 0700 "$(INSTALL_ROOT)/runtime"
	install -o root -g wheel -m 04755 "$(BUILD_DIR)/hermes-tun-guard" "$(INSTALL_ROOT)/hermes-tun-guard"

clean:
	rm -rf "$(BUILD_DIR)"
