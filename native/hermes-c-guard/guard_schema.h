#ifndef GUARD_SCHEMA_H
#define GUARD_SCHEMA_H

#include "cjson_strict.h"
#include <stddef.h>

#define SECRET_PLACEHOLDER "__GUARD_INJECTED_SECRET__"
#define MAX_CANDIDATE_SIZE 262144

typedef struct {
    int mixed_port;
    int ctrl_port;
    int probe_ports[5]; // us, jp, tw, hk, us2
} port_layout_t;

typedef struct {
    jval_t *rebuilt_public_obj;
    char *canonical_public_json;
    size_t canonical_public_len;
    char sanitized_sha256[65];
    char rules_digest_sha256[65];
} verified_cfg_t;

void default_port_layout(port_layout_t *pl);
void free_verified_cfg(verified_cfg_t *vc);

// Rebuilds & validates candidate JSON strictly from constructive allowlist,
// reads trusted_exits_obj loaded by guard from root-owned runtime/trusted-exits.json (NEVER from caller CLI!),
// enforces terminal exit identity, zero total shadowing, and exact anti-ban first-match channels.
int guard_rebuild_and_verify(
    const char *raw_json,
    size_t raw_len,
    const jval_t *trusted_exits_obj,
    const port_layout_t *ports,
    verified_cfg_t *out,
    char *err_buf,
    size_t err_cap
);

int compute_rules_digest_from_config_arr(const jval_t *rules_arr, char out_hex[65], char *err_buf, size_t err_cap);
int compute_rules_digest_from_live_api_arr(const jval_t *live_rules_arr, char out_hex[65], char *err_buf, size_t err_cap);
int check_rules_only_invariants(const jval_t *pre_obj, const jval_t *post_obj, char *err_buf, size_t err_cap);

#endif
