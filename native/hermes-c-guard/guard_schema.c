#include "guard_schema.h"

#include <ctype.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

void default_port_layout(port_layout_t *pl) {
    pl->mixed_port = 17897;
    pl->ctrl_port = 17891;
    pl->probe_ports[0] = 17901; // us
    pl->probe_ports[1] = 17902; // jp
    pl->probe_ports[2] = 17903; // tw
    pl->probe_ports[3] = 17904; // hk
    pl->probe_ports[4] = 17905; // us2
}

void free_verified_cfg(verified_cfg_t *vc) {
    if (!vc) return;
    jfree(vc->rebuilt_public_obj);
    free(vc->canonical_public_json);
    memset(vc, 0, sizeof(*vc));
}

static int serr(char *buf, size_t cap, const char *stage, const char *code, const char *fmt, ...) {
    if (buf && cap > 0) {
        char msg[384];
        va_list ap;
        va_start(ap, fmt);
        vsnprintf(msg, sizeof(msg), fmt, ap);
        va_end(ap);
        snprintf(buf, cap, "[ERR_STAGE=%s][ERR_CODE=%s] %s", stage, code, msg);
    }
    return -1;
}

static int str_in_list(const char *s, const char *const *list) {
    if (!s) return 0;
    for (size_t i = 0; list[i]; i++) {
        if (strcmp(s, list[i]) == 0) return 1;
    }
    return 0;
}

static int is_valid_en_iface(const char *s) {
    if (!s || s[0] != 'e' || s[1] != 'n' || !isdigit((unsigned char)s[2])) return 0;
    if (s[3] == '\0') return 1;
    if (isdigit((unsigned char)s[3]) && s[4] == '\0') return 1;
    return 0;
}

static int assert_obj_keys(const jval_t *obj, const char *const *allowed, const char *ctx, char *eb, size_t ec) {
    if (!obj || obj->type != J_OBJ) return serr(eb, ec, "SCHEMA", "NOT_OBJECT", "%s must be object", ctx);
    for (size_t i = 0; i < obj->obj.len; i++) {
        if (!str_in_list(obj->obj.entries[i].key, allowed)) {
            return serr(eb, ec, "SCHEMA", "UNKNOWN_KEY", "forbidden key '%s' in %s", obj->obj.entries[i].key, ctx);
        }
    }
    return 0;
}

static void ascii_lower_copy(const char *src, char *dst, size_t cap) {
    size_t i = 0;
    for (; src && src[i] && i + 1 < cap; i++) dst[i] = (char)tolower((unsigned char)src[i]);
    dst[i] = '\0';
}

static int parse_ipv4_u32(const char *s, uint32_t *out_ip) {
    int a, b, c, d;
    char tail;
    if (sscanf(s, "%d.%d.%d.%d%c", &a, &b, &c, &d, &tail) != 4) return 0;
    if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) return 0;
    *out_ip = ((uint32_t)a << 24) | ((uint32_t)b << 16) | ((uint32_t)c << 8) | (uint32_t)d;
    return 1;
}

static int is_private_ipv4(uint32_t ip, int allow_test_loopback_proxy) {
    uint8_t a = (ip >> 24) & 0xFF;
    uint8_t b = (ip >> 16) & 0xFF;
    if (a == 127 && allow_test_loopback_proxy) return 0;
    if (a == 0 || a == 10 || a == 127) return 1;
    if (a == 100 && b >= 64 && b <= 127) return 1;
    if (a == 169 && b == 254) return 1;
    if (a == 172 && b >= 16 && b <= 31) return 1;
    if (a == 192 && b == 168) return 1;
    if (a == 198 && (b == 18 || b == 19)) return 1;
    if (a >= 224) return 1;
    return 0;
}

static int validate_server_host(const char *srv, int allow_test_loopback, char *eb, size_t ec) {
    if (!srv) return serr(eb, ec, "SSRF", "INVALID_SERVER", "missing server");
    size_t len = strlen(srv);
    if (len < 3 || len > 253) return serr(eb, ec, "SSRF", "INVALID_SERVER", "server length out of range");
    if (strchr(srv, ':') || srv[0] == '[') return serr(eb, ec, "SSRF", "IPV6_LITERAL_FORBIDDEN", "IPv6 server literal forbidden");

    uint32_t ip = 0;
    if (parse_ipv4_u32(srv, &ip)) {
        if (is_private_ipv4(ip, allow_test_loopback)) {
            return serr(eb, ec, "SSRF", "PRIVATE_SERVER", "private/loopback server IP '%s' forbidden", srv);
        }
        return 0;
    }

    char low[256];
    ascii_lower_copy(srv, low, sizeof(low));
    if (strcmp(low, "localhost") == 0) return serr(eb, ec, "SSRF", "PRIVATE_SERVER", "localhost forbidden");
    const char *bad_suf[] = { ".local", ".lan", ".localhost", ".internal", ".home", ".arpa", NULL };
    for (int i = 0; bad_suf[i]; i++) {
        size_t sl = strlen(bad_suf[i]);
        if (len >= sl && strcmp(low + len - sl, bad_suf[i]) == 0) {
            return serr(eb, ec, "SSRF", "RESERVED_DOMAIN", "reserved suffix '%s' forbidden", srv);
        }
    }
    int saw_dot = 0;
    for (size_t i = 0; i < len; i++) {
        char c = low[i];
        if (c == '.') {
            if (i == 0 || i + 1 == len || low[i - 1] == '.') return serr(eb, ec, "SSRF", "INVALID_HOSTNAME", "malformed hostname");
            saw_dot = 1;
        } else if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-')) {
            return serr(eb, ec, "SSRF", "INVALID_HOSTNAME", "illegal char in hostname");
        }
    }
    if (!saw_dot) return serr(eb, ec, "SSRF", "INVALID_HOSTNAME", "single-label hostname forbidden");
    return 0;
}

static int copy_opt_str(const jval_t *src, jval_t *dst, const char *k, size_t max_len, char *eb, size_t ec) {
    jval_t *v = jobj_get(src, k);
    if (!v) return 0;
    if (v->type != J_STR || strlen(v->str_v) > max_len) {
        return serr(eb, ec, "SCHEMA", "TYPE_MISMATCH", "field '%s' must be string <= %zu", k, max_len);
    }
    jobj_put(dst, k, jnew_str(v->str_v));
    return 0;
}

static int copy_opt_bool(const jval_t *src, jval_t *dst, const char *k, char *eb, size_t ec) {
    jval_t *v = jobj_get(src, k);
    if (!v) return 0;
    if (v->type != J_BOOL) return serr(eb, ec, "SCHEMA", "TYPE_MISMATCH", "field '%s' must be boolean", k);
    jobj_put(dst, k, jnew_bool(v->bool_v));
    return 0;
}

static int copy_opt_int(const jval_t *src, jval_t *dst, const char *k, int64_t lo, int64_t hi, char *eb, size_t ec) {
    jval_t *v = jobj_get(src, k);
    if (!v) return 0;
    if (v->type != J_INT || v->int_v < lo || v->int_v > hi) {
        return serr(eb, ec, "SCHEMA", "RANGE_ERROR", "field '%s' out of range [%lld,%lld]", k, (long long)lo, (long long)hi);
    }
    jobj_put(dst, k, jnew_int(v->int_v));
    return 0;
}

static jval_t *rebuild_single_proxy(const jval_t *p, size_t idx, int allow_test_loopback, char *eb, size_t ec) {
    char ctx[64];
    snprintf(ctx, sizeof(ctx), "proxies[%zu]", idx);
    if (!p || p->type != J_OBJ) { serr(eb, ec, "SCHEMA", "NOT_OBJECT", "%s not object", ctx); return NULL; }
    jval_t *tval = jobj_get(p, "type");
    if (!tval || tval->type != J_STR) { serr(eb, ec, "SCHEMA", "MISSING_TYPE", "%s missing type", ctx); return NULL; }
    const char *type = tval->str_v;

    static const char *const k_vless[] = { "name","type","server","port","udp","dialer-proxy","interface-name","uuid","tls","skip-cert-verify","network","servername","flow","encryption","client-fingerprint","reality-opts","ws-opts","grpc-opts", NULL };
    static const char *const k_hy2[] = { "name","type","server","port","udp","dialer-proxy","ports","password","up","down","obfs","obfs-password","sni","skip-cert-verify","alpn","udp-mtu","client-fingerprint","initial-stream-receive-window","max-stream-receive-window","initial-connection-receive-window","max-connection-receive-window", NULL };
    static const char *const k_ss[] = { "name","type","server","port","udp","dialer-proxy","cipher","password", NULL };
    static const char *const k_trojan[] = { "name","type","server","port","udp","dialer-proxy","password","sni","skip-cert-verify","network","client-fingerprint","ws-opts","grpc-opts","alpn", NULL };
    static const char *const k_vmess[] = { "name","type","server","port","udp","dialer-proxy","uuid","alterId","cipher","tls","skip-cert-verify","servername","network","client-fingerprint","ws-opts","grpc-opts", NULL };
    static const char *const k_socks_http[] = { "name","type","server","port","udp","dialer-proxy","username","password","tls","skip-cert-verify", NULL };

    const char *const *allowed = NULL;
    if (strcmp(type, "vless") == 0) allowed = k_vless;
    else if (strcmp(type, "hysteria2") == 0) allowed = k_hy2;
    else if (strcmp(type, "ss") == 0) allowed = k_ss;
    else if (strcmp(type, "trojan") == 0) allowed = k_trojan;
    else if (strcmp(type, "vmess") == 0) allowed = k_vmess;
    else if (strcmp(type, "socks5") == 0 || strcmp(type, "http") == 0) allowed = k_socks_http;
    else { serr(eb, ec, "SCHEMA", "UNSUPPORTED_PROXY_TYPE", "unsupported proxy type '%s'", type); return NULL; }

    if (assert_obj_keys(p, allowed, ctx, eb, ec) != 0) return NULL;

    jval_t *nval = jobj_get(p, "name");
    jval_t *sval = jobj_get(p, "server");
    jval_t *pval = jobj_get(p, "port");
    if (!nval || nval->type != J_STR || strlen(nval->str_v) < 1 || strlen(nval->str_v) > 64 || strpbrk(nval->str_v, "\r\n,")) {
        serr(eb, ec, "SCHEMA", "INVALID_PROXY_NAME", "bad name in %s", ctx); return NULL;
    }
    if (!sval || sval->type != J_STR || validate_server_host(sval->str_v, allow_test_loopback, eb, ec) != 0) return NULL;
    if (!pval || pval->type != J_INT || pval->int_v < 1 || pval->int_v > 65535) {
        serr(eb, ec, "SCHEMA", "INVALID_PORT", "bad port in %s", ctx); return NULL;
    }

    jval_t *out = jnew_obj();
    jobj_put(out, "name", jnew_str(nval->str_v));
    jobj_put(out, "type", jnew_str(type));
    jobj_put(out, "server", jnew_str(sval->str_v));
    jobj_put(out, "port", jnew_int(pval->int_v));

    if (copy_opt_bool(p, out, "udp", eb, ec) != 0) { jfree(out); return NULL; }

    static const char *const k_transits[] = { "🇺🇲 美国中转", "🇯🇵 日本中转", "🇭🇰 香港中转", NULL };
    jval_t *dp = jobj_get(p, "dialer-proxy");
    if (dp) {
        if (dp->type != J_STR || !str_in_list(dp->str_v, k_transits)) {
            serr(eb, ec, "SCHEMA", "INVALID_DIALER_PROXY", "dialer-proxy must target transit group");
            jfree(out); return NULL;
        }
        jobj_put(out, "dialer-proxy", jnew_str(dp->str_v));
    }

    if (strcmp(type, "vless") == 0) {
        const jval_t *iface = jobj_get(p, "interface-name");
        if (iface) {
            if (iface->type != J_STR || !is_valid_en_iface(iface->str_v) || dp) {
                serr(eb, ec, "SCHEMA", "INVALID_INTERFACE", "direct vless interface-name must match ^en[0-9]{1,2}$ without dialer-proxy");
                jfree(out); return NULL;
            }
            jobj_put(out, "interface-name", jnew_str(iface->str_v));
        }
        if (copy_opt_str(p, out, "uuid", 64, eb, ec) || !jobj_get(out, "uuid") ||
            copy_opt_bool(p, out, "tls", eb, ec) ||
            copy_opt_bool(p, out, "skip-cert-verify", eb, ec) ||
            copy_opt_str(p, out, "network", 16, eb, ec) ||
            copy_opt_str(p, out, "servername", 253, eb, ec) ||
            copy_opt_str(p, out, "flow", 32, eb, ec) ||
            copy_opt_str(p, out, "encryption", 64, eb, ec) ||
            copy_opt_str(p, out, "client-fingerprint", 32, eb, ec)) {
            if (eb[0] == '\0') serr(eb, ec, "SCHEMA", "MISSING_UUID", "vless missing uuid");
            jfree(out); return NULL;
        }
        jval_t *ro = jobj_get(p, "reality-opts");
        if (ro) {
            static const char *const kro[] = { "public-key", "short-id", NULL };
            if (assert_obj_keys(ro, kro, "reality-opts", eb, ec) != 0) { jfree(out); return NULL; }
            jval_t *pk = jobj_get(ro, "public-key");
            if (!pk || pk->type != J_STR) { serr(eb, ec, "SCHEMA", "INVALID_REALITY", "missing public-key"); jfree(out); return NULL; }
            jval_t *nro = jnew_obj();
            jobj_put(nro, "public-key", jnew_str(pk->str_v));
            if (copy_opt_str(ro, nro, "short-id", 32, eb, ec) != 0) { jfree(nro); jfree(out); return NULL; }
            jobj_put(out, "reality-opts", nro);
        }
    } else if (strcmp(type, "hysteria2") == 0) {
        if (copy_opt_str(p, out, "password", 256, eb, ec) || !jobj_get(out, "password") ||
            copy_opt_str(p, out, "ports", 64, eb, ec) ||
            copy_opt_str(p, out, "up", 32, eb, ec) ||
            copy_opt_str(p, out, "down", 32, eb, ec) ||
            copy_opt_str(p, out, "obfs", 32, eb, ec) ||
            copy_opt_str(p, out, "obfs-password", 256, eb, ec) ||
            copy_opt_str(p, out, "sni", 253, eb, ec) ||
            copy_opt_bool(p, out, "skip-cert-verify", eb, ec) ||
            copy_opt_str(p, out, "client-fingerprint", 32, eb, ec) ||
            copy_opt_int(p, out, "udp-mtu", 500, 9000, eb, ec) ||
            copy_opt_int(p, out, "initial-stream-receive-window", 1024, 536870912, eb, ec) ||
            copy_opt_int(p, out, "max-stream-receive-window", 1024, 1073741824, eb, ec) ||
            copy_opt_int(p, out, "initial-connection-receive-window", 1024, 536870912, eb, ec) ||
            copy_opt_int(p, out, "max-connection-receive-window", 1024, 1073741824, eb, ec)) {
            if (eb[0] == '\0') serr(eb, ec, "SCHEMA", "MISSING_PASSWORD", "hysteria2 missing password");
            jfree(out); return NULL;
        }
        jval_t *alpn = jobj_get(p, "alpn");
        if (alpn) {
            if (alpn->type != J_ARR || alpn->arr.len > 4) { serr(eb, ec, "SCHEMA", "INVALID_ALPN", "bad alpn"); jfree(out); return NULL; }
            jval_t *na = jnew_arr();
            for (size_t k = 0; k < alpn->arr.len; k++) {
                if (alpn->arr.items[k]->type != J_STR) { jfree(na); jfree(out); serr(eb, ec, "SCHEMA", "INVALID_ALPN", "alpn item not str"); return NULL; }
                jarr_push(na, jnew_str(alpn->arr.items[k]->str_v));
            }
            jobj_put(out, "alpn", na);
        }
    } else if (strcmp(type, "ss") == 0) {
        if (copy_opt_str(p, out, "cipher", 64, eb, ec) || copy_opt_str(p, out, "password", 256, eb, ec) ||
            !jobj_get(out, "cipher") || !jobj_get(out, "password")) {
            if (eb[0] == '\0') serr(eb, ec, "SCHEMA", "MISSING_SS_CRED", "ss requires cipher & password");
            jfree(out); return NULL;
        }
    } else if (strcmp(type, "trojan") == 0) {
        if (copy_opt_str(p, out, "password", 256, eb, ec) || copy_opt_str(p, out, "sni", 253, eb, ec) ||
            copy_opt_bool(p, out, "skip-cert-verify", eb, ec) || copy_opt_str(p, out, "network", 16, eb, ec) ||
            copy_opt_str(p, out, "client-fingerprint", 32, eb, ec)) { jfree(out); return NULL; }
    } else if (strcmp(type, "vmess") == 0) {
        if (copy_opt_str(p, out, "uuid", 64, eb, ec) || copy_opt_int(p, out, "alterId", 0, 64, eb, ec) ||
            copy_opt_str(p, out, "cipher", 64, eb, ec) || copy_opt_bool(p, out, "tls", eb, ec) ||
            copy_opt_bool(p, out, "skip-cert-verify", eb, ec) || copy_opt_str(p, out, "servername", 253, eb, ec) ||
            copy_opt_str(p, out, "network", 16, eb, ec) || copy_opt_str(p, out, "client-fingerprint", 32, eb, ec)) { jfree(out); return NULL; }
    } else {
        if (copy_opt_str(p, out, "username", 128, eb, ec) || copy_opt_str(p, out, "password", 256, eb, ec) ||
            copy_opt_bool(p, out, "tls", eb, ec) || copy_opt_bool(p, out, "skip-cert-verify", eb, ec)) { jfree(out); return NULL; }
    }

    jval_t *ws = jobj_get(p, "ws-opts");
    if (ws) {
        static const char *const kws[] = { "path", "headers", NULL };
        if (assert_obj_keys(ws, kws, "ws-opts", eb, ec) != 0) { jfree(out); return NULL; }
        jval_t *nws = jnew_obj();
        if (copy_opt_str(ws, nws, "path", 256, eb, ec) != 0) { jfree(nws); jfree(out); return NULL; }
        jval_t *hdr = jobj_get(ws, "headers");
        if (hdr) {
            static const char *const kh[] = { "Host", NULL };
            if (assert_obj_keys(hdr, kh, "ws-opts.headers", eb, ec) != 0) { jfree(nws); jfree(out); return NULL; }
            jval_t *nh = jnew_obj();
            if (copy_opt_str(hdr, nh, "Host", 253, eb, ec) != 0) { jfree(nh); jfree(nws); jfree(out); return NULL; }
            jobj_put(nws, "headers", nh);
        }
        jobj_put(out, "ws-opts", nws);
    }
    jval_t *gr = jobj_get(p, "grpc-opts");
    if (gr) {
        static const char *const kgr[] = { "grpc-service-name", NULL };
        if (assert_obj_keys(gr, kgr, "grpc-opts", eb, ec) != 0) { jfree(out); return NULL; }
        jval_t *ngr = jnew_obj();
        if (copy_opt_str(gr, ngr, "grpc-service-name", 128, eb, ec) != 0) { jfree(ngr); jfree(out); return NULL; }
        jobj_put(out, "grpc-opts", ngr);
    }
    return out;
}

static const jval_t *find_named_in_arr(const jval_t *arr, const char *name) {
    if (!arr || arr->type != J_ARR) return NULL;
    for (size_t i = 0; i < arr->arr.len; i++) {
        jval_t *n = jobj_get(arr->arr.items[i], "name");
        if (n && n->type == J_STR && strcmp(n->str_v, name) == 0) return arr->arr.items[i];
    }
    return NULL;
}

static int collect_group_leaves(const jval_t *groups, const char *gname, int depth, jval_t *out_leaves, char *eb, size_t ec) {
    if (depth > 8) return serr(eb, ec, "GRAPH", "CYCLE_DETECTED", "group cycle at '%s'", gname);
    const jval_t *g = find_named_in_arr(groups, gname);
    if (!g) {
        jarr_push(out_leaves, jnew_str(gname));
        return 0;
    }
    jval_t *pxs = jobj_get(g, "proxies");
    for (size_t i = 0; i < pxs->arr.len; i++) {
        const char *m = pxs->arr.items[i]->str_v;
        if (find_named_in_arr(groups, m)) {
            if (collect_group_leaves(groups, m, depth + 1, out_leaves, eb, ec) != 0) return -1;
        } else {
            jarr_push(out_leaves, jnew_str(m));
        }
    }
    return 0;
}

static int ipv4_cidr_range(const char *cidr, uint32_t *lo, uint32_t *hi) {
    char ip_part[32];
    const char *slash = strchr(cidr, '/');
    if (!slash) return 0;
    size_t iplen = (size_t)(slash - cidr);
    if (iplen >= sizeof(ip_part)) return 0;
    memcpy(ip_part, cidr, iplen);
    ip_part[iplen] = '\0';
    int bits = atoi(slash + 1);
    if (bits < 0 || bits > 32) return 0;
    uint32_t ip = 0;
    if (!parse_ipv4_u32(ip_part, &ip)) return 0;
    uint32_t mask = (bits == 0) ? 0 : (~0U << (32 - bits));
    *lo = ip & mask;
    *hi = (*lo) | (~mask);
    return 1;
}

static int dom_matches_suffix(const char *host_low, const char *suf_low) {
    size_t hl = strlen(host_low), sl = strlen(suf_low);
    if (hl == sl) return strcmp(host_low, suf_low) == 0;
    if (hl > sl && host_low[hl - sl - 1] == '.' && strcmp(host_low + hl - sl, suf_low) == 0) return 1;
    return 0;
}

static const char *simulate_first_match_host_or_ip(const jval_t *rules_arr, const char *host, const char *ip_str) {
    char hlow[256] = {0};
    if (host) ascii_lower_copy(host, hlow, sizeof(hlow));
    uint32_t qip = 0;
    int has_ip = (ip_str && parse_ipv4_u32(ip_str, &qip));

    for (size_t i = 0; i < rules_arr->arr.len; i++) {
        const char *r = rules_arr->arr.items[i]->str_v;
        if (strncmp(r, "AND,", 4) == 0) continue;
        if (strncmp(r, "MATCH,", 6) == 0) return r + 6;
        char buf[512];
        snprintf(buf, sizeof(buf), "%s", r);
        char *c1 = strchr(buf, ',');
        if (!c1) continue;
        *c1 = '\0';
        char *pat = c1 + 1;
        char *c2 = strchr(pat, ',');
        if (!c2) continue;
        *c2 = '\0';
        char *target = c2 + 1;
        char *c3 = strchr(target, ',');
        if (c3) *c3 = '\0';

        char plow[256];
        ascii_lower_copy(pat, plow, sizeof(plow));
        if (hlow[0] && strcmp(buf, "DOMAIN") == 0 && strcmp(hlow, plow) == 0) return rules_arr->arr.items[i]->str_v;
        if (hlow[0] && strcmp(buf, "DOMAIN-SUFFIX") == 0 && dom_matches_suffix(hlow, plow)) return rules_arr->arr.items[i]->str_v;
        if (hlow[0] && strcmp(buf, "DOMAIN-KEYWORD") == 0 && strstr(hlow, plow) != NULL) return rules_arr->arr.items[i]->str_v;
        if (has_ip && strcmp(buf, "IP-CIDR") == 0) {
            uint32_t lo = 0, hi = 0;
            if (ipv4_cidr_range(pat, &lo, &hi) && qip >= lo && qip <= hi) return rules_arr->arr.items[i]->str_v;
        }
    }
    return NULL;
}

static int rule_target_equals(const char *matched_rule, const char *expected_target) {
    if (!matched_rule) return 0;
    if (strncmp(matched_rule, "CH-", 3) == 0 || strcmp(matched_rule, "DIRECT") == 0 || strcmp(matched_rule, "REJECT") == 0) {
        return strcmp(matched_rule, expected_target) == 0;
    }
    char buf[512];
    snprintf(buf, sizeof(buf), "%s", matched_rule);
    char *c1 = strchr(buf, ',');
    if (!c1) return 0;
    char *c2 = strchr(c1 + 1, ',');
    if (!c2) return 0;
    char *t = c2 + 1;
    char *c3 = strchr(t, ',');
    if (c3) *c3 = '\0';
    return strcmp(t, expected_target) == 0;
}

int compute_rules_digest_from_config_arr(const jval_t *rules_arr, char out_hex[65], char *eb, size_t ec) {
    if (!rules_arr || rules_arr->type != J_ARR) return serr(eb, ec, "RULES", "NOT_ARRAY", "rules not array");
    jval_t *tuples = jnew_arr();
    for (size_t i = 0; i < rules_arr->arr.len; i++) {
        const char *r = rules_arr->arr.items[i]->str_v;
        jval_t *tup = jnew_arr();
        jarr_push(tup, jnew_int((int64_t)i));
        if (strncmp(r, "AND,", 4) == 0) {
            const char *dp = strstr(r, "DST-PORT,");
            char port_s[32] = {0};
            if (dp) {
                dp += 9;
                size_t k = 0;
                while (dp[k] && dp[k] != ')' && k + 1 < sizeof(port_s)) { port_s[k] = dp[k]; k++; }
            }
            char norm[96];
            snprintf(norm, sizeof(norm), "((NETWORK,udp),(DST-PORT,%s))", port_s);
            jarr_push(tup, jnew_str("AND"));
            jarr_push(tup, jnew_str(norm));
            jarr_push(tup, jnew_str("REJECT"));
        } else if (strncmp(r, "MATCH,", 6) == 0) {
            jarr_push(tup, jnew_str("MATCH"));
            jarr_push(tup, jnew_str(""));
            jarr_push(tup, jnew_str(r + 6));
        } else {
            char buf[512];
            snprintf(buf, sizeof(buf), "%s", r);
            char *c1 = strchr(buf, ',');
            char *c2 = c1 ? strchr(c1 + 1, ',') : NULL;
            if (!c1 || !c2) { jfree(tup); jfree(tuples); return serr(eb, ec, "RULES", "MALFORMED_RULE", "bad rule '%s'", r); }
            *c1 = '\0'; *c2 = '\0';
            char *pat = c1 + 1;
            char *tgt = c2 + 1;
            char *c3 = strchr(tgt, ',');
            if (c3) *c3 = '\0';
            jarr_push(tup, jnew_str(buf));
            if (strncmp(buf, "PROCESS-", 8) == 0) {
                jarr_push(tup, jnew_str(pat));
            } else {
                char low[384];
                ascii_lower_copy(pat, low, sizeof(low));
                jarr_push(tup, jnew_str(low));
            }
            jarr_push(tup, jnew_str(tgt));
        }
        jarr_push(tuples, tup);
    }
    size_t slen = 0;
    char *s = jstringify(tuples, 0, &slen);
    sha256_hex(s, slen, out_hex);
    free(s);
    jfree(tuples);
    return 0;
}

int compute_rules_digest_from_live_api_arr(const jval_t *live_rules_arr, char out_hex[65], char *eb, size_t ec) {
    if (!live_rules_arr || live_rules_arr->type != J_ARR) return serr(eb, ec, "READBACK", "NO_LIVE_RULES", "live rules missing");
    jval_t *tuples = jnew_arr();
    for (size_t i = 0; i < live_rules_arr->arr.len; i++) {
        const jval_t *it = live_rules_arr->arr.items[i];
        jval_t *idxv = jobj_get(it, "index");
        if (idxv && idxv->type == J_INT && idxv->int_v != (int64_t)i) {
            jfree(tuples);
            return serr(eb, ec, "READBACK", "RULE_INDEX_GAP", "live rule index %lld != %zu", (long long)idxv->int_v, i);
        }
        jval_t *extra = jobj_get(it, "extra");
        jval_t *dis = extra ? jobj_get(extra, "disabled") : NULL;
        if (dis && dis->type == J_BOOL && dis->bool_v) {
            jfree(tuples);
            return serr(eb, ec, "READBACK", "RULE_DISABLED", "live rule %zu disabled", i);
        }
        const char *rt = jobj_get(it, "type") ? jobj_get(it, "type")->str_v : "";
        const char *pl = jobj_get(it, "payload") ? jobj_get(it, "payload")->str_v : "";
        const char *px = jobj_get(it, "proxy") ? jobj_get(it, "proxy")->str_v : "";

        const char *nt = rt;
        if (strcmp(rt, "Domain") == 0) nt = "DOMAIN";
        else if (strcmp(rt, "DomainSuffix") == 0) nt = "DOMAIN-SUFFIX";
        else if (strcmp(rt, "DomainKeyword") == 0) nt = "DOMAIN-KEYWORD";
        else if (strcmp(rt, "IPCIDR") == 0) nt = strchr(pl, ':') ? "IP-CIDR6" : "IP-CIDR";
        else if (strcmp(rt, "IPCIDR6") == 0) nt = "IP-CIDR6";
        else if (strcmp(rt, "GeoSite") == 0) nt = "GEOSITE";
        else if (strcmp(rt, "GeoIP") == 0) nt = "GEOIP";
        else if (strcmp(rt, "ProcessPath") == 0) nt = "PROCESS-PATH";
        else if (strcmp(rt, "ProcessPathRegex") == 0) nt = "PROCESS-PATH-REGEX";
        else if (strcmp(rt, "Process") == 0) nt = "PROCESS-NAME";
        else if (strcmp(rt, "Match") == 0) nt = "MATCH";
        else if (strcasecmp(rt, "AND") == 0) nt = "AND";

        jval_t *tup = jnew_arr();
        jarr_push(tup, jnew_int((int64_t)i));
        jarr_push(tup, jnew_str(nt));
        if (strcmp(nt, "AND") == 0) {
            const char *dp = strcasestr(pl, "DstPort,");
            if (!dp) dp = strcasestr(pl, "DST-PORT,");
            char port_s[32] = {0};
            if (dp) {
                dp += 8;
                size_t k = 0;
                while (dp[k] && dp[k] != ')' && k + 1 < sizeof(port_s)) { port_s[k] = dp[k]; k++; }
            }
            char norm[96];
            snprintf(norm, sizeof(norm), "((NETWORK,udp),(DST-PORT,%s))", port_s);
            jarr_push(tup, jnew_str(norm));
        } else if (strcmp(nt, "MATCH") == 0) {
            jarr_push(tup, jnew_str(""));
        } else if (strncmp(nt, "PROCESS-", 8) == 0) {
            jarr_push(tup, jnew_str(pl));
        } else {
            char low[384];
            ascii_lower_copy(pl, low, sizeof(low));
            jarr_push(tup, jnew_str(low));
        }
        jarr_push(tup, jnew_str(px));
        jarr_push(tuples, tup);
    }
    size_t slen = 0;
    char *s = jstringify(tuples, 0, &slen);
    sha256_hex(s, slen, out_hex);
    free(s);
    jfree(tuples);
    return 0;
}

static char *serialize_rules_only_invariant_skeleton(const jval_t *cfg) {
    jval_t *c = jclone(cfg);
    for (size_t i = 0; i < c->obj.len; i++) {
        if (strcmp(c->obj.entries[i].key, "rules") == 0 || strcmp(c->obj.entries[i].key, "secret") == 0) {
            jfree(c->obj.entries[i].val);
            c->obj.entries[i].val = jnew_null();
        }
    }
    jval_t *dns = jobj_get(c, "dns");
    if (dns && dns->type == J_OBJ) {
        for (size_t i = 0; i < dns->obj.len; i++) {
            if (strcmp(dns->obj.entries[i].key, "fake-ip-filter") == 0) {
                jfree(dns->obj.entries[i].val);
                dns->obj.entries[i].val = jnew_null();
            }
        }
    }
    jval_t *snf = jobj_get(c, "sniffer");
    if (snf && snf->type == J_OBJ) {
        for (size_t i = 0; i < snf->obj.len; i++) {
            if (strcmp(snf->obj.entries[i].key, "skip-domain") == 0) {
                jfree(snf->obj.entries[i].val);
                snf->obj.entries[i].val = jnew_null();
            }
        }
    }
    char *s = jstringify(c, 0, NULL);
    jfree(c);
    return s;
}

int check_rules_only_invariants(const jval_t *pre_obj, const jval_t *post_obj, char *eb, size_t ec) {
    char *s1 = serialize_rules_only_invariant_skeleton(pre_obj);
    char *s2 = serialize_rules_only_invariant_skeleton(post_obj);
    int eq = (s1 && s2 && strcmp(s1, s2) == 0);
    free(s1);
    free(s2);
    if (!eq) {
        return serr(eb, ec, "INVARIANT", "NON_RULE_FIELD_MUTATED", "rules-only commit forbids changing proxies, groups, tun, listeners, or core dns");
    }
    return 0;
}

int guard_rebuild_and_verify(
    const char *raw_json,
    size_t raw_len,
    const jval_t *trusted_exits_obj,
    const port_layout_t *ports,
    verified_cfg_t *out,
    char *eb,
    size_t ec
) {
    memset(out, 0, sizeof(*out));
    if (raw_len < 40 || raw_len > MAX_CANDIDATE_SIZE) {
        return serr(eb, ec, "INPUT", "SIZE_OUT_OF_BOUNDS", "candidate size %zu outside [40, %d]", raw_len, MAX_CANDIDATE_SIZE);
    }

    jval_t *in = jparse_strict(raw_json, raw_len, 8, eb, ec);
    if (!in) return -1;
    if (in->type != J_OBJ) { jfree(in); return serr(eb, ec, "SCHEMA", "ROOT_NOT_OBJECT", "root must be JSON object"); }

    static const char *const k_top[] = {
        "mixed-port","bind-address","allow-lan","mode","log-level","ipv6",
        "geodata-loader","unified-delay","tcp-concurrent","keep-alive-interval",
        "find-process-mode","interface-name","external-controller","secret",
        "profile","sniffer","listeners","tun","dns","proxies","proxy-groups","rules", NULL
    };
    if (assert_obj_keys(in, k_top, "root", eb, ec) != 0) { jfree(in); return -1; }

    // Reject if caller explicitly supplies non-matching security constants
    jval_t *al = jobj_get(in, "allow-lan");
    if (al && (al->type != J_BOOL || al->bool_v != 0)) { jfree(in); return serr(eb, ec, "SCHEMA", "ALLOW_LAN_FORBIDDEN", "allow-lan must be false"); }
    jval_t *ba = jobj_get(in, "bind-address");
    if (ba && (ba->type != J_STR || strcmp(ba->str_v, "127.0.0.1") != 0)) { jfree(in); return serr(eb, ec, "SCHEMA", "BIND_ADDR_FORBIDDEN", "bind-address must be 127.0.0.1"); }

    const char *log_level = "silent";
    jval_t *ll = jobj_get(in, "log-level");
    if (ll) {
        static const char *const k_ll[] = { "silent", "error", "warning", NULL };
        if (ll->type != J_STR || !str_in_list(ll->str_v, k_ll)) { jfree(in); return serr(eb, ec, "SCHEMA", "INVALID_LOG_LEVEL", "bad log-level"); }
        log_level = ll->str_v;
    }

    const char *iface = "en0";
    jval_t *ifv = jobj_get(in, "interface-name");
    if (ifv) {
        if (ifv->type != J_STR || !is_valid_en_iface(ifv->str_v)) {
            jfree(in); return serr(eb, ec, "SCHEMA", "INVALID_INTERFACE", "interface-name must match ^en[0-9]{1,2}$");
        }
        iface = ifv->str_v;
    }

    // Sniffer
    jval_t *snf = jobj_get(in, "sniffer");
    static const char *const k_snf[] = { "enable", "parse-pure-ip", "skip-domain", "sniff", NULL };
    if (assert_obj_keys(snf, k_snf, "sniffer", eb, ec) != 0) { jfree(in); return -1; }
    jval_t *skip_dom = jnew_arr();
    jval_t *in_sd = jobj_get(snf, "skip-domain");
    if (in_sd) {
        if (in_sd->type != J_ARR || in_sd->arr.len > 16) { jfree(skip_dom); jfree(in); return serr(eb, ec, "SCHEMA", "INVALID_SKIP_DOMAIN", "bad skip-domain"); }
        for (size_t i = 0; i < in_sd->arr.len; i++) {
            if (in_sd->arr.items[i]->type != J_STR) { jfree(skip_dom); jfree(in); return serr(eb, ec, "SCHEMA", "INVALID_SKIP_DOMAIN", "item not str"); }
            jarr_push(skip_dom, jnew_str(in_sd->arr.items[i]->str_v));
        }
    } else {
        jarr_push(skip_dom, jnew_str("Mijia Cloud"));
        jarr_push(skip_dom, jnew_str("+.push.apple.com"));
    }

    // Listeners
    jval_t *in_ls = jobj_get(in, "listeners");
    const jval_t *groups = jobj_get(in, "proxy-groups");
    const size_t nprobes = groups && groups->type == J_ARR && find_named_in_arr(groups, "EXIT-US2") ? 5 : 4;
    if (!in_ls || in_ls->type != J_ARR || in_ls->arr.len != nprobes) {
        jfree(skip_dom); jfree(in); return serr(eb, ec, "SCHEMA", "INVALID_LISTENERS", "probe count must match exit groups");
    }
    const char *pnames[5] = { "probe-us", "probe-jp", "probe-tw", "probe-hk", "probe-us2" };
    const char *pgrps[5] = { "EXIT-US", "EXIT-JP", "EXIT-TW", "EXIT-HK", "EXIT-US2" };
    jval_t *out_ls = jnew_arr();
    for (size_t k = 0; k < nprobes; k++) {
        const jval_t *found = find_named_in_arr(in_ls, pnames[k]);
        static const char *const k_l[] = { "name", "type", "port", "listen", "proxy", NULL };
        if (!found || assert_obj_keys(found, k_l, pnames[k], eb, ec) != 0) {
            if (eb[0] == '\0') serr(eb, ec, "SCHEMA", "MISSING_LISTENER", "missing %s", pnames[k]);
            jfree(out_ls); jfree(skip_dom); jfree(in); return -1;
        }
        jval_t *lt = jobj_get(found, "type"), *lp = jobj_get(found, "port"), *lln = jobj_get(found, "listen"), *lpx = jobj_get(found, "proxy");
        if (!lt || lt->type != J_STR || strcmp(lt->str_v, "mixed") != 0 ||
            !lp || lp->type != J_INT || lp->int_v != ports->probe_ports[k] ||
            !lln || lln->type != J_STR || strcmp(lln->str_v, "127.0.0.1") != 0 ||
            !lpx || lpx->type != J_STR || strcmp(lpx->str_v, pgrps[k]) != 0) {
            jfree(out_ls); jfree(skip_dom); jfree(in);
            return serr(eb, ec, "SCHEMA", "TAMPERED_LISTENER", "listener %s parameters tampered", pnames[k]);
        }
        jval_t *nl = jnew_obj();
        jobj_put(nl, "name", jnew_str(pnames[k]));
        jobj_put(nl, "type", jnew_str("mixed"));
        jobj_put(nl, "port", jnew_int(ports->probe_ports[k]));
        jobj_put(nl, "listen", jnew_str("127.0.0.1"));
        jobj_put(nl, "proxy", jnew_str(pgrps[k]));
        jarr_push(out_ls, nl);
    }

    // TUN
    jval_t *in_tun = jobj_get(in, "tun");
    jval_t *ten = in_tun ? jobj_get(in_tun, "enable") : NULL;
    if (!in_tun || !ten || ten->type != J_BOOL) {
        jfree(out_ls); jfree(skip_dom); jfree(in); return serr(eb, ec, "SCHEMA", "INVALID_TUN", "tun.enable bool required");
    }
    jval_t *out_tun = jnew_obj();
    if (!ten->bool_v) {
        static const char *const kt0[] = { "enable", NULL };
        if (assert_obj_keys(in_tun, kt0, "tun", eb, ec) != 0) { jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in); return -1; }
        jobj_put(out_tun, "enable", jnew_bool(0));
    } else {
        static const char *const kt1[] = { "enable","stack","auto-route","strict-route","auto-detect-interface","dns-hijack","mtu", NULL };
        if (assert_obj_keys(in_tun, kt1, "tun", eb, ec) != 0) { jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in); return -1; }
        jval_t *st = jobj_get(in_tun, "stack"), *ar = jobj_get(in_tun, "auto-route"), *sr = jobj_get(in_tun, "strict-route"), *mtu = jobj_get(in_tun, "mtu");
        if (!st || st->type != J_STR || strcmp(st->str_v, "gvisor") != 0 ||
            !ar || !ar->bool_v || !sr || !sr->bool_v || !mtu || mtu->int_v != 1500) {
            jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
            return serr(eb, ec, "SCHEMA", "TAMPERED_TUN", "tun security invariants violated");
        }
        jobj_put(out_tun, "enable", jnew_bool(1));
        jobj_put(out_tun, "stack", jnew_str("gvisor"));
        jobj_put(out_tun, "auto-route", jnew_bool(1));
        jobj_put(out_tun, "strict-route", jnew_bool(1));
        jobj_put(out_tun, "auto-detect-interface", jnew_bool(1));
        jval_t *hj = jnew_arr(); jarr_push(hj, jnew_str("any:53")); jarr_push(hj, jnew_str("tcp://any:53"));
        jobj_put(out_tun, "dns-hijack", hj);
        jobj_put(out_tun, "mtu", jnew_int(1500));
    }

    // DNS
    jval_t *in_dns = jobj_get(in, "dns");
    static const char *const k_dns[] = { "enable","ipv6","enhanced-mode","fake-ip-range","fake-ip-filter","default-nameserver","proxy-server-nameserver","nameserver","nameserver-policy", NULL };
    if (assert_obj_keys(in_dns, k_dns, "dns", eb, ec) != 0) { jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in); return -1; }
    jval_t *in_ns = jobj_get(in_dns, "nameserver");
    jval_t *in_fif = jobj_get(in_dns, "fake-ip-filter");
    if (!in_ns || in_ns->type != J_ARR || in_ns->arr.len < 1 || in_ns->arr.len > 2 ||
        !in_fif || in_fif->type != J_ARR || in_fif->arr.len < 1 || in_fif->arr.len > 64) {
        jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
        return serr(eb, ec, "SCHEMA", "INVALID_DNS", "dns arrays invalid");
    }
    static const char *const k_ok_doh[] = {
        "https://1.1.1.1/dns-query#EXIT-US", "https://8.8.8.8/dns-query#EXIT-US",
        "https://1.1.1.1/dns-query#EXIT-US2", "https://8.8.8.8/dns-query#EXIT-US2",
        "https://1.1.1.1/dns-query#EXIT-TW", "https://8.8.8.8/dns-query#EXIT-TW",
        "https://1.1.1.1/dns-query#EXIT-JP", "https://8.8.8.8/dns-query#EXIT-JP", NULL
    };
    jval_t *out_ns = jnew_arr();
    for (size_t i = 0; i < in_ns->arr.len; i++) {
        if (in_ns->arr.items[i]->type != J_STR || !str_in_list(in_ns->arr.items[i]->str_v, k_ok_doh)) {
            jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
            return serr(eb, ec, "SCHEMA", "UNPINNED_DOH", "dns.nameserver must be DoH pinned to EXIT-(US|US2|TW|JP)");
        }
        jarr_push(out_ns, jnew_str(in_ns->arr.items[i]->str_v));
    }
    jval_t *out_fif = jnew_arr();
    for (size_t i = 0; i < in_fif->arr.len; i++) {
        if (in_fif->arr.items[i]->type != J_STR || strlen(in_fif->arr.items[i]->str_v) > 128) {
            jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
            return serr(eb, ec, "SCHEMA", "INVALID_FAKEIP_FILTER", "bad fake-ip-filter item");
        }
        jarr_push(out_fif, jnew_str(in_fif->arr.items[i]->str_v));
    }

    // Proxies (0..64)
    int allow_test_loopback = (ports->mixed_port != 17897);
    jval_t *in_pxs = jobj_get(in, "proxies");
    if (!in_pxs || in_pxs->type != J_ARR || in_pxs->arr.len > 64) {
        jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
        return serr(eb, ec, "SCHEMA", "PROXIES_BOUNDS", "proxies length outside [0, 64]");
    }
    jval_t *out_pxs = jnew_arr();
    for (size_t i = 0; i < in_pxs->arr.len; i++) {
        jval_t *rp = rebuild_single_proxy(in_pxs->arr.items[i], i, allow_test_loopback, eb, ec);
        if (!rp) { jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in); return -1; }
        const char *nm = jobj_get(rp, "name")->str_v;
        if (find_named_in_arr(out_pxs, nm)) {
            serr(eb, ec, "SCHEMA", "DUPLICATE_PROXY_NAME", "duplicate proxy '%s'", nm);
            jfree(rp); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
            return -1;
        }
        jarr_push(out_pxs, rp);
    }

    // Proxy-Groups (5..18, matches k_ok_groups whitelist count)
    jval_t *in_pgs = jobj_get(in, "proxy-groups");
    if (!in_pgs || in_pgs->type != J_ARR || in_pgs->arr.len < 5 || in_pgs->arr.len > 18) {
        jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
        return serr(eb, ec, "SCHEMA", "GROUPS_BOUNDS", "proxy-groups length outside [5, 18]");
    }
    static const char *const k_ok_groups[] = {
        "🇺🇲 美国中转","🇯🇵 日本中转","🇭🇰 香港中转",
        "🇺🇲 美国落地","🇯🇵 日本落地","🇹🇼 台湾落地","🇭🇰 香港落地",
        "EXIT-US","EXIT-US2","EXIT-TW","EXIT-JP","EXIT-HK","📺 高速视频池",
        "CH-claude","CH-gemini","CH-openai","CH-ai-other","CH-daily", NULL
    };
    jval_t *out_pgs = jnew_arr();
    for (size_t i = 0; i < in_pgs->arr.len; i++) {
        const jval_t *g = in_pgs->arr.items[i];
        static const char *const k_g[] = { "name","type","proxies","url","interval","tolerance", NULL };
        if (assert_obj_keys(g, k_g, "proxy-group", eb, ec) != 0) {
            jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in); return -1;
        }
        jval_t *gn = jobj_get(g, "name"), *gt = jobj_get(g, "type"), *gp = jobj_get(g, "proxies");
        if (!gn || gn->type != J_STR || !str_in_list(gn->str_v, k_ok_groups) || find_named_in_arr(out_pgs, gn->str_v) ||
            !gt || gt->type != J_STR || (strcmp(gt->str_v, "select") != 0 && strcmp(gt->str_v, "url-test") != 0) ||
            !gp || gp->type != J_ARR || gp->arr.len < 1 || gp->arr.len > 32) {
            jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
            return serr(eb, ec, "SCHEMA", "INVALID_GROUP", "bad proxy-group");
        }
        jval_t *ng = jnew_obj();
        jobj_put(ng, "name", jnew_str(gn->str_v));
        jobj_put(ng, "type", jnew_str(gt->str_v));
        jval_t *np = jnew_arr();
        for (size_t m = 0; m < gp->arr.len; m++) {
            if (gp->arr.items[m]->type != J_STR) {
                jfree(np); jfree(ng); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
                return serr(eb, ec, "SCHEMA", "INVALID_GROUP_MEMBER", "member not str");
            }
            jarr_push(np, jnew_str(gp->arr.items[m]->str_v));
        }
        jobj_put(ng, "proxies", np);
        if (strcmp(gt->str_v, "url-test") == 0) {
            jval_t *gu = jobj_get(g, "url"), *gi = jobj_get(g, "interval"), *gtl = jobj_get(g, "tolerance");
            if (!gu || gu->type != J_STR || strcmp(gu->str_v, "https://www.gstatic.com/generate_204") != 0 ||
                !gi || gi->type != J_INT || gi->int_v < 60 || gi->int_v > 3600 ||
                !gtl || gtl->type != J_INT || gtl->int_v < 0 || gtl->int_v > 500) {
                jfree(ng); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
                return serr(eb, ec, "SCHEMA", "INVALID_URLTEST", "bad url-test params");
            }
            jobj_put(ng, "url", jnew_str(gu->str_v));
            jobj_put(ng, "interval", jnew_int(gi->int_v));
            jobj_put(ng, "tolerance", jnew_int(gtl->int_v));
        }
        jarr_push(out_pgs, ng);
    }

    // Check member references & dialer-proxy transit existence
    for (size_t i = 0; i < out_pgs->arr.len; i++) {
        jval_t *gp = jobj_get(out_pgs->arr.items[i], "proxies");
        for (size_t m = 0; m < gp->arr.len; m++) {
            const char *mn = gp->arr.items[m]->str_v;
            if (strcmp(mn, "DIRECT") != 0 && strcmp(mn, "REJECT") != 0 &&
                !find_named_in_arr(out_pxs, mn) && !find_named_in_arr(out_pgs, mn)) {
                serr(eb, ec, "GRAPH", "DANGLING_MEMBER", "member '%s' does not exist", mn);
                jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
                return -1;
            }
        }
    }
    for (size_t i = 0; i < out_pxs->arr.len; i++) {
        jval_t *dp = jobj_get(out_pxs->arr.items[i], "dialer-proxy");
        if (dp) {
            const jval_t *tg = find_named_in_arr(out_pgs, dp->str_v);
            if (!tg) {
                serr(eb, ec, "GRAPH", "DANGLING_DIALER_PROXY", "dialer-proxy group '%s' missing", dp->str_v);
                jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
                return -1;
            }
        }
    }

    // Verify CH-* Terminal Exit Identity against root-owned trusted_exits_obj (NEVER caller-supplied!)
    const char *chs[5] = { "CH-claude", "CH-gemini", "CH-openai", "CH-ai-other", "CH-daily" };
    for (int c = 0; c < 5; c++) {
        const jval_t *chg = find_named_in_arr(out_pgs, chs[c]);
        if (!chg) {
            serr(eb, ec, "GRAPH", "MISSING_CHANNEL", "missing %s", chs[c]);
            jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
            return -1;
        }
        // Determine target region from first member of CH-* (must be EXIT-US / EXIT-TW / EXIT-JP)
        const char *first_exit = jobj_get(chg, "proxies")->arr.items[0]->str_v;
        const char *reg_key = NULL;
        if (strcmp(first_exit, "EXIT-US") == 0) reg_key = "us";
        else if (strcmp(first_exit, "EXIT-US2") == 0) reg_key = "us2";
        else if (strcmp(first_exit, "EXIT-TW") == 0) reg_key = "tw";
        else if (strcmp(first_exit, "EXIT-JP") == 0) reg_key = "jp";
        else {
            serr(eb, ec, "TRUSTED_EXIT_BINDING", "INVALID_CHANNEL_EXIT", "%s must target EXIT-(US|US2|TW|JP)", chs[c]);
            jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
            return -1;
        }

        jval_t *leaves = jnew_arr();
        if (collect_group_leaves(out_pgs, chs[c], 0, leaves, eb, ec) != 0) {
            jfree(leaves); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
            return -1;
        }
        for (size_t l = 0; l < leaves->arr.len; l++) {
            const char *lf = leaves->arr.items[l]->str_v;
            if (strcmp(lf, "DIRECT") == 0) {
                serr(eb, ec, "TRUSTED_EXIT_BINDING", "DIRECT_IN_STRICT_CHANNEL", "%s can reach DIRECT", chs[c]);
                jfree(leaves); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
                return -1;
            }
            if (strcmp(lf, "REJECT") == 0) continue;
            if (!trusted_exits_obj || trusted_exits_obj->type != J_OBJ) {
                serr(eb, ec, "TRUSTED_EXIT_BINDING", "MISSING_TRUSTED_REGISTRY", "root trusted-exits.json missing");
                jfree(leaves); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
                return -1;
            }
            const jval_t *trec = jobj_get(trusted_exits_obj, reg_key);
            const jval_t *px = find_named_in_arr(out_pxs, lf);
            if (!trec || trec->type != J_OBJ || !px) {
                serr(eb, ec, "TRUSTED_EXIT_BINDING", "UNTRUSTED_EXIT_ENDPOINT", "region '%s' has no registered trusted exit for leaf '%s'", reg_key, lf);
                jfree(leaves); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
                return -1;
            }
            jval_t *tsrv = jobj_get(trec, "server"), *tprt = jobj_get(trec, "port"), *ttyp = jobj_get(trec, "type");
            jval_t *psrv = jobj_get(px, "server"), *pprt = jobj_get(px, "port"), *ptyp = jobj_get(px, "type"), *pudp = jobj_get(px, "udp");
            if (!tsrv || !tprt || !ttyp || !psrv || !pprt || !ptyp ||
                strcmp(tsrv->str_v, psrv->str_v) != 0 || tprt->int_v != pprt->int_v || strcmp(ttyp->str_v, ptyp->str_v) != 0 ||
                !pudp || pudp->bool_v != 0) {
                serr(eb, ec, "TRUSTED_EXIT_BINDING", "UNTRUSTED_EXIT_ENDPOINT", "leaf '%s' endpoint (%s:%lld) does not match root trusted-exits[%s]", lf, psrv ? psrv->str_v : "?", pprt ? (long long)pprt->int_v : -1LL, reg_key);
                jfree(leaves); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
                return -1;
            }
        }
        jfree(leaves);
    }

    // Rules validation, Zero Total Shadowing, and Mandatory Anti-Ban First-Match Vectors
    jval_t *in_rules = jobj_get(in, "rules");
    if (!in_rules || in_rules->type != J_ARR || in_rules->arr.len < 10 || in_rules->arr.len > 1000) {
        serr(eb, ec, "RULES", "RULES_BOUNDS", "rules count outside [10, 1000]");
        jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
        return -1;
    }
    static const char *const k_ok_rtgt[] = { "CH-claude","CH-gemini","CH-openai","CH-ai-other","CH-daily","📺 高速视频池","DIRECT","REJECT", NULL };
    jval_t *out_rules = jnew_arr();

    for (size_t i = 0; i < in_rules->arr.len; i++) {
        if (in_rules->arr.items[i]->type != J_STR) {
            serr(eb, ec, "RULES", "RULE_NOT_STRING", "rule %zu not string", i);
            jfree(out_rules); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
            return -1;
        }
        const char *r = in_rules->arr.items[i]->str_v;
        if (strpbrk(r, "\r\n")) {
            serr(eb, ec, "RULES", "NEWLINE_IN_RULE", "newline forbidden");
            jfree(out_rules); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
            return -1;
        }
        if (strncmp(r, "AND,", 4) == 0) {
            if (strncmp(r, "AND,((NETWORK,UDP),(DST-PORT,", 29) != 0 || !strstr(r, ")),REJECT")) {
                serr(eb, ec, "RULES", "FORBIDDEN_AND_RULE", "bad AND rule '%s'", r);
                jfree(out_rules); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
                return -1;
            }
            jarr_push(out_rules, jnew_str(r));
            continue;
        }
        if (strncmp(r, "MATCH,", 6) == 0) {
            if (i + 1 != in_rules->arr.len || strcmp(r, "MATCH,CH-daily") != 0) {
                serr(eb, ec, "RULES", "INVALID_MATCH", "MATCH must be final rule targeting CH-daily");
                jfree(out_rules); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
                return -1;
            }
            jarr_push(out_rules, jnew_str(r));
            continue;
        }
        char buf[512];
        snprintf(buf, sizeof(buf), "%s", r);
        char *c1 = strchr(buf, ',');
        char *c2 = c1 ? strchr(c1 + 1, ',') : NULL;
        if (!c1 || !c2) {
            serr(eb, ec, "RULES", "MALFORMED_RULE", "bad rule '%s'", r);
            jfree(out_rules); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
            return -1;
        }
        *c1 = '\0'; *c2 = '\0';
        char *pat = c1 + 1;
        char *tgt = c2 + 1;
        char *c3 = strchr(tgt, ',');
        const char *opt = NULL;
        if (c3) { *c3 = '\0'; opt = c3 + 1; }

        static const char *const k_rtypes[] = {
            "DOMAIN","DOMAIN-SUFFIX","DOMAIN-KEYWORD","IP-CIDR","IP-CIDR6",
            "GEOSITE","GEOIP","PROCESS-PATH","PROCESS-PATH-REGEX","PROCESS-NAME", NULL
        };
        if (!str_in_list(buf, k_rtypes) || !str_in_list(tgt, k_ok_rtgt)) {
            serr(eb, ec, "RULES", "FORBIDDEN_RULE_TYPE_OR_TARGET", "forbidden rule '%s'", r);
            jfree(out_rules); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
            return -1;
        }
        if ((strcmp(buf, "IP-CIDR") == 0 || strcmp(buf, "IP-CIDR6") == 0) && (!opt || strcmp(opt, "no-resolve") != 0)) {
            serr(eb, ec, "RULES", "CIDR_MISSING_NO_RESOLVE", "IP-CIDR must carry no-resolve: '%s'", r);
            jfree(out_rules); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
            return -1;
        }
        if ((strcmp(buf, "PROCESS-PATH") == 0 || strcmp(buf, "PROCESS-PATH-REGEX") == 0 || strcmp(buf, "PROCESS-NAME") == 0) &&
            strcmp(tgt, "DIRECT") == 0) {
            int ok_conf_direct = (strcmp(buf, "PROCESS-PATH-REGEX") == 0) &&
                (strcmp(pat, "^/Applications/TencentMeeting\\.app/.*") == 0 ||
                 strcmp(pat, "^/Applications/VooV Meeting\\.app/.*") == 0);
            if (!ok_conf_direct) {
                serr(eb, ec, "RULES", "FORBIDDEN_PROCESS_DIRECT_PATTERN", "PROCESS->DIRECT restricted to anchored conferencing bundles: '%s'", r);
                jfree(out_rules); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
                return -1;
            }
        }

        // Check Total Shadowing against all earlier rules
        for (size_t prev_i = 0; prev_i < out_rules->arr.len; prev_i++) {
            const char *pr = out_rules->arr.items[prev_i]->str_v;
            if (strcasecmp(pr, r) == 0) {
                serr(eb, ec, "RULES", "TOTAL_SHADOWING", "duplicate rule '%s'", r);
                jfree(out_rules); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
                return -1;
            }
            if (strncmp(pr, "DOMAIN-SUFFIX,", 14) == 0 && (strcmp(buf, "DOMAIN") == 0 || strcmp(buf, "DOMAIN-SUFFIX") == 0)) {
                char pbuf[512]; snprintf(pbuf, sizeof(pbuf), "%s", pr + 14);
                char *pc = strchr(pbuf, ','); if (pc) *pc = '\0';
                char plow[256], clow[256];
                ascii_lower_copy(pbuf, plow, sizeof(plow));
                ascii_lower_copy(pat, clow, sizeof(clow));
                if (dom_matches_suffix(clow, plow)) {
                    serr(eb, ec, "RULES", "TOTAL_SHADOWING", "rule '%s' totally shadowed by earlier '%s'", r, pr);
                    jfree(out_rules); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
                    return -1;
                }
            }
        }
        jarr_push(out_rules, jnew_str(r));
    }

    // Mandatory 9 Anti-Ban Exact-Channel First-Match Assertions
    struct { const char *host; const char *ip; const char *exp; } vecs[9] = {
        { "claude.ai", NULL, "CH-claude" },
        { "api.anthropic.com", NULL, "CH-claude" },
        { NULL, "1.1.1.1", "CH-claude" },
        { "challenges.cloudflare.com", NULL, "CH-claude" },
        { "stripe.com", NULL, "CH-claude" },
        { "ip.net.coffee", NULL, "CH-claude" },
        { "accounts.google.com", NULL, "CH-gemini" },
        { "gemini.google.com", NULL, "CH-gemini" },
        { "chatgpt.com", NULL, "CH-openai" }
    };
    for (int v = 0; v < 9; v++) {
        const char *hit = simulate_first_match_host_or_ip(out_rules, vecs[v].host, vecs[v].ip);
        if (!rule_target_equals(hit, vecs[v].exp)) {
            const char *lbl = vecs[v].host ? vecs[v].host : vecs[v].ip;
            jfree(out_rules); jfree(out_pgs); jfree(out_pxs); jfree(out_fif); jfree(out_ns); jfree(out_tun); jfree(out_ls); jfree(skip_dom); jfree(in);
            return serr(eb, ec, "RULES", "ANTIBAN_VECTOR_MISMATCH", "vector '%s' did not first-match '%s'", lbl, vecs[v].exp);
        }
    }

    // Construct canonical rebuilt object
    jval_t *root = jnew_obj();
    jobj_put(root, "mixed-port", jnew_int(ports->mixed_port));
    jobj_put(root, "bind-address", jnew_str("127.0.0.1"));
    jobj_put(root, "allow-lan", jnew_bool(0));
    jobj_put(root, "mode", jnew_str("rule"));
    jobj_put(root, "log-level", jnew_str(log_level));
    jobj_put(root, "ipv6", jnew_bool(0));
    jobj_put(root, "geodata-loader", jnew_str("memconservative"));
    jobj_put(root, "unified-delay", jnew_bool(1));
    jobj_put(root, "tcp-concurrent", jnew_bool(1));
    jobj_put(root, "keep-alive-interval", jnew_int(15));
    jobj_put(root, "find-process-mode", jnew_str("strict"));
    jobj_put(root, "interface-name", jnew_str(iface));
    char ctrl_s[64];
    snprintf(ctrl_s, sizeof(ctrl_s), "127.0.0.1:%d", ports->ctrl_port);
    jobj_put(root, "external-controller", jnew_str(ctrl_s));
    jobj_put(root, "secret", jnew_str(SECRET_PLACEHOLDER));

    jval_t *prof = jnew_obj();
    jobj_put(prof, "store-selected", jnew_bool(0));
    jobj_put(prof, "store-fake-ip", jnew_bool(0));
    jobj_put(root, "profile", prof);

    jval_t *osnf = jnew_obj();
    jval_t *sen = jobj_get(snf, "enable");
    jval_t *spp = jobj_get(snf, "parse-pure-ip");
    jobj_put(osnf, "enable", jnew_bool(sen && sen->type == J_BOOL ? sen->bool_v : 1));
    jobj_put(osnf, "parse-pure-ip", jnew_bool(spp && spp->type == J_BOOL ? spp->bool_v : 1));
    jobj_put(osnf, "skip-domain", skip_dom);
    jval_t *sniff_sub = jnew_obj();
    jval_t *stls = jnew_obj(), *stlsp = jnew_arr();
    jarr_push(stlsp, jnew_int(443)); jarr_push(stlsp, jnew_int(8443));
    jobj_put(stls, "ports", stlsp);
    jval_t *shttp = jnew_obj(), *shttpp = jnew_arr();
    jarr_push(shttpp, jnew_int(80));
    jobj_put(shttp, "ports", shttpp);
    jobj_put(sniff_sub, "TLS", stls);
    jobj_put(sniff_sub, "HTTP", shttp);
    jobj_put(osnf, "sniff", sniff_sub);
    jobj_put(root, "sniffer", osnf);

    jobj_put(root, "listeners", out_ls);
    jobj_put(root, "tun", out_tun);

    jval_t *odns = jnew_obj();
    jobj_put(odns, "enable", jnew_bool(1));
    jobj_put(odns, "ipv6", jnew_bool(0));
    jobj_put(odns, "enhanced-mode", jnew_str("fake-ip"));
    jobj_put(odns, "fake-ip-range", jnew_str("198.18.0.1/16"));
    jobj_put(odns, "fake-ip-filter", out_fif);
    jval_t *def_ns = jnew_arr(); jarr_push(def_ns, jnew_str("223.5.5.5")); jarr_push(def_ns, jnew_str("119.29.29.29"));
    jobj_put(odns, "default-nameserver", def_ns);
    jval_t *ps_ns = jnew_arr(); jarr_push(ps_ns, jnew_str("https://223.5.5.5/dns-query")); jarr_push(ps_ns, jnew_str("https://1.12.12.12/dns-query"));
    jobj_put(odns, "proxy-server-nameserver", ps_ns);
    jobj_put(odns, "nameserver", out_ns);
    jval_t *nsp = jnew_obj(), *nspa = jnew_arr();
    jarr_push(nspa, jnew_str("https://223.5.5.5/dns-query")); jarr_push(nspa, jnew_str("https://1.12.12.12/dns-query"));
    jobj_put(nsp, "geosite:cn,private", nspa);
    jobj_put(odns, "nameserver-policy", nsp);
    jobj_put(root, "dns", odns);

    jobj_put(root, "proxies", out_pxs);
    jobj_put(root, "proxy-groups", out_pgs);
    jobj_put(root, "rules", out_rules);

    jfree(in);

    if (compute_rules_digest_from_config_arr(out_rules, out->rules_digest_sha256, eb, ec) != 0) {
        jfree(root);
        return -1;
    }

    out->rebuilt_public_obj = root;
    out->canonical_public_json = jstringify(root, 1, &out->canonical_public_len);
    sha256_hex(out->canonical_public_json, out->canonical_public_len, out->sanitized_sha256);
    return 0;
}
