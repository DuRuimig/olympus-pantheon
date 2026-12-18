#ifndef GUARD_HTTP_TX_H
#define GUARD_HTTP_TX_H

#include "guard_schema.h"
#include <sys/types.h>

#define EX_OK_CODE 0
#define EX_DATAERR_CODE 65
#define EX_STALE_SYNTH_CODE 72
#define EX_STATE_LOCKED_CODE 73
#define EX_TEMPFAIL_CODE 75
#define EX_KQUEUE_FAIL_CODE 123

typedef struct {
    const char *root_dir;
    const char *mihomo_bin;
    const char *netsetup_bin;
    uid_t expected_owner;
    uid_t caller_uid;
    port_layout_t ports;
    int put_timeout_ms;
    int respawn_step_us; // default 300000 (300ms); overridable only in CANDIDATE_TEST_MODE
    const char *crash_stage; // CANDIDATE_TEST_MODE only: "DURING_APPLYING" | "BEFORE_RENAME" | "AFTER_RENAME"
} guard_ctx_t;

int verify_path_chain_strict(const char *full_path, uid_t expected_owner);
int verify_runtime_root_chain(const guard_ctx_t *ctx, char *eb, size_t ec);
int write_kernel_gen_for_pid(const guard_ctx_t *ctx, pid_t pid);
int write_guard_gen_for_pid(const guard_ctx_t *ctx, pid_t pid);
void purge_stale_test_sandboxes(const guard_ctx_t *ctx);
void handle_detached_crash_giveup(const guard_ctx_t *ctx);
int read_fd_verified(int fd, uid_t allowed_uid1, uid_t allowed_uid2, int require_0600, size_t max_bytes, char **out_buf, size_t *out_len, char *eb, size_t ec);

int cmd_preflight(const guard_ctx_t *ctx, int cand_fd, const char *expect_sha256);
int cmd_commit(
    const guard_ctx_t *ctx,
    int cand_fd,
    const char *base_digest,
    const char *expect_sha256,
    int synth_epoch,
    const char *mode,
    int sentinel_fd
);
int cmd_rollback(const guard_ctx_t *ctx, const char *tx_id);
int cmd_recover(const guard_ctx_t *ctx);
int cmd_ctl(const guard_ctx_t *ctx, const char *verb, const char *arg1, const char *arg2);

#endif
