#include "guard_http_tx.h"

#include <arpa/inet.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <limits.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/proc_info.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

int verify_path_chain_strict(const char *full_path, uid_t expected_owner) {
    char buf[PATH_MAX];
    size_t len = strlen(full_path);
    if (len == 0 || len >= sizeof(buf) || full_path[0] != '/') return -1;
    memcpy(buf, full_path, len + 1);
    for (size_t i = 1; i <= len; i++) {
        if (buf[i] == '/' || buf[i] == '\0') {
            char saved = buf[i];
            buf[i] = '\0';
            struct stat st;
            if (lstat(buf, &st) != 0) return -2;
            if (S_ISLNK(st.st_mode)) return -3;
            if (expected_owner == 0) {
                if (st.st_uid != 0) return -4;
                if ((st.st_mode & 0022) != 0) return -5;
            }
            buf[i] = saved;
        }
    }
    return 0;
}

int verify_runtime_root_chain(const guard_ctx_t *ctx, char *eb, size_t ec) {
    char rt_dir[PATH_MAX];
    snprintf(rt_dir, sizeof(rt_dir), "%s/runtime", ctx->root_dir);
    if (verify_path_chain_strict(ctx->root_dir, ctx->expected_owner) != 0 ||
        verify_path_chain_strict(rt_dir, ctx->expected_owner) != 0) {
        snprintf(eb, ec, "[ERR_STAGE=PATH_CHAIN][ERR_CODE=BAD_ROOT_OR_RUNTIME_CHAIN] root/runtime failed strict path chain verification");
        return -1;
    }
    return 0;
}

static int waitpid_bounded(pid_t pid, int *out_status, int max_ms) {
    int elapsed = 0;
    while (elapsed < max_ms) {
        pid_t w = waitpid(pid, out_status, WNOHANG);
        if (w == pid) return 0;
        if (w < 0 && errno != EINTR) return -1;
        usleep(20000);
        elapsed += 20;
    }
    kill(pid, SIGKILL);
    waitpid(pid, out_status, 0);
    return -2;
}

static int get_pid_bsd_gen(pid_t pid, uid_t *out_uid, uint64_t *out_sec, uint64_t *out_usec) {
    if (pid <= 0) return -1;
    struct proc_bsdinfo bsd;
    memset(&bsd, 0, sizeof(bsd));
    int rc = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &bsd, sizeof(bsd));
    if (rc < (int)sizeof(bsd)) return -1;
    if (out_uid) *out_uid = bsd.pbi_uid;
    if (out_sec) *out_sec = bsd.pbi_start_tvsec;
    if (out_usec) *out_usec = bsd.pbi_start_tvusec;
    return 0;
}

int read_fd_verified(int fd, uid_t uid1, uid_t uid2, int req_0600, size_t max_bytes, char **out_buf, size_t *out_len, char *eb, size_t ec) {
    struct stat st;
    if (fstat(fd, &st) != 0) {
        snprintf(eb, ec, "[ERR_STAGE=FD_CHECK][ERR_CODE=FSTAT_FAIL] %s", strerror(errno));
        return -1;
    }
    if (!S_ISREG(st.st_mode)) {
        snprintf(eb, ec, "[ERR_STAGE=FD_CHECK][ERR_CODE=NOT_REGULAR_FILE] candidate/secret fd must be regular file");
        return -1;
    }
    if (st.st_uid != uid1 && st.st_uid != uid2) {
        snprintf(eb, ec, "[ERR_STAGE=FD_CHECK][ERR_CODE=BAD_OWNER] uid %d not allowed", (int)st.st_uid);
        return -1;
    }
    if (req_0600 && ((st.st_mode & 0077) != 0)) {
        snprintf(eb, ec, "[ERR_STAGE=FD_CHECK][ERR_CODE=PERMS_TOO_OPEN] file must be 0600");
        return -1;
    }
    if (!req_0600 && ((st.st_mode & 0022) != 0)) {
        snprintf(eb, ec, "[ERR_STAGE=FD_CHECK][ERR_CODE=GROUP_OTHER_WRITABLE] file writable by group/other");
        return -1;
    }
    if (st.st_size <= 0 || (size_t)st.st_size > max_bytes) {
        snprintf(eb, ec, "[ERR_STAGE=FD_CHECK][ERR_CODE=SIZE_BOUNDS] size %lld outside [1, %zu]", (long long)st.st_size, max_bytes);
        return -1;
    }
    size_t sz = (size_t)st.st_size;
    char *buf = (char *)malloc(sz + 1);
    if (!buf) return -1;
    if (lseek(fd, 0, SEEK_SET) < 0) { free(buf); return -1; }
    size_t off = 0;
    while (off < sz) {
        ssize_t n = read(fd, buf + off, sz - off);
        if (n <= 0) { free(buf); snprintf(eb, ec, "[ERR_STAGE=FD_CHECK][ERR_CODE=READ_ERR] short read"); return -1; }
        off += (size_t)n;
    }
    buf[sz] = '\0';
    *out_buf = buf;
    *out_len = sz;
    return 0;
}

static int read_root_file_0600(const guard_ctx_t *ctx, const char *rel_path, size_t max_bytes, char **out_buf, size_t *out_len, char *eb, size_t ec) {
    char p[PATH_MAX];
    snprintf(p, sizeof(p), "%s/%s", ctx->root_dir, rel_path);
    int fd = open(p, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) {
        snprintf(eb, ec, "[ERR_STAGE=ROOT_FILE][ERR_CODE=OPEN_FAIL] %s: %s", rel_path, strerror(errno));
        return -1;
    }
    int rc = read_fd_verified(fd, ctx->expected_owner, ctx->expected_owner, 1, max_bytes, out_buf, out_len, eb, ec);
    close(fd);
    return rc;
}

static int write_file_atomic_0600(const char *target_path, const char *data, size_t len) {
    char tmp[PATH_MAX];
    snprintf(tmp, sizeof(tmp), "%s.tmp-%d-%ld", target_path, (int)getpid(), (long)time(NULL));
    int fd = open(tmp, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (fd < 0) return -1;
    size_t off = 0;
    while (off < len) {
        ssize_t n = write(fd, data + off, len - off);
        if (n <= 0) { close(fd); unlink(tmp); return -1; }
        off += (size_t)n;
    }
    if (fsync(fd) != 0) { close(fd); unlink(tmp); return -1; }
    close(fd);
    if (rename(tmp, target_path) != 0) { unlink(tmp); return -1; }
    // fsync parent directory for crash durability
    char dir[PATH_MAX];
    snprintf(dir, sizeof(dir), "%s", target_path);
    char *slash = strrchr(dir, '/');
    if (slash) {
        *slash = '\0';
        int dfd = open(dir, O_RDONLY | O_CLOEXEC);
        if (dfd >= 0) { fsync(dfd); close(dfd); }
    }
    return 0;
}

static char *replace_substr_once(const char *src, const char *needle, const char *repl, size_t *out_len) {
    const char *pos = strstr(src, needle);
    if (!pos) return NULL;
    size_t pre = (size_t)(pos - src);
    size_t nlen = strlen(needle), rlen = strlen(repl), slen = strlen(src);
    size_t tot = slen - nlen + rlen;
    char *out = (char *)malloc(tot + 1);
    if (!out) return NULL;
    memcpy(out, src, pre);
    memcpy(out + pre, repl, rlen);
    memcpy(out + pre + rlen, pos + nlen, slen - pre - nlen);
    out[tot] = '\0';
    if (out_len) *out_len = tot;
    return out;
}

static int read_ctrl_secret(const guard_ctx_t *ctx, char out_sec[65], char *eb, size_t ec) {
    char *buf = NULL;
    size_t len = 0;
    if (read_root_file_0600(ctx, "runtime/ctrl.secret", 128, &buf, &len, eb, ec) != 0) return -1;
    while (len > 0 && (buf[len - 1] == '\n' || buf[len - 1] == '\r' || buf[len - 1] == ' ')) buf[--len] = '\0';
    if (len != 64) {
        free(buf);
        snprintf(eb, ec, "[ERR_STAGE=SECRET][ERR_CODE=BAD_SECRET_LEN] ctrl.secret must be 64 hex chars");
        return -1;
    }
    for (size_t i = 0; i < 64; i++) {
        char c = buf[i];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) {
            free(buf);
            snprintf(eb, ec, "[ERR_STAGE=SECRET][ERR_CODE=BAD_SECRET_HEX] non-hex char");
            return -1;
        }
    }
    memcpy(out_sec, buf, 65);
    free(buf);
    return 0;
}

// Derives public object & canonical digests directly from single authoritative active.yaml (ZERO split active.public.json!)
static int load_yaml_as_public_state(
    const char *yaml_path,
    uid_t owner,
    const char *secret64,
    jval_t **out_pub_obj,
    char out_sanitized_sha[65],
    char out_rules_sha[65],
    char *eb,
    size_t ec
) {
    int fd = open(yaml_path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) { snprintf(eb, ec, "[ERR_STAGE=ACTIVE][ERR_CODE=OPEN_FAIL] %s", yaml_path); return -1; }
    char *raw = NULL; size_t rlen = 0;
    int rc = read_fd_verified(fd, owner, owner, 1, MAX_CANDIDATE_SIZE + 1024, &raw, &rlen, eb, ec);
    close(fd);
    if (rc != 0) return -1;

    size_t plen = 0;
    char *pub_txt = replace_substr_once(raw, secret64, SECRET_PLACEHOLDER, &plen);
    free(raw);
    if (!pub_txt) {
        snprintf(eb, ec, "[ERR_STAGE=ACTIVE][ERR_CODE=SECRET_MARKER_MISSING] active.yaml missing current secret");
        return -1;
    }
    jval_t *obj = jparse_strict(pub_txt, plen, 8, eb, ec);
    if (!obj) { free(pub_txt); return -1; }

    size_t clen = 0;
    char *canon = jstringify(obj, 1, &clen);
    free(pub_txt);
    sha256_hex(canon, clen, out_sanitized_sha);
    free(canon);

    if (compute_rules_digest_from_config_arr(jobj_get(obj, "rules"), out_rules_sha, eb, ec) != 0) {
        jfree(obj);
        return -1;
    }
    *out_pub_obj = obj;
    return 0;
}

int write_kernel_gen_for_pid(const guard_ctx_t *ctx, pid_t pid) {
    uid_t u = 0; uint64_t sec = 0, usec = 0;
    if (get_pid_bsd_gen(pid, &u, &sec, &usec) != 0) return -1;
    char gpath[PATH_MAX], gbuf[256];
    snprintf(gpath, sizeof(gpath), "%s/runtime/kernel.gen", ctx->root_dir);
    int n = snprintf(gbuf, sizeof(gbuf),
                     "{\n  \"pid\": %d,\n  \"uid\": %d,\n  \"startTvsec\": %llu,\n  \"startTvusec\": %llu\n}\n",
                     (int)pid, (int)u, (unsigned long long)sec, (unsigned long long)usec);
    if (n <= 0 || (size_t)n >= sizeof(gbuf)) return -1;
    return write_file_atomic_0600(gpath, gbuf, (size_t)n);
}

int write_guard_gen_for_pid(const guard_ctx_t *ctx, pid_t pid) {
    uid_t u = 0; uint64_t sec = 0, usec = 0;
    if (get_pid_bsd_gen(pid, &u, &sec, &usec) != 0) return -1;
    char gpath[PATH_MAX], gbuf[256];
    snprintf(gpath, sizeof(gpath), "%s/runtime/guard.gen", ctx->root_dir);
    int n = snprintf(gbuf, sizeof(gbuf),
                     "{\n  \"pid\": %d,\n  \"uid\": %d,\n  \"startTvsec\": %llu,\n  \"startTvusec\": %llu\n}\n",
                     (int)pid, (int)u, (unsigned long long)sec, (unsigned long long)usec);
    if (n <= 0 || (size_t)n >= sizeof(gbuf)) return -1;
    return write_file_atomic_0600(gpath, gbuf, (size_t)n);
}

void purge_stale_test_sandboxes(const guard_ctx_t *ctx) {
    char sb_parent[PATH_MAX];
    snprintf(sb_parent, sizeof(sb_parent), "%s/test-sandbox", ctx->root_dir);
    DIR *d = opendir(sb_parent);
    if (!d) return;
    struct dirent *ent;
    while ((ent = readdir(d)) != NULL) {
        if (strncmp(ent->d_name, "sb-", 3) != 0) continue;
        char sub[PATH_MAX];
        snprintf(sub, sizeof(sub), "%s/%s", sb_parent, ent->d_name);
        DIR *sd = opendir(sub);
        if (sd) {
            struct dirent *f;
            while ((f = readdir(sd)) != NULL) {
                if (strcmp(f->d_name, ".") == 0 || strcmp(f->d_name, "..") == 0) continue;
                char fp[PATH_MAX];
                snprintf(fp, sizeof(fp), "%s/%s", sub, f->d_name);
                unlink(fp);
            }
            closedir(sd);
        }
        rmdir(sub);
    }
    closedir(d);
}

static int read_kernel_gen(const guard_ctx_t *ctx, pid_t *out_pid, uint64_t *out_sec, uint64_t *out_usec, char *eb, size_t ec) {
    char *buf = NULL; size_t len = 0;
    if (read_root_file_0600(ctx, "runtime/kernel.gen", 4096, &buf, &len, eb, ec) != 0) return -1;
    jval_t *g = jparse_strict(buf, len, 3, eb, ec);
    free(buf);
    if (!g || g->type != J_OBJ) {
        jfree(g);
        snprintf(eb, ec, "[ERR_STAGE=CTRL_AUTH][ERR_CODE=BAD_KERNEL_GEN] malformed kernel.gen");
        return -1;
    }
    int64_t pid = jobj_int(g, "pid", -1);
    int64_t sec = jobj_int(g, "startTvsec", -1);
    int64_t usec = jobj_int(g, "startTvusec", -1);
    jfree(g);
    if (pid <= 0 || sec <= 0 || usec < 0) {
        snprintf(eb, ec, "[ERR_STAGE=CTRL_AUTH][ERR_CODE=BAD_KERNEL_GEN] invalid pid/start fields in kernel.gen");
        return -1;
    }
    if (out_pid) *out_pid = (pid_t)pid;
    if (out_sec) *out_sec = (uint64_t)sec;
    if (out_usec) *out_usec = (uint64_t)usec;
    return 0;
}

// P0 Secret Protection: verifies via XNU libproc that the EXACT trusted kernel PID recorded in runtime/kernel.gen
// is alive, owned by expected_owner, has unchanged (startTvsec, startTvusec), AND owns the TCP LISTEN socket on 127.0.0.1:ctrl_port!
static int verify_ctrl_port_owner(const guard_ctx_t *ctx, char *eb, size_t ec) {
    pid_t kpid = -1; uint64_t ksec = 0, kusec = 0;
    if (read_kernel_gen(ctx, &kpid, &ksec, &kusec, eb, ec) != 0) return -1;

    uid_t live_uid = 0; uint64_t live_sec = 0, live_usec = 0;
    if (get_pid_bsd_gen(kpid, &live_uid, &live_sec, &live_usec) != 0 ||
        live_uid != ctx->expected_owner || live_sec != ksec || live_usec != kusec) {
        snprintf(eb, ec, "[ERR_STAGE=CTRL_AUTH][ERR_CODE=UNTRUSTED_CTRL_LISTENER] kernel.gen pid %d dead or generation/owner mismatch", (int)kpid);
        return -1;
    }

    int cap_bytes = proc_pidinfo(kpid, PROC_PIDLISTFDS, 0, NULL, 0);
    if (cap_bytes <= 0) {
        snprintf(eb, ec, "[ERR_STAGE=CTRL_AUTH][ERR_CODE=UNTRUSTED_CTRL_LISTENER] proc_pidinfo fd list empty for pid %d", (int)kpid);
        return -1;
    }
    size_t alloc_bytes = (size_t)cap_bytes + 32 * sizeof(struct proc_fdinfo);
    struct proc_fdinfo *fds = (struct proc_fdinfo *)malloc(alloc_bytes);
    if (!fds) return -1;
    int got_bytes = proc_pidinfo(kpid, PROC_PIDLISTFDS, 0, fds, (int)alloc_bytes);
    int nfds = got_bytes > 0 ? (got_bytes / (int)sizeof(struct proc_fdinfo)) : 0;
    int owns_ctrl_listen = 0;
    for (int i = 0; i < nfds; i++) {
        if (fds[i].proc_fdtype != PROX_FDTYPE_SOCKET) continue;
        struct socket_fdinfo si;
        int sr = proc_pidfdinfo(kpid, fds[i].proc_fd, PROC_PIDFDSOCKETINFO, &si, sizeof(si));
        if (sr < (int)sizeof(si)) continue;
        if (si.psi.soi_kind == SOCKINFO_TCP &&
            si.psi.soi_proto.pri_tcp.tcpsi_state == TSI_S_LISTEN) {
            int lport = ntohs((uint16_t)si.psi.soi_proto.pri_tcp.tcpsi_ini.insi_lport);
            uint32_t lip = ntohl(si.psi.soi_proto.pri_tcp.tcpsi_ini.insi_laddr.ina_46.i46a_addr4.s_addr);
            if (lport == ctx->ports.ctrl_port && (lip == 0x7f000001U || lip == 0U)) {
                owns_ctrl_listen = 1;
                break;
            }
        }
    }
    free(fds);
    if (!owns_ctrl_listen) {
        snprintf(eb, ec, "[ERR_STAGE=CTRL_AUTH][ERR_CODE=UNTRUSTED_CTRL_LISTENER] pid %d does not own LISTEN socket on 127.0.0.1:%d",
                 (int)kpid, ctx->ports.ctrl_port);
        return -1;
    }
    return 0;
}

typedef struct {
    int http_status;
    int timed_out;
    int transport_err;
    int untrusted_peer;
    char peer_err[256];
    char *body;
    size_t body_len;
} http_resp_t;

static void http_resp_free(http_resp_t *r) {
    free(r->body);
    memset(r, 0, sizeof(*r));
}

static void ctrl_http_req(
    const guard_ctx_t *ctx,
    const char *secret64,
    const char *method,
    const char *path,
    const char *json_body,
    int timeout_ms,
    int kill_self_after_send,
    http_resp_t *out
) {
    memset(out, 0, sizeof(*out));
    int port = ctx->ports.ctrl_port;
    if (verify_ctrl_port_owner(ctx, out->peer_err, sizeof(out->peer_err)) != 0) {
        out->untrusted_peer = 1;
        out->transport_err = 1;
        return;
    }
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) { out->transport_err = 1; return; }

    struct timeval tv;
    tv.tv_sec = timeout_ms / 1000;
    tv.tv_usec = (timeout_ms % 1000) * 1000;
    setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    setsockopt(sock, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_port = htons((uint16_t)port);
    inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr);

    if (connect(sock, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        if (errno == ETIMEDOUT || errno == EAGAIN || errno == EINPROGRESS) out->timed_out = 1;
        else out->transport_err = 1;
        close(sock);
        return;
    }

    size_t blen = json_body ? strlen(json_body) : 0;
    strbuf_t req;
    sb_init(&req);
    sb_appendf(&req,
        "%s %s HTTP/1.1\r\n"
        "Host: 127.0.0.1:%d\r\n"
        "Authorization: Bearer %s\r\n"
        "Connection: close\r\n",
        method, path, port, secret64);
    if (blen > 0) {
        sb_appendf(&req, "Content-Type: application/json\r\nContent-Length: %zu\r\n\r\n%s", blen, json_body);
    } else {
        sb_append(&req, "\r\n");
    }

    size_t sent = 0;
    while (sent < req.len) {
        ssize_t n = send(sock, req.data + sent, req.len - sent, 0);
        if (n <= 0) {
            if (errno == EAGAIN || errno == EWOULDBLOCK || errno == ETIMEDOUT) out->timed_out = 1;
            else out->transport_err = 1;
            sb_free(&req);
            close(sock);
            return;
        }
        sent += (size_t)n;
    }
    sb_free(&req);

#ifdef CANDIDATE_TEST_MODE
    if (kill_self_after_send) {
        kill(getpid(), SIGKILL);
    }
#else
    (void)kill_self_after_send;
#endif

    strbuf_t raw;
    sb_init(&raw);
    char chunk[8192];
    for (;;) {
        ssize_t n = recv(sock, chunk, sizeof(chunk), 0);
        if (n > 0) {
            sb_append_n(&raw, chunk, (size_t)n);
            if (raw.len > 4 * 1024 * 1024) { out->transport_err = 1; break; }
        } else if (n == 0) {
            break;
        } else {
            if (errno == EINTR) continue;
            if (errno == EAGAIN || errno == EWOULDBLOCK || errno == ETIMEDOUT) out->timed_out = 1;
            else out->transport_err = 1;
            break;
        }
    }
    close(sock);

    if (out->timed_out || out->transport_err || raw.len < 12) {
        if (!out->timed_out) out->transport_err = 1;
        sb_free(&raw);
        return;
    }

    int code = 0;
    if (sscanf(raw.data, "HTTP/%*s %d", &code) != 1 || code < 100) {
        out->transport_err = 1;
        sb_free(&raw);
        return;
    }
    out->http_status = code;

    char *hdr_end = strstr(raw.data, "\r\n\r\n");
    if (!hdr_end) {
        out->body = strdup("");
        out->body_len = 0;
        sb_free(&raw);
        return;
    }
    int is_chunked = (strcasestr(raw.data, "Transfer-Encoding: chunked") != NULL &&
                      strcasestr(raw.data, "Transfer-Encoding: chunked") < hdr_end);
    const char *bstart = hdr_end + 4;
    size_t rem = raw.len - (size_t)(bstart - raw.data);

    if (!is_chunked) {
        out->body = (char *)malloc(rem + 1);
        memcpy(out->body, bstart, rem);
        out->body[rem] = '\0';
        out->body_len = rem;
    } else {
        strbuf_t dec;
        sb_init(&dec);
        const char *p = bstart;
        const char *end = bstart + rem;
        while (p < end) {
            char *crlf = strstr(p, "\r\n");
            if (!crlf) break;
            errno = 0;
            char *endptr = NULL;
            unsigned long csz = strtoul(p, &endptr, 16);
            if (errno == ERANGE || endptr == p) { out->transport_err = 1; break; }
            p = crlf + 2;
            if (csz == 0) break;
            if (csz > (size_t)(end - p)) { out->transport_err = 1; break; }
            sb_append_n(&dec, p, (size_t)csz);
            p += csz;
            if ((size_t)(end - p) >= 2 && p[0] == '\r' && p[1] == '\n') p += 2;
        }
        out->body = dec.data;
        out->body_len = dec.len;
    }
    sb_free(&raw);
}

static int verify_live_kernel_matches(
    const guard_ctx_t *ctx,
    const char *secret64,
    const jval_t *expected_pub_obj,
    const char *expected_rules_digest,
    char *eb,
    size_t ec
) {
    http_resp_t r_cfg, r_px, r_rl;
    ctrl_http_req(ctx, secret64, "GET", "/configs", NULL, 1500, 0, &r_cfg);
    if (r_cfg.untrusted_peer) {
        snprintf(eb, ec, "%s", r_cfg.peer_err);
        http_resp_free(&r_cfg);
        return -1;
    }
    ctrl_http_req(ctx, secret64, "GET", "/proxies", NULL, 1500, 0, &r_px);
    ctrl_http_req(ctx, secret64, "GET", "/rules", NULL, 2000, 0, &r_rl);

    if (r_cfg.http_status != 200 || r_px.http_status != 200 || r_rl.http_status != 200) {
        snprintf(eb, ec, "[ERR_STAGE=READBACK][ERR_CODE=HTTP_FAIL] status cfg=%d px=%d rl=%d",
                 r_cfg.http_status, r_px.http_status, r_rl.http_status);
        http_resp_free(&r_cfg); http_resp_free(&r_px); http_resp_free(&r_rl);
        return -1;
    }

    char perr[256] = {0};
    jval_t *jcfg = jparse_strict(r_cfg.body, r_cfg.body_len, 8, perr, sizeof(perr));
    jval_t *jpx = jparse_strict(r_px.body, r_px.body_len, 8, perr, sizeof(perr));
    jval_t *jrl = jparse_strict(r_rl.body, r_rl.body_len, 8, perr, sizeof(perr));
    http_resp_free(&r_cfg); http_resp_free(&r_px); http_resp_free(&r_rl);

    if (!jcfg || !jpx || !jrl) {
        jfree(jcfg); jfree(jpx); jfree(jrl);
        snprintf(eb, ec, "[ERR_STAGE=READBACK][ERR_CODE=PARSE_FAIL] %s", perr);
        return -1;
    }

    // 1. Verify /configs invariants
    jval_t *mp = jobj_get(jcfg, "mixed-port");
    jval_t *al = jobj_get(jcfg, "allow-lan");
    if (!mp || mp->int_v != ctx->ports.mixed_port || !al || al->bool_v != 0) {
        jfree(jcfg); jfree(jpx); jfree(jrl);
        snprintf(eb, ec, "[ERR_STAGE=READBACK][ERR_CODE=CONFIG_INVARIANT] mixed-port or allow-lan mismatch");
        return -1;
    }

    // 2. Verify /rules canonical digest
    char live_rd[65];
    if (compute_rules_digest_from_live_api_arr(jobj_get(jrl, "rules"), live_rd, eb, ec) != 0) {
        jfree(jcfg); jfree(jpx); jfree(jrl);
        return -1;
    }
    if (strcmp(live_rd, expected_rules_digest) != 0) {
        jfree(jcfg); jfree(jpx); jfree(jrl);
        snprintf(eb, ec, "[ERR_STAGE=READBACK][ERR_CODE=RULES_DIGEST_MISMATCH] live=%s != exp=%s", live_rd, expected_rules_digest);
        return -1;
    }

    // 3. Verify /proxies groups (type, all, now) and outbound proxies (udp, dialer-proxy)
    jval_t *live_map = jobj_get(jpx, "proxies");
    jval_t *exp_groups = jobj_get(expected_pub_obj, "proxy-groups");
    if (!exp_groups || exp_groups->type != J_ARR) {
        jfree(jcfg); jfree(jpx); jfree(jrl);
        snprintf(eb, ec, "[ERR_STAGE=READBACK][ERR_CODE=MALFORMED_EXPECTED_GROUPS] proxy-groups not array");
        return -1;
    }
    for (size_t i = 0; i < exp_groups->arr.len; i++) {
        jval_t *eg = exp_groups->arr.items[i];
        const char *gn = jobj_str(eg, "name", NULL);
        const char *gt = jobj_str(eg, "type", NULL);
        jval_t *em = jobj_get(eg, "proxies");
        if (!gn || !gt || !em || em->type != J_ARR || em->arr.len == 0) {
            jfree(jcfg); jfree(jpx); jfree(jrl);
            snprintf(eb, ec, "[ERR_STAGE=READBACK][ERR_CODE=MALFORMED_GROUP_ENTRY] invalid group at %zu", i);
            return -1;
        }
        jval_t *lg = live_map ? jobj_get(live_map, gn) : NULL;
        if (!lg) {
            jfree(jcfg); jfree(jpx); jfree(jrl);
            snprintf(eb, ec, "[ERR_STAGE=READBACK][ERR_CODE=MISSING_GROUP] %s", gn);
            return -1;
        }
        const char *exp_ltype = (strcmp(gt, "select") == 0) ? "Selector" : "URLTest";
        const char *lt_s = jobj_str(lg, "type", "");
        jval_t *la = jobj_get(lg, "all");
        const char *lnow_s = jobj_str(lg, "now", NULL);
        if (strcmp(lt_s, exp_ltype) != 0 || !la || la->type != J_ARR || la->arr.len != em->arr.len) {
            jfree(jcfg); jfree(jpx); jfree(jrl);
            snprintf(eb, ec, "[ERR_STAGE=READBACK][ERR_CODE=GROUP_SHAPE_MISMATCH] %s", gn);
            return -1;
        }
        for (size_t m = 0; m < em->arr.len; m++) {
            const char *ls = (la->arr.items[m] && la->arr.items[m]->type == J_STR) ? la->arr.items[m]->str_v : "";
            const char *es = (em->arr.items[m] && em->arr.items[m]->type == J_STR) ? em->arr.items[m]->str_v : "";
            if (strcmp(ls, es) != 0) {
                jfree(jcfg); jfree(jpx); jfree(jrl);
                snprintf(eb, ec, "[ERR_STAGE=READBACK][ERR_CODE=GROUP_MEMBER_MISMATCH] %s[%zu]", gn, m);
                return -1;
            }
        }
        const char *first_em = (em->arr.items[0] && em->arr.items[0]->type == J_STR) ? em->arr.items[0]->str_v : "";
        if (strcmp(gt, "select") == 0 && (!lnow_s || strcmp(lnow_s, first_em) != 0)) {
            jfree(jcfg); jfree(jpx); jfree(jrl);
            snprintf(eb, ec, "[ERR_STAGE=READBACK][ERR_CODE=GROUP_NOW_MISMATCH] %s now != %s", gn, first_em);
            return -1;
        }
    }

    jval_t *exp_pxs = jobj_get(expected_pub_obj, "proxies");
    if (!exp_pxs || exp_pxs->type != J_ARR) {
        jfree(jcfg); jfree(jpx); jfree(jrl);
        snprintf(eb, ec, "[ERR_STAGE=READBACK][ERR_CODE=MALFORMED_EXPECTED_PROXIES] proxies not array");
        return -1;
    }
    for (size_t i = 0; i < exp_pxs->arr.len; i++) {
        jval_t *ep = exp_pxs->arr.items[i];
        const char *pn = jobj_str(ep, "name", NULL);
        jval_t *lp = (pn && live_map) ? jobj_get(live_map, pn) : NULL;
        if (!pn || !lp) {
            jfree(jcfg); jfree(jpx); jfree(jrl);
            snprintf(eb, ec, "[ERR_STAGE=READBACK][ERR_CODE=MISSING_PROXY] %s", pn ? pn : "?");
            return -1;
        }
        const char *pt = jobj_str(ep, "type", "");
        int default_udp = (strcmp(pt, "hysteria2") == 0) ? 1 : 0;
        int eu = jobj_bool(ep, "udp", default_udp);
        int lu = jobj_bool(lp, "udp", 0);
        if (eu != lu) {
            jfree(jcfg); jfree(jpx); jfree(jrl);
            snprintf(eb, ec, "[ERR_STAGE=READBACK][ERR_CODE=PROXY_UDP_MISMATCH] %s", pn);
            return -1;
        }
        const char *eds = jobj_str(ep, "dialer-proxy", "");
        const char *lds = jobj_str(lp, "dialer-proxy", "");
        if (strcmp(eds, lds) != 0) {
            jfree(jcfg); jfree(jpx); jfree(jrl);
            snprintf(eb, ec, "[ERR_STAGE=READBACK][ERR_CODE=DIALER_PROXY_MISMATCH] %s ('%s' vs '%s')", pn, lds, eds);
            return -1;
        }
    }

    jfree(jcfg); jfree(jpx); jfree(jrl);
    return 0;
}

static int run_isolated_mihomo_test(const guard_ctx_t *ctx, const char *secret_yaml, size_t ylen, char *eb, size_t ec) {
    if (verify_path_chain_strict(ctx->mihomo_bin, ctx->expected_owner) != 0) {
        snprintf(eb, ec, "[ERR_STAGE=SANDBOX_TEST][ERR_CODE=BAD_BIN_PATH] %s failed strict path chain verification", ctx->mihomo_bin);
        return -1;
    }
    char sb_parent[PATH_MAX], sb_dir[PATH_MAX], geo_dir[PATH_MAX], cfg_file[PATH_MAX];
    snprintf(sb_parent, sizeof(sb_parent), "%s/test-sandbox", ctx->root_dir);
    mkdir(sb_parent, 0700);
    snprintf(sb_dir, sizeof(sb_dir), "%s/sb-%d-%ld", sb_parent, (int)getpid(), (long)time(NULL));
    snprintf(geo_dir, sizeof(geo_dir), "%s/geo", ctx->root_dir);
    if (mkdir(sb_dir, 0700) != 0 && errno != EEXIST) {
        snprintf(eb, ec, "[ERR_STAGE=SANDBOX_TEST][ERR_CODE=MKDIR_FAIL] %s", strerror(errno));
        return -1;
    }

    const char *geos[] = { "geoip.dat", "geosite.dat", "country.mmdb", "GeoLite2-ASN.mmdb", "geoip.metadb", NULL };
    for (int i = 0; geos[i]; i++) {
        char src[PATH_MAX], src_rt[PATH_MAX], dst[PATH_MAX];
        snprintf(src, sizeof(src), "%s/%s", geo_dir, geos[i]);
        snprintf(src_rt, sizeof(src_rt), "%s/runtime/%s", ctx->root_dir, geos[i]);
        struct stat st;
        const char *chosen = (stat(src, &st) == 0) ? src : ((stat(src_rt, &st) == 0) ? src_rt : NULL);
        if (chosen) {
            snprintf(dst, sizeof(dst), "%s/%s", sb_dir, geos[i]);
            symlink(chosen, dst);
        }
    }
    snprintf(cfg_file, sizeof(cfg_file), "%s/candidate.yaml", sb_dir);
    if (write_file_atomic_0600(cfg_file, secret_yaml, ylen) != 0) {
        rmdir(sb_dir);
        snprintf(eb, ec, "[ERR_STAGE=SANDBOX_TEST][ERR_CODE=WRITE_FAIL] sandbox write failed");
        return -1;
    }

    pid_t pid = fork();
    if (pid < 0) {
        unlink(cfg_file); rmdir(sb_dir);
        snprintf(eb, ec, "[ERR_STAGE=SANDBOX_TEST][ERR_CODE=FORK_FAIL] fork failed");
        return -1;
    }
    if (pid == 0) {
        int devnull = open("/dev/null", O_RDWR);
        if (devnull >= 0) { dup2(devnull, STDOUT_FILENO); dup2(devnull, STDERR_FILENO); close(devnull); }
        int max_fd = getdtablesize(); if (max_fd > 4096) max_fd = 4096;
        for (int fd = 3; fd < max_fd; fd++) close(fd);
        char *const envp[] = { "HOME=/var/empty", "PATH=/usr/sbin:/sbin:/usr/bin:/bin", NULL };
        char *const argv[] = { (char *)ctx->mihomo_bin, "-t", "-d", sb_dir, "-f", cfg_file, NULL };
        execve(ctx->mihomo_bin, argv, envp);
        _exit(127);
    }

    int st = 0;
    int wrc = waitpid_bounded(pid, &st, 8000);
    unlink(cfg_file);
    for (int i = 0; geos[i]; i++) {
        char dst[PATH_MAX]; snprintf(dst, sizeof(dst), "%s/%s", sb_dir, geos[i]); unlink(dst);
    }
    rmdir(sb_dir);

    if (wrc == -2) {
        snprintf(eb, ec, "[ERR_STAGE=SANDBOX_TEST][ERR_CODE=MIHOMO_TEST_TIMEOUT] mihomo -t timed out after 8000ms");
        return -1;
    }
    if (wrc != 0 || !WIFEXITED(st) || WEXITSTATUS(st) != 0) {
        snprintf(eb, ec, "[ERR_STAGE=SANDBOX_TEST][ERR_CODE=MIHOMO_TEST_FAIL] mihomo -t exited %d", WIFEXITED(st) ? WEXITSTATUS(st) : -1);
        return -1;
    }
    return 0;
}

static jval_t *load_trusted_exits_from_root(const guard_ctx_t *ctx, char *eb, size_t ec) {
    char *buf = NULL; size_t len = 0;
    if (read_root_file_0600(ctx, "runtime/trusted-exits.json", 65536, &buf, &len, eb, ec) != 0) return NULL;
    jval_t *obj = jparse_strict(buf, len, 4, eb, ec);
    free(buf);
    return obj;
}

static jval_t *load_meta_json(const guard_ctx_t *ctx, char *eb, size_t ec) {
    char *buf = NULL; size_t len = 0;
    if (read_root_file_0600(ctx, "runtime/meta.json", 16384, &buf, &len, eb, ec) != 0) return NULL;
    jval_t *obj = jparse_strict(buf, len, 4, eb, ec);
    free(buf);
    return obj;
}

static int save_meta_json_ex(
    const guard_ctx_t *ctx,
    const char *status,
    int min_epoch,
    const char *last_tx_id,
    pid_t tainted_pid,
    uint64_t tainted_sec,
    uint64_t tainted_usec
) {
    jval_t *m = jnew_obj();
    if (!m) return -1;
    jobj_put(m, "status", jnew_str(status));
    jobj_put(m, "minSynthEpoch", jnew_int(min_epoch));
    jobj_put(m, "lastTxId", jnew_str(last_tx_id ? last_tx_id : ""));
    jobj_put(m, "taintedPid", jnew_int((int64_t)tainted_pid));
    jobj_put(m, "taintedStartTvsec", jnew_int((int64_t)tainted_sec));
    jobj_put(m, "taintedStartTvusec", jnew_int((int64_t)tainted_usec));
    jobj_put(m, "updatedAtEpoch", jnew_int((int64_t)time(NULL)));
    size_t slen = 0;
    char *s = jstringify(m, 1, &slen);
    jfree(m);
    if (!s) return -1;
    char p[PATH_MAX];
    snprintf(p, sizeof(p), "%s/runtime/meta.json", ctx->root_dir);
    int rc = write_file_atomic_0600(p, s, slen);
    free(s);
    return rc;
}

static int acquire_commit_lock(const guard_ctx_t *ctx) {
    char lp[PATH_MAX];
    snprintf(lp, sizeof(lp), "%s/runtime/commit.lock", ctx->root_dir);
    int fd = open(lp, O_CREAT | O_RDWR | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (fd < 0) return -1;
    for (int i = 0; i < 200; i++) {
        if (flock(fd, LOCK_EX | LOCK_NB) == 0) return fd;
        if (errno != EWOULDBLOCK && errno != EAGAIN && errno != EINTR) break;
        usleep(25000);
    }
    close(fd);
    return -1;
}

static int check_unfinished_current_tx(
    const guard_ctx_t *ctx,
    int *out_exists,
    char out_state[64],
    char out_txid[96],
    pid_t *out_tpid,
    uint64_t *out_tsec,
    uint64_t *out_tusec
) {
    *out_exists = 0;
    out_state[0] = '\0';
    out_txid[0] = '\0';
    if (out_tpid) *out_tpid = -1;
    if (out_tsec) *out_tsec = 0;
    if (out_tusec) *out_tusec = 0;

    char cur_tx_path[PATH_MAX];
    snprintf(cur_tx_path, sizeof(cur_tx_path), "%s/runtime/current_tx.json", ctx->root_dir);
    struct stat st;
    if (lstat(cur_tx_path, &st) != 0) return 0;

    *out_exists = 1;
    char eb[256] = {0};
    char *cb = NULL; size_t cl = 0;
    if (read_root_file_0600(ctx, "runtime/current_tx.json", 4096, &cb, &cl, eb, sizeof(eb)) != 0) {
        snprintf(out_state, 64, "CORRUPT");
        return 0;
    }
    jval_t *cj = jparse_strict(cb, cl, 3, eb, sizeof(eb));
    free(cb);
    if (!cj || cj->type != J_OBJ) {
        jfree(cj);
        snprintf(out_state, 64, "CORRUPT");
        return 0;
    }
    snprintf(out_state, 64, "%s", jobj_str(cj, "state", "CORRUPT"));
    snprintf(out_txid, 96, "%s", jobj_str(cj, "txId", ""));
    if (out_tpid) *out_tpid = (pid_t)jobj_int(cj, "taintedPid", -1);
    if (out_tsec) *out_tsec = (uint64_t)jobj_int(cj, "taintedStartTvsec", 0);
    if (out_tusec) *out_tusec = (uint64_t)jobj_int(cj, "taintedStartTvusec", 0);
    jfree(cj);
    return 0;
}

int cmd_preflight(const guard_ctx_t *ctx, int cand_fd, const char *expect_sha256) {
    char eb[512] = {0};
    char *raw = NULL; size_t rlen = 0;
    if (read_fd_verified(cand_fd, 0, ctx->caller_uid, 0, MAX_CANDIDATE_SIZE, &raw, &rlen, eb, sizeof(eb)) != 0) {
        fprintf(stderr, "%s\n", eb);
        return EX_DATAERR_CODE;
    }
    jval_t *trusted = load_trusted_exits_from_root(ctx, eb, sizeof(eb));
    if (!trusted) { free(raw); fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE; }

    verified_cfg_t vc;
    if (guard_rebuild_and_verify(raw, rlen, trusted, &ctx->ports, &vc, eb, sizeof(eb)) != 0) {
        jfree(trusted); free(raw); fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE;
    }
    jfree(trusted); free(raw);

    if (expect_sha256 && expect_sha256[0] && strcmp(vc.sanitized_sha256, expect_sha256) != 0) {
        fprintf(stderr, "[ERR_STAGE=DIGEST][ERR_CODE=EXPECT_SHA256_MISMATCH] sanitized=%s != expect=%s\n", vc.sanitized_sha256, expect_sha256);
        free_verified_cfg(&vc);
        return EX_DATAERR_CODE;
    }

    char secret[65];
    if (read_ctrl_secret(ctx, secret, eb, sizeof(eb)) != 0) {
        free_verified_cfg(&vc); fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE;
    }
    size_t ylen = 0;
    char *sec_yaml = replace_substr_once(vc.canonical_public_json, SECRET_PLACEHOLDER, secret, &ylen);
    if (run_isolated_mihomo_test(ctx, sec_yaml, ylen, eb, sizeof(eb)) != 0) {
        free(sec_yaml); free_verified_cfg(&vc); fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE;
    }
    free(sec_yaml);

    printf("{\"ok\":true,\"sanitizedSha256\":\"%s\",\"rulesDigest\":\"%s\"}\n", vc.sanitized_sha256, vc.rules_digest_sha256);
    free_verified_cfg(&vc);
    return EX_OK_CODE;
}

int cmd_commit(
    const guard_ctx_t *ctx,
    int cand_fd,
    const char *base_digest,
    const char *expect_sha256,
    int synth_epoch,
    const char *mode,
    int sentinel_fd
) {
    char eb[512] = {0};
    if (!base_digest || !expect_sha256 || synth_epoch <= 0) {
        fprintf(stderr, "[ERR_STAGE=ARGS][ERR_CODE=MISSING_COMMIT_ARGS] base-digest, expect-sha256, synth-epoch required\n");
        return EX_DATAERR_CODE;
    }

    if (!mode || (strcmp(mode, "rules-only") != 0 && strcmp(mode, "full-reload") != 0)) {
        fprintf(stderr, "[ERR_STAGE=ARGS][ERR_CODE=INVALID_COMMIT_MODE] mode must be rules-only or full-reload\n");
        return EX_DATAERR_CODE;
    }
    int is_rules_only = (strcmp(mode, "rules-only") == 0);
    if (is_rules_only && sentinel_fd < 0) {
        fprintf(stderr, "[ERR_STAGE=SENTINEL][ERR_CODE=SENTINEL_REQUIRED] online rules-only commit requires --sentinel-ack-fd\n");
        return EX_DATAERR_CODE;
    }

    int lock_fd = acquire_commit_lock(ctx);
    if (lock_fd < 0) {
        fprintf(stderr, "[ERR_STAGE=LOCK][ERR_CODE=LOCK_FAIL] commit.lock failed or timed out\n");
        return EX_TEMPFAIL_CODE;
    }

    jval_t *meta = load_meta_json(ctx, eb, sizeof(eb));
    if (!meta || meta->type != J_OBJ) {
        jfree(meta); close(lock_fd); fprintf(stderr, "%s\n", eb[0] ? eb : "[ERR_STAGE=META][ERR_CODE=BAD_META] invalid meta.json");
        return EX_DATAERR_CODE;
    }
    const char *mstatus = jobj_str(meta, "status", "UNKNOWN");
    int min_epoch = (int)jobj_int(meta, "minSynthEpoch", -1);
    const char *prev_tx_id = jobj_str(meta, "lastTxId", "");
    if (min_epoch <= 0) {
        jfree(meta); close(lock_fd);
        fprintf(stderr, "[ERR_STAGE=META][ERR_CODE=BAD_META_EPOCH] missing minSynthEpoch\n");
        return EX_DATAERR_CODE;
    }

    if (strcmp(mstatus, "HEALTHY") != 0) {
        fprintf(stderr, "[ERR_STAGE=STATE_GATE][ERR_CODE=BROKER_LOCKED] status=%s blocks hotpatch until kernel recycle + recover\n", mstatus);
        jfree(meta); close(lock_fd);
        return EX_STATE_LOCKED_CODE;
    }

    int has_orphan = 0; char orphan_st[64] = {0}, orphan_tx[96] = {0};
    pid_t ot_pid = -1; uint64_t ot_sec = 0, ot_usec = 0;
    check_unfinished_current_tx(ctx, &has_orphan, orphan_st, orphan_tx, &ot_pid, &ot_sec, &ot_usec);
    if (has_orphan) {
        if (strcmp(orphan_st, "APPLYING") == 0 || strcmp(orphan_st, "ROLLING_BACK") == 0 ||
            strcmp(orphan_st, "INDETERMINATE_LOCKED") == 0 || strcmp(orphan_st, "CORRUPT") == 0) {
            save_meta_json_ex(ctx, "INDETERMINATE_LOCKED", min_epoch, prev_tx_id, ot_pid, ot_sec, ot_usec);
        }
        fprintf(stderr, "[ERR_STAGE=STATE_GATE][ERR_CODE=UNFINISHED_ORPHAN_TX] unfinished current_tx (%s) blocks commit until recover\n", orphan_st);
        jfree(meta); close(lock_fd);
        return EX_STATE_LOCKED_CODE;
    }

    if (synth_epoch < min_epoch) {
        fprintf(stderr, "[ERR_STAGE=EPOCH_GATE][ERR_CODE=STALE_SYNTHESIZER] synthEpoch %d < minSynthEpoch %d\n", synth_epoch, min_epoch);
        jfree(meta); close(lock_fd);
        return EX_STALE_SYNTH_CODE;
    }

    char secret[65];
    if (read_ctrl_secret(ctx, secret, eb, sizeof(eb)) != 0) {
        jfree(meta); close(lock_fd); fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE;
    }

    pid_t kpid = -1; uint64_t ksec = 0, kusec = 0;
    if (verify_ctrl_port_owner(ctx, eb, sizeof(eb)) != 0 || read_kernel_gen(ctx, &kpid, &ksec, &kusec, eb, sizeof(eb)) != 0) {
        jfree(meta); close(lock_fd); fprintf(stderr, "%s\n", eb); return EX_TEMPFAIL_CODE;
    }

    char active_yaml_path[PATH_MAX];
    snprintf(active_yaml_path, sizeof(active_yaml_path), "%s/runtime/active.yaml", ctx->root_dir);
    jval_t *pre_obj = NULL;
    char pre_san_sha[65] = {0}, pre_rules_sha[65] = {0};
    if (load_yaml_as_public_state(active_yaml_path, ctx->expected_owner, secret, &pre_obj, pre_san_sha, pre_rules_sha, eb, sizeof(eb)) != 0) {
        jfree(meta); close(lock_fd); fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE;
    }

    if (strcmp(base_digest, pre_san_sha) != 0) {
        fprintf(stderr, "[ERR_STAGE=CAS][ERR_CODE=BASE_DIGEST_MISMATCH] base=%s != active=%s\n", base_digest, pre_san_sha);
        jfree(pre_obj); jfree(meta); close(lock_fd);
        return EX_TEMPFAIL_CODE;
    }

    char *cand_raw = NULL; size_t cand_len = 0;
    if (read_fd_verified(cand_fd, 0, ctx->caller_uid, 0, MAX_CANDIDATE_SIZE, &cand_raw, &cand_len, eb, sizeof(eb)) != 0) {
        jfree(pre_obj); jfree(meta); close(lock_fd); fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE;
    }
    jval_t *trusted = load_trusted_exits_from_root(ctx, eb, sizeof(eb));
    if (!trusted) { free(cand_raw); jfree(pre_obj); jfree(meta); close(lock_fd); fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE; }

    verified_cfg_t post_vc;
    if (guard_rebuild_and_verify(cand_raw, cand_len, trusted, &ctx->ports, &post_vc, eb, sizeof(eb)) != 0) {
        jfree(trusted); free(cand_raw); jfree(pre_obj); jfree(meta); close(lock_fd);
        fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE;
    }
    jfree(trusted); free(cand_raw);

    if (strcmp(post_vc.sanitized_sha256, expect_sha256) != 0) {
        fprintf(stderr, "[ERR_STAGE=DIGEST][ERR_CODE=EXPECT_SHA256_MISMATCH] sanitized=%s != expect=%s\n", post_vc.sanitized_sha256, expect_sha256);
        free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
        return EX_DATAERR_CODE;
    }

    if (is_rules_only && check_rules_only_invariants(pre_obj, post_vc.rebuilt_public_obj, eb, sizeof(eb)) != 0) {
        fprintf(stderr, "%s\n", eb);
        free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
        return EX_DATAERR_CODE;
    }

    size_t post_ylen = 0;
    char *post_sec_yaml = replace_substr_once(post_vc.canonical_public_json, SECRET_PLACEHOLDER, secret, &post_ylen);
    if (run_isolated_mihomo_test(ctx, post_sec_yaml, post_ylen, eb, sizeof(eb)) != 0) {
        free(post_sec_yaml); free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
        fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE;
    }

    // Create immutable transaction directory runtime/tx/<tx_id>/
    char tx_parent[PATH_MAX], tx_id[64], tx_dir[PATH_MAX], pre_tx_yaml[PATH_MAX], post_tx_yaml[PATH_MAX], journal_path[PATH_MAX], cur_tx_path[PATH_MAX];
    snprintf(tx_parent, sizeof(tx_parent), "%s/runtime/tx", ctx->root_dir);
    if (mkdir(tx_parent, 0700) != 0 && errno != EEXIST) {
        fprintf(stderr, "[ERR_STAGE=TX_DISK][ERR_CODE=MKDIR_FAIL] %s\n", strerror(errno));
        free(post_sec_yaml); free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
        return EX_TEMPFAIL_CODE;
    }
    struct timeval tv_now; gettimeofday(&tv_now, NULL);
    snprintf(tx_id, sizeof(tx_id), "tx_%ld_%06d_%d", (long)tv_now.tv_sec, (int)tv_now.tv_usec, (int)getpid());
    snprintf(tx_dir, sizeof(tx_dir), "%s/%s", tx_parent, tx_id);
    if (mkdir(tx_dir, 0700) != 0) {
        fprintf(stderr, "[ERR_STAGE=TX_DISK][ERR_CODE=MKDIR_TX_FAIL] %s\n", strerror(errno));
        free(post_sec_yaml); free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
        return EX_TEMPFAIL_CODE;
    }
    snprintf(pre_tx_yaml, sizeof(pre_tx_yaml), "%s/pre.yaml", tx_dir);
    snprintf(post_tx_yaml, sizeof(post_tx_yaml), "%s/post.yaml", tx_dir);
    snprintf(journal_path, sizeof(journal_path), "%s/journal.json", tx_dir);
    snprintf(cur_tx_path, sizeof(cur_tx_path), "%s/runtime/current_tx.json", ctx->root_dir);

    char *pre_raw_yaml = NULL; size_t pre_raw_len = 0;
    if (read_root_file_0600(ctx, "runtime/active.yaml", MAX_CANDIDATE_SIZE + 1024, &pre_raw_yaml, &pre_raw_len, eb, sizeof(eb)) != 0 ||
        !pre_raw_yaml || pre_raw_len == 0 ||
        write_file_atomic_0600(pre_tx_yaml, pre_raw_yaml, pre_raw_len) != 0 ||
        write_file_atomic_0600(post_tx_yaml, post_sec_yaml, post_ylen) != 0) {
        free(pre_raw_yaml);
        fprintf(stderr, "[ERR_STAGE=TX_DISK][ERR_CODE=SNAPSHOT_WRITE_FAIL] failed writing pre/post snapshot\n");
        free(post_sec_yaml); free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
        return EX_TEMPFAIL_CODE;
    }
    free(pre_raw_yaml);

    #define WRITE_TX_STATE_CHECKED(st_str, out_rc_var) do { \
        char jbuf[1280]; \
        int jn = snprintf(jbuf, sizeof(jbuf), \
            "{\n  \"txId\": \"%s\",\n  \"state\": \"%s\",\n  \"taintedPid\": %d,\n  \"taintedStartTvsec\": %llu,\n  \"taintedStartTvusec\": %llu,\n  \"preDigest\": \"%s\",\n  \"preRulesDigest\": \"%s\",\n  \"postDigest\": \"%s\",\n  \"postRulesDigest\": \"%s\"\n}\n", \
            tx_id, (st_str), (int)kpid, (unsigned long long)ksec, (unsigned long long)kusec, pre_san_sha, pre_rules_sha, post_vc.sanitized_sha256, post_vc.rules_digest_sha256); \
        char cbuf[512]; \
        int cn = snprintf(cbuf, sizeof(cbuf), \
            "{\"txId\":\"%s\",\"state\":\"%s\",\"taintedPid\":%d,\"taintedStartTvsec\":%llu,\"taintedStartTvusec\":%llu}\n", \
            tx_id, (st_str), (int)kpid, (unsigned long long)ksec, (unsigned long long)kusec); \
        if (jn <= 0 || (size_t)jn >= sizeof(jbuf) || cn <= 0 || (size_t)cn >= sizeof(cbuf) || \
            write_file_atomic_0600(journal_path, jbuf, (size_t)jn) != 0 || \
            write_file_atomic_0600(cur_tx_path, cbuf, (size_t)cn) != 0) { \
            (out_rc_var) = -1; \
        } else { \
            (out_rc_var) = 0; \
        } \
    } while (0)

    int tx_wrc = 0;
    WRITE_TX_STATE_CHECKED("APPLYING", tx_wrc);
    if (tx_wrc != 0) {
        fprintf(stderr, "[ERR_STAGE=TX_DISK][ERR_CODE=JOURNAL_WRITE_FAIL] failed persisting APPLYING state\n");
        free(post_sec_yaml); free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
        return EX_TEMPFAIL_CODE;
    }

    int kill_mid_put = 0;
#ifdef CANDIDATE_TEST_MODE
    if (ctx->crash_stage && strcmp(ctx->crash_stage, "DURING_APPLYING") == 0) {
        kill_mid_put = 1;
    }
#endif

    char put_body[PATH_MAX + 64];
    snprintf(put_body, sizeof(put_body), "{\"path\":\"%s\"}", post_tx_yaml);
    http_resp_t put_res;
    ctrl_http_req(ctx, secret, "PUT", "/configs?force=false", put_body, ctx->put_timeout_ms, kill_mid_put, &put_res);
    if (put_res.untrusted_peer) {
        unlink(cur_tx_path);
        fprintf(stderr, "%s\n", put_res.peer_err);
        http_resp_free(&put_res);
        free(post_sec_yaml); free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
        return EX_TEMPFAIL_CODE;
    }
    int put_timed_out = put_res.timed_out;
    int put_trans_err = put_res.transport_err;
    int put_code = put_res.http_status;
    http_resp_free(&put_res);

    if (put_timed_out || put_trans_err) {
        WRITE_TX_STATE_CHECKED("INDETERMINATE_LOCKED", tx_wrc);
        save_meta_json_ex(ctx, "INDETERMINATE_LOCKED", min_epoch, prev_tx_id, kpid, ksec, kusec);
        fprintf(stderr, "[ERR_STAGE=COMMIT][ERR_CODE=PUT_INDETERMINATE_LOCKED] PUT %s; in-flight Mihomo parse uncancelable, hotpatch locked until PID %d recycle\n",
                put_timed_out ? "timed out" : "connection reset", (int)kpid);
        free(post_sec_yaml); free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
        return EX_STATE_LOCKED_CODE;
    }

    if (put_code != 204) {
        if (verify_live_kernel_matches(ctx, secret, pre_obj, pre_rules_sha, eb, sizeof(eb)) == 0) {
            WRITE_TX_STATE_CHECKED("REJECTED_UNCHANGED", tx_wrc);
            unlink(cur_tx_path);
            fprintf(stderr, "[ERR_STAGE=COMMIT][ERR_CODE=HTTP_REJECTED_UNCHANGED] HTTP %d\n", put_code);
            free(post_sec_yaml); free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
            return EX_DATAERR_CODE;
        }
        goto do_rollback_to_pre;
    }

    WRITE_TX_STATE_CHECKED("VERIFYING", tx_wrc);
    if (tx_wrc != 0) {
        save_meta_json_ex(ctx, "INDETERMINATE_LOCKED", min_epoch, prev_tx_id, kpid, ksec, kusec);
        fprintf(stderr, "[ERR_STAGE=TX_DISK][ERR_CODE=VERIFYING_JOURNAL_FAIL] failed persisting VERIFYING state\n");
        free(post_sec_yaml); free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
        return EX_STATE_LOCKED_CODE;
    }
    if (verify_live_kernel_matches(ctx, secret, post_vc.rebuilt_public_obj, post_vc.rules_digest_sha256, eb, sizeof(eb)) != 0) {
        fprintf(stderr, "[ERR_STAGE=COMMIT][ERR_CODE=READBACK_MISMATCH] %s\n", eb);
        goto do_rollback_to_pre;
    }

    if (sentinel_fd >= 0) {
        dprintf(STDOUT_FILENO, "VERIFY_READBACK_OK %s\n", tx_id);
        fsync(STDOUT_FILENO);
        struct pollfd pfd;
        memset(&pfd, 0, sizeof(pfd));
        pfd.fd = sentinel_fd;
        pfd.events = POLLIN;
        int prc = poll(&pfd, 1, 5000);
        if (prc <= 0) {
            fprintf(stderr, "[ERR_STAGE=SENTINEL][ERR_CODE=SENTINEL_TIMEOUT] sentinel ack timed out after 5000ms\n");
            goto do_rollback_to_pre;
        }
        char sbuf[256] = {0};
        ssize_t sn = read(sentinel_fd, sbuf, sizeof(sbuf) - 1);
        char expected_ack[128];
        snprintf(expected_ack, sizeof(expected_ack), "SENTINEL_PASS %s", tx_id);
        if (sn <= 0 || strncmp(sbuf, expected_ack, strlen(expected_ack)) != 0) {
            fprintf(stderr, "[ERR_STAGE=SENTINEL][ERR_CODE=SENTINEL_VERIFICATION_FAILED] ack='%s'\n", sbuf);
            goto do_rollback_to_pre;
        }
    }

#ifdef CANDIDATE_TEST_MODE
    if (ctx->crash_stage && strcmp(ctx->crash_stage, "BEFORE_RENAME") == 0) {
        kill(getpid(), SIGKILL);
    }
#endif

    if (write_file_atomic_0600(active_yaml_path, post_sec_yaml, post_ylen) != 0) {
        fprintf(stderr, "[ERR_STAGE=PROMOTE][ERR_CODE=ATOMIC_RENAME_FAIL] failed updating active.yaml\n");
        goto do_rollback_to_pre;
    }

#ifdef CANDIDATE_TEST_MODE
    if (ctx->crash_stage && strcmp(ctx->crash_stage, "AFTER_RENAME") == 0) {
        kill(getpid(), SIGKILL);
    }
#endif

    if (save_meta_json_ex(ctx, "HEALTHY", synth_epoch > min_epoch ? synth_epoch : min_epoch, tx_id, 0, 0, 0) != 0) {
        fprintf(stderr, "[ERR_STAGE=PROMOTE][ERR_CODE=META_WRITE_FAIL] active.yaml promoted; run recover to sync meta.json\n");
        free(post_sec_yaml); free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
        return EX_STATE_LOCKED_CODE;
    }
    WRITE_TX_STATE_CHECKED("APPLIED", tx_wrc);
    unlink(cur_tx_path);

    printf("{\"ok\":true,\"txId\":\"%s\",\"state\":\"APPLIED\",\"activeSanitizedDigest\":\"%s\",\"activeRulesDigest\":\"%s\"}\n",
           tx_id, post_vc.sanitized_sha256, post_vc.rules_digest_sha256);

    free(post_sec_yaml); free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
    return EX_OK_CODE;

do_rollback_to_pre:
    WRITE_TX_STATE_CHECKED("ROLLING_BACK", tx_wrc);
    {
        char rb_body[PATH_MAX + 64];
        snprintf(rb_body, sizeof(rb_body), "{\"path\":\"%s\"}", pre_tx_yaml);
        http_resp_t rb_res;
        ctrl_http_req(ctx, secret, "PUT", "/configs?force=false", rb_body, ctx->put_timeout_ms, 0, &rb_res);
        int rb_timeout = rb_res.timed_out || rb_res.transport_err;
        int rb_code = rb_res.http_status;
        http_resp_free(&rb_res);

        if (rb_timeout) {
            WRITE_TX_STATE_CHECKED("INDETERMINATE_LOCKED", tx_wrc);
            save_meta_json_ex(ctx, "INDETERMINATE_LOCKED", min_epoch, prev_tx_id, kpid, ksec, kusec);
            free(post_sec_yaml); free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
            return EX_STATE_LOCKED_CODE;
        }
        if (rb_code == 204 && verify_live_kernel_matches(ctx, secret, pre_obj, pre_rules_sha, eb, sizeof(eb)) == 0) {
            WRITE_TX_STATE_CHECKED("ROLLED_BACK", tx_wrc);
            unlink(cur_tx_path);
            fprintf(stderr, "[ERR_STAGE=ROLLBACK][ERR_CODE=ROLLED_BACK_CLEAN] restored pre=%s\n", pre_san_sha);
            free(post_sec_yaml); free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
            return EX_DATAERR_CODE;
        }
        WRITE_TX_STATE_CHECKED("ROLLBACK_FAILED", tx_wrc);
        save_meta_json_ex(ctx, "ROLLBACK_FAILED", min_epoch, prev_tx_id, kpid, ksec, kusec);
        free(post_sec_yaml); free_verified_cfg(&post_vc); jfree(pre_obj); jfree(meta); close(lock_fd);
        return EX_STATE_LOCKED_CODE;
    }
    #undef WRITE_TX_STATE_CHECKED
}

int cmd_rollback(const guard_ctx_t *ctx, const char *tx_id) {
    char eb[512] = {0};
    if (!tx_id || strncmp(tx_id, "tx_", 3) != 0 || strchr(tx_id, '/')) {
        fprintf(stderr, "[ERR_STAGE=ARGS][ERR_CODE=INVALID_TX_ID] bad tx_id\n");
        return EX_DATAERR_CODE;
    }
    int lock_fd = acquire_commit_lock(ctx);
    if (lock_fd < 0) return EX_TEMPFAIL_CODE;

    jval_t *meta = load_meta_json(ctx, eb, sizeof(eb));
    if (!meta || meta->type != J_OBJ) { jfree(meta); close(lock_fd); fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE; }
    const char *mstatus = jobj_str(meta, "status", "UNKNOWN");
    const char *last_tx = jobj_str(meta, "lastTxId", "");
    int min_epoch = (int)jobj_int(meta, "minSynthEpoch", -1);
    if (min_epoch <= 0) { jfree(meta); close(lock_fd); return EX_DATAERR_CODE; }

    int has_orphan = 0; char orphan_st[64] = {0}, orphan_tx[96] = {0};
    pid_t ot_pid = -1; uint64_t ot_sec = 0, ot_usec = 0;
    check_unfinished_current_tx(ctx, &has_orphan, orphan_st, orphan_tx, &ot_pid, &ot_sec, &ot_usec);
    if (strcmp(mstatus, "HEALTHY") != 0 || has_orphan) {
        fprintf(stderr, "[ERR_STAGE=ROLLBACK][ERR_CODE=BROKER_LOCKED] status=%s hasOrphan=%d (%s)\n", mstatus, has_orphan, orphan_st);
        jfree(meta); close(lock_fd); return EX_STATE_LOCKED_CODE;
    }

    char secret[65];
    if (read_ctrl_secret(ctx, secret, eb, sizeof(eb)) != 0) { jfree(meta); close(lock_fd); return EX_DATAERR_CODE; }

    pid_t kpid = -1; uint64_t ksec = 0, kusec = 0;
    if (verify_ctrl_port_owner(ctx, eb, sizeof(eb)) != 0 || read_kernel_gen(ctx, &kpid, &ksec, &kusec, eb, sizeof(eb)) != 0) {
        jfree(meta); close(lock_fd); fprintf(stderr, "%s\n", eb); return EX_TEMPFAIL_CODE;
    }

    char rel_j[256];
    snprintf(rel_j, sizeof(rel_j), "runtime/tx/%s/journal.json", tx_id);
    char *jraw = NULL; size_t jlen = 0;
    if (read_root_file_0600(ctx, rel_j, 16384, &jraw, &jlen, eb, sizeof(eb)) != 0) {
        jfree(meta); close(lock_fd); fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE;
    }
    jval_t *journal = jparse_strict(jraw, jlen, 4, eb, sizeof(eb));
    free(jraw);
    if (!journal || journal->type != J_OBJ) { jfree(journal); jfree(meta); close(lock_fd); return EX_DATAERR_CODE; }

    char active_yaml_path[PATH_MAX];
    snprintf(active_yaml_path, sizeof(active_yaml_path), "%s/runtime/active.yaml", ctx->root_dir);
    jval_t *cur_obj = NULL; char cur_san[65], cur_rl[65];
    if (load_yaml_as_public_state(active_yaml_path, ctx->expected_owner, secret, &cur_obj, cur_san, cur_rl, eb, sizeof(eb)) != 0) {
        jfree(journal); jfree(meta); close(lock_fd); return EX_DATAERR_CODE;
    }
    jfree(cur_obj);

    const char *tx_post = jobj_str(journal, "postDigest", "");
    if (!tx_post[0] || strcmp(last_tx, tx_id) != 0 || strcmp(cur_san, tx_post) != 0) {
        fprintf(stderr, "[ERR_STAGE=ROLLBACK][ERR_CODE=STALE_TRANSACTION] tx %s is stale (active lastTxId=%s)\n", tx_id, last_tx);
        jfree(journal); jfree(meta); close(lock_fd);
        return EX_STATE_LOCKED_CODE;
    }

    char pre_yaml_path[PATH_MAX];
    snprintf(pre_yaml_path, sizeof(pre_yaml_path), "%s/runtime/tx/%s/pre.yaml", ctx->root_dir, tx_id);
    jval_t *pre_obj = NULL; char pre_san[65], pre_rl[65];
    if (load_yaml_as_public_state(pre_yaml_path, ctx->expected_owner, secret, &pre_obj, pre_san, pre_rl, eb, sizeof(eb)) != 0) {
        jfree(journal); jfree(meta); close(lock_fd); return EX_DATAERR_CODE;
    }

    char rel_pre[256]; snprintf(rel_pre, sizeof(rel_pre), "runtime/tx/%s/pre.yaml", tx_id);
    char *pre_bytes = NULL; size_t pre_len = 0;
    if (read_root_file_0600(ctx, rel_pre, MAX_CANDIDATE_SIZE + 1024, &pre_bytes, &pre_len, eb, sizeof(eb)) != 0 || !pre_bytes || pre_len == 0) {
        free(pre_bytes);
        jfree(pre_obj); jfree(journal); jfree(meta); close(lock_fd);
        fprintf(stderr, "[ERR_STAGE=ROLLBACK][ERR_CODE=PRE_READ_FAIL] %s\n", eb);
        return EX_DATAERR_CODE;
    }

    char cur_tx_path[PATH_MAX];
    snprintf(cur_tx_path, sizeof(cur_tx_path), "%s/runtime/current_tx.json", ctx->root_dir);
    char cbuf[512];
    int cn = snprintf(cbuf, sizeof(cbuf), "{\"txId\":\"%s_rb\",\"state\":\"ROLLING_BACK\",\"taintedPid\":%d,\"taintedStartTvsec\":%llu,\"taintedStartTvusec\":%llu}\n",
                      tx_id, (int)kpid, (unsigned long long)ksec, (unsigned long long)kusec);
    if (cn <= 0 || write_file_atomic_0600(cur_tx_path, cbuf, (size_t)cn) != 0) {
        free(pre_bytes); jfree(pre_obj); jfree(journal); jfree(meta); close(lock_fd);
        return EX_TEMPFAIL_CODE;
    }

    char rb_body[PATH_MAX + 64];
    snprintf(rb_body, sizeof(rb_body), "{\"path\":\"%s\"}", pre_yaml_path);
    http_resp_t res;
    ctrl_http_req(ctx, secret, "PUT", "/configs?force=false", rb_body, ctx->put_timeout_ms, 0, &res);
    int bad_net = res.timed_out || res.transport_err;
    int code = res.http_status;
    http_resp_free(&res);

    if (bad_net || code != 204 || verify_live_kernel_matches(ctx, secret, pre_obj, pre_rl, eb, sizeof(eb)) != 0) {
        save_meta_json_ex(ctx, bad_net ? "INDETERMINATE_LOCKED" : "ROLLBACK_FAILED", min_epoch, last_tx, kpid, ksec, kusec);
        free(pre_bytes); jfree(pre_obj); jfree(journal); jfree(meta); close(lock_fd);
        return EX_STATE_LOCKED_CODE;
    }

    if (write_file_atomic_0600(active_yaml_path, pre_bytes, pre_len) != 0) {
        save_meta_json_ex(ctx, "ROLLBACK_FAILED", min_epoch, last_tx, kpid, ksec, kusec);
        free(pre_bytes); jfree(pre_obj); jfree(journal); jfree(meta); close(lock_fd);
        fprintf(stderr, "[ERR_STAGE=ROLLBACK][ERR_CODE=ACTIVE_WRITE_FAIL] failed replacing active.yaml during rollback\n");
        return EX_STATE_LOCKED_CODE;
    }
    free(pre_bytes);

    char rb_id[96]; snprintf(rb_id, sizeof(rb_id), "%s_rb", tx_id);
    if (save_meta_json_ex(ctx, "HEALTHY", min_epoch, rb_id, 0, 0, 0) != 0) {
        jfree(pre_obj); jfree(journal); jfree(meta); close(lock_fd);
        return EX_STATE_LOCKED_CODE;
    }
    unlink(cur_tx_path);
    printf("{\"ok\":true,\"state\":\"ROLLED_BACK\",\"restoredDigest\":\"%s\"}\n", pre_san);
    jfree(pre_obj); jfree(journal); jfree(meta); close(lock_fd);
    return EX_OK_CODE;
}

int cmd_recover(const guard_ctx_t *ctx) {
    char eb[512] = {0};
    int lock_fd = acquire_commit_lock(ctx);
    if (lock_fd < 0) return EX_TEMPFAIL_CODE;

    char secret[65];
    if (read_ctrl_secret(ctx, secret, eb, sizeof(eb)) != 0) { close(lock_fd); fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE; }

    jval_t *meta = load_meta_json(ctx, eb, sizeof(eb));
    if (!meta || meta->type != J_OBJ) {
        jfree(meta); close(lock_fd);
        fprintf(stderr, "[ERR_STAGE=RECOVER][ERR_CODE=MISSING_OR_CORRUPT_META] %s\n", eb);
        return EX_DATAERR_CODE;
    }
    int min_epoch = (int)jobj_int(meta, "minSynthEpoch", -1);
    if (min_epoch <= 0) {
        jfree(meta); close(lock_fd);
        fprintf(stderr, "[ERR_STAGE=RECOVER][ERR_CODE=BAD_META_EPOCH] invalid minSynthEpoch in meta.json\n");
        return EX_DATAERR_CODE;
    }
    const char *mstatus = jobj_str(meta, "status", "UNKNOWN");
    pid_t meta_tpid = (pid_t)jobj_int(meta, "taintedPid", -1);
    uint64_t meta_tsec = (uint64_t)jobj_int(meta, "taintedStartTvsec", 0);
    uint64_t meta_tusec = (uint64_t)jobj_int(meta, "taintedStartTvusec", 0);

    char prev_tx[96] = "tx_recovered";
    const char *m_last = jobj_str(meta, "lastTxId", NULL);
    if (m_last && m_last[0]) snprintf(prev_tx, sizeof(prev_tx), "%s", m_last);

    char cur_tx_path[PATH_MAX];
    snprintf(cur_tx_path, sizeof(cur_tx_path), "%s/runtime/current_tx.json", ctx->root_dir);
    int had_orphan = 0; char orphan_st[64] = {0}, orphan_tx[96] = {0};
    pid_t cur_tpid = -1; uint64_t cur_tsec = 0, cur_tusec = 0;
    check_unfinished_current_tx(ctx, &had_orphan, orphan_st, orphan_tx, &cur_tpid, &cur_tsec, &cur_tusec);
    if (had_orphan && orphan_tx[0]) {
        snprintf(prev_tx, sizeof(prev_tx), "%s_rec", orphan_tx);
    }

    int is_done_orphan = (strcmp(orphan_st, "VERIFYING") == 0 ||
                          strcmp(orphan_st, "APPLIED") == 0 ||
                          strcmp(orphan_st, "ROLLED_BACK") == 0 ||
                          strcmp(orphan_st, "REJECTED_UNCHANGED") == 0);
    int requires_pid_recycle = (strcmp(mstatus, "INDETERMINATE_LOCKED") == 0) ||
        (had_orphan && !is_done_orphan);
    if (requires_pid_recycle) {
        pid_t tpid = (meta_tpid > 0) ? meta_tpid : cur_tpid;
        uint64_t tsec = (meta_tpid > 0) ? meta_tsec : cur_tsec;
        uint64_t tusec = (meta_tpid > 0) ? meta_tusec : cur_tusec;

        uid_t lu = 0; uint64_t lsec = 0, lusec = 0;
        int tainted_alive = (tpid > 0 && get_pid_bsd_gen(tpid, &lu, &lsec, &lusec) == 0 && lsec == tsec && lusec == tusec);
        pid_t cur_kpid = -1; uint64_t cur_ksec = 0, cur_kusec = 0;
        int kgen_ok = (read_kernel_gen(ctx, &cur_kpid, &cur_ksec, &cur_kusec, eb, sizeof(eb)) == 0);
        int same_kgen = (kgen_ok && tpid > 0 && cur_kpid == tpid && cur_ksec == tsec && cur_kusec == tusec);

        if (tpid <= 0 || tainted_alive || same_kgen || !kgen_ok) {
            save_meta_json_ex(ctx, "INDETERMINATE_LOCKED", min_epoch, prev_tx, tpid, tsec, tusec);
            jfree(meta); close(lock_fd);
            fprintf(stderr, "[ERR_STAGE=RECOVER][ERR_CODE=TAINTED_KERNEL_STILL_ALIVE] tainted Mihomo pid=%d still alive or kernel.gen not recycled; refusing unlock without controller write\n", (int)tpid);
            return EX_STATE_LOCKED_CODE;
        }
    }

    if (verify_ctrl_port_owner(ctx, eb, sizeof(eb)) != 0) {
        jfree(meta); close(lock_fd);
        fprintf(stderr, "%s\n", eb);
        return EX_TEMPFAIL_CODE;
    }

    char active_yaml_path[PATH_MAX];
    snprintf(active_yaml_path, sizeof(active_yaml_path), "%s/runtime/active.yaml", ctx->root_dir);
    jval_t *act_obj = NULL; char act_san[65], act_rl[65];
    if (load_yaml_as_public_state(active_yaml_path, ctx->expected_owner, secret, &act_obj, act_san, act_rl, eb, sizeof(eb)) != 0) {
        jfree(meta); close(lock_fd); fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE;
    }

    pid_t kpid = -1; uint64_t ksec = 0, kusec = 0;
    read_kernel_gen(ctx, &kpid, &ksec, &kusec, eb, sizeof(eb));

    if (verify_live_kernel_matches(ctx, secret, act_obj, act_rl, eb, sizeof(eb)) != 0) {
        char put_body[PATH_MAX + 64];
        snprintf(put_body, sizeof(put_body), "{\"path\":\"%s\"}", active_yaml_path);
        http_resp_t res;
        ctrl_http_req(ctx, secret, "PUT", "/configs?force=false", put_body, ctx->put_timeout_ms, 0, &res);
        int bad = res.timed_out || res.transport_err || res.http_status != 204;
        http_resp_free(&res);
        if (bad || verify_live_kernel_matches(ctx, secret, act_obj, act_rl, eb, sizeof(eb)) != 0) {
            save_meta_json_ex(ctx, "INDETERMINATE_LOCKED", min_epoch, prev_tx, kpid, ksec, kusec);
            jfree(act_obj); jfree(meta); close(lock_fd);
            fprintf(stderr, "[ERR_STAGE=RECOVER][ERR_CODE=RECOVER_CONVERGE_FAIL] live kernel failed to converge to active.yaml\n");
            return EX_STATE_LOCKED_CODE;
        }
    }

    if (save_meta_json_ex(ctx, "HEALTHY", min_epoch, prev_tx, 0, 0, 0) != 0) {
        jfree(act_obj); jfree(meta); close(lock_fd);
        fprintf(stderr, "[ERR_STAGE=RECOVER][ERR_CODE=META_WRITE_FAIL] failed saving HEALTHY meta.json\n");
        return EX_TEMPFAIL_CODE;
    }
    unlink(cur_tx_path);
    printf("{\"ok\":true,\"hadOrphanTx\":%s,\"convergedSanitizedDigest\":\"%s\",\"convergedRulesDigest\":\"%s\"}\n",
           had_orphan ? "true" : "false", act_san, act_rl);
    jfree(act_obj); jfree(meta); close(lock_fd);
    return EX_OK_CODE;
}

static int run_netsetup_argv(const char *bin, char *const argv[]) {
    pid_t pid = fork();
    if (pid < 0) return -1;
    if (pid == 0) {
        int max_fd = getdtablesize(); if (max_fd > 4096) max_fd = 4096;
        for (int fd = 3; fd < max_fd; fd++) close(fd);
        char *const envp[] = { "PATH=/usr/sbin:/sbin:/usr/bin:/bin", NULL };
        execve(bin, argv, envp);
        _exit(127);
    }
    int st = 0;
    if (waitpid_bounded(pid, &st, 5000) != 0) return -1;
    return (WIFEXITED(st) && WEXITSTATUS(st) == 0) ? 0 : -1;
}

static int capture_netsetup_stdout(const char *bin, char *const argv[], char *out_buf, size_t out_cap) {
    if (!out_buf || out_cap == 0) return -1;
    out_buf[0] = '\0';
    int pfd[2];
    if (pipe(pfd) != 0) return -1;
    pid_t pid = fork();
    if (pid < 0) { close(pfd[0]); close(pfd[1]); return -1; }
    if (pid == 0) {
        close(pfd[0]);
        dup2(pfd[1], STDOUT_FILENO);
        int devnull = open("/dev/null", O_RDWR);
        if (devnull >= 0) { dup2(devnull, STDERR_FILENO); close(devnull); }
        close(pfd[1]);
        int max_fd = getdtablesize(); if (max_fd > 4096) max_fd = 4096;
        for (int fd = 3; fd < max_fd; fd++) close(fd);
        char *const envp[] = { "PATH=/usr/sbin:/sbin:/usr/bin:/bin", NULL };
        execve(bin, argv, envp);
        _exit(127);
    }
    close(pfd[1]);
    size_t off = 0;
    while (off + 1 < out_cap) {
        ssize_t n = read(pfd[0], out_buf + off, out_cap - 1 - off);
        if (n > 0) off += (size_t)n;
        else if (n < 0 && errno == EINTR) continue;
        else break;
    }
    out_buf[off] = '\0';
    close(pfd[0]);
    int st = 0;
    if (waitpid_bounded(pid, &st, 5000) != 0) return -1;
    return (WIFEXITED(st) && WEXITSTATUS(st) == 0) ? 0 : -1;
}

static int is_non_hermes_proxy_enabled(const char *txt, int mixed_port) {
    if (!strstr(txt, "Enabled: Yes")) return 0;
    char exp_port[32];
    snprintf(exp_port, sizeof(exp_port), "Port: %d", mixed_port);
    if (strstr(txt, "Server: 127.0.0.1") && strstr(txt, exp_port)) return 0;
    return 1;
}

static int precheck_nic_takeover_allowed(const char *ns, const char *svc_name, int mixed_port, char *eb, size_t ec) {
    char b_pac[512], b_wpad[512], b_info[1024], b_wp[512], b_swp[512], b_sk[512];
    char *q_pac[]  = { (char *)ns, "-getautoproxyurl", (char *)svc_name, NULL };
    char *q_wpad[] = { (char *)ns, "-getproxyautodiscovery", (char *)svc_name, NULL };
    char *q_info[] = { (char *)ns, "-getinfo", (char *)svc_name, NULL };
    char *q_wp[]   = { (char *)ns, "-getwebproxy", (char *)svc_name, NULL };
    char *q_swp[]  = { (char *)ns, "-getsecurewebproxy", (char *)svc_name, NULL };
    char *q_sk[]   = { (char *)ns, "-getsocksfirewallproxy", (char *)svc_name, NULL };

    if (capture_netsetup_stdout(ns, q_pac, b_pac, sizeof(b_pac)) != 0 ||
        capture_netsetup_stdout(ns, q_wpad, b_wpad, sizeof(b_wpad)) != 0 ||
        capture_netsetup_stdout(ns, q_info, b_info, sizeof(b_info)) != 0 ||
        capture_netsetup_stdout(ns, q_wp, b_wp, sizeof(b_wp)) != 0 ||
        capture_netsetup_stdout(ns, q_swp, b_swp, sizeof(b_swp)) != 0 ||
        capture_netsetup_stdout(ns, q_sk, b_sk, sizeof(b_sk)) != 0) {
        snprintf(eb, ec, "[ERR_STAGE=NIC_PRECHECK][ERR_CODE=PRECHECK_QUERY_FAIL] failed querying existing settings for %s", svc_name);
        return -1;
    }
    if (strstr(b_pac, "Enabled: Yes") ||
        strstr(b_wpad, "Auto Proxy Discovery: On") || strstr(b_wpad, "Enabled: Yes") ||
        strstr(b_info, "IPv6: Manual") ||
        is_non_hermes_proxy_enabled(b_wp, mixed_port) ||
        is_non_hermes_proxy_enabled(b_swp, mixed_port) ||
        is_non_hermes_proxy_enabled(b_sk, mixed_port)) {
        snprintf(eb, ec, "[ERR_STAGE=NIC_PRECHECK][ERR_CODE=UNSUPPORTED_EXISTING_PROXY_OR_STATIC_V6] service '%s' has active PAC/WPAD/Manual-IPv6/third-party-proxy; refusing destructive takeover", svc_name);
        return -1;
    }
    return 0;
}

static int is_safe_token(const char *s, int allow_space) {
    if (!s || !s[0] || s[0] == '-' || strlen(s) > 96) return 0;
    for (size_t i = 0; s[i]; i++) {
        unsigned char c = (unsigned char)s[i];
        if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '/') continue;
        if (allow_space && (c == ' ' || c == '(' || c == ')')) continue;
        return 0;
    }
    return 1;
}

static void flush_macos_dns_cache_if_prod(const guard_ctx_t *ctx) {
    if (!ctx || ctx->expected_owner != 0) return;
    char *f1[] = { "/usr/bin/dscacheutil", "-flushcache", NULL };
    char *f2[] = { "/usr/bin/killall", "-HUP", "mDNSResponder", NULL };
    (void)run_netsetup_argv("/usr/bin/dscacheutil", f1);
    (void)run_netsetup_argv("/usr/bin/killall", f2);
}

int cmd_ctl(const guard_ctx_t *ctx, const char *verb, const char *arg1, const char *arg2) {
    char eb[512] = {0};
    if (!verb) return EX_DATAERR_CODE;

    if (strcmp(verb, "read-status") == 0) {
        char secret[65];
        if (read_ctrl_secret(ctx, secret, eb, sizeof(eb)) != 0) { fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE; }
        jval_t *meta = load_meta_json(ctx, eb, sizeof(eb));
        if (!meta || meta->type != J_OBJ) { jfree(meta); fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE; }
        char active_yaml_path[PATH_MAX];
        snprintf(active_yaml_path, sizeof(active_yaml_path), "%s/runtime/active.yaml", ctx->root_dir);
        jval_t *act = NULL; char act_san[65], act_rl[65];
        if (load_yaml_as_public_state(active_yaml_path, ctx->expected_owner, secret, &act, act_san, act_rl, eb, sizeof(eb)) != 0) {
            jfree(meta); fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE;
        }
        jfree(act);
        char peb[256] = {0};
        pid_t kpid = 0; uint64_t ks = 0, ku = 0;
        int kalive = (verify_ctrl_port_owner(ctx, peb, sizeof(peb)) == 0 && read_kernel_gen(ctx, &kpid, &ks, &ku, peb, sizeof(peb)) == 0);
        printf("{\"ok\":true,\"status\":\"%s\",\"minSynthEpoch\":%lld,\"lastTxId\":\"%s\",\"activeSanitizedDigest\":\"%s\",\"activeRulesDigest\":\"%s\",\"kernelAlive\":%s,\"kernelPid\":%d}\n",
               jobj_str(meta, "status", "UNKNOWN"),
               (long long)jobj_int(meta, "minSynthEpoch", 0),
               jobj_str(meta, "lastTxId", ""),
               act_san, act_rl,
               kalive ? "true" : "false",
               kalive ? (int)kpid : 0);
        jfree(meta);
        return EX_OK_CODE;
    }

    if (strcmp(verb, "stop-daemon") == 0) {
        const char *gfiles[2] = { "runtime/guard.gen", "runtime/kernel.gen" };
        for (int gi = 0; gi < 2; gi++) {
            char *gb = NULL; size_t gl = 0;
            if (read_root_file_0600(ctx, gfiles[gi], 4096, &gb, &gl, eb, sizeof(eb)) == 0) {
                jval_t *gj = jparse_strict(gb, gl, 3, eb, sizeof(eb));
                free(gb);
                pid_t tpid = (pid_t)jobj_int(gj, "pid", -1);
                uint64_t tsec = (uint64_t)jobj_int(gj, "startTvsec", 0);
                uint64_t tusec = (uint64_t)jobj_int(gj, "startTvusec", 0);
                jfree(gj);
                uid_t lu = 0; uint64_t ls = 0, lu_s = 0;
                if (tpid > 1 && get_pid_bsd_gen(tpid, &lu, &ls, &lu_s) == 0 &&
                    lu == ctx->expected_owner && ls == tsec && lu_s == tusec) {
                    kill(tpid, SIGTERM);
                    for (int w = 0; w < 70; w++) {
                        usleep(50000);
                        if (get_pid_bsd_gen(tpid, &lu, &ls, &lu_s) != 0 || ls != tsec || lu_s != tusec) break;
                    }
                    if (get_pid_bsd_gen(tpid, &lu, &ls, &lu_s) == 0 && ls == tsec && lu_s == tusec) {
                        kill(tpid, SIGKILL);
                        usleep(50000);
                    }
                }
            }
            char gp[PATH_MAX];
            snprintf(gp, sizeof(gp), "%s/%s", ctx->root_dir, gfiles[gi]);
            unlink(gp);
        }
        printf("{\"ok\":true,\"stopped\":true}\n");
        return EX_OK_CODE;
    }

    if (strcmp(verb, "probe-delay") == 0) {
        static const char *const k_allow_probe[] = {
            "EXIT-US", "EXIT-US2", "EXIT-TW", "EXIT-JP", "EXIT-HK",
            "🇺🇲 美国中转", "🇯🇵 日本中转", "🇭🇰 香港中转", NULL
        };
        int allowed = 0;
        for (int i = 0; k_allow_probe[i]; i++) {
            if (arg1 && strcmp(arg1, k_allow_probe[i]) == 0) { allowed = 1; break; }
        }
        if (!allowed) {
            fprintf(stderr, "[ERR_STAGE=CTL][ERR_CODE=FORBIDDEN_PROBE_GROUP] group not in probe allowlist\n");
            return EX_DATAERR_CODE;
        }
        char secret[65];
        if (read_ctrl_secret(ctx, secret, eb, sizeof(eb)) != 0) { fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE; }
        char enc[256]; size_t ei = 0;
        static const char *hex = "0123456789ABCDEF";
        for (const unsigned char *u = (const unsigned char *)arg1; *u && ei + 4 < sizeof(enc); u++) {
            if ((*u >= 'A' && *u <= 'Z') || (*u >= 'a' && *u <= 'z') || (*u >= '0' && *u <= '9') || *u == '-') {
                enc[ei++] = (char)*u;
            } else {
                enc[ei++] = '%'; enc[ei++] = hex[(*u >> 4) & 0xF]; enc[ei++] = hex[*u & 0xF];
            }
        }
        enc[ei] = '\0';
        char url_path[512];
        snprintf(url_path, sizeof(url_path), "/proxies/%s/delay?url=https%%3A%%2F%%2Fwww.gstatic.com%%2Fgenerate_204&timeout=4000", enc);
        http_resp_t r;
        ctrl_http_req(ctx, secret, "GET", url_path, NULL, 4500, 0, &r);
        if (r.untrusted_peer) { fprintf(stderr, "%s\n", r.peer_err); http_resp_free(&r); return EX_TEMPFAIL_CODE; }
        if (r.timed_out || r.transport_err || r.http_status < 200 || r.http_status >= 300) {
            int code = r.http_status; http_resp_free(&r);
            fprintf(stderr, "[ERR_STAGE=CTL][ERR_CODE=PROBE_HTTP_FAIL] status=%d\n", code);
            return EX_TEMPFAIL_CODE;
        }
        if (r.body && r.body_len > 0) fwrite(r.body, 1, r.body_len, stdout);
        else printf("{\"delay\":null}\n");
        printf("\n");
        http_resp_free(&r);
        return EX_OK_CODE;
    }

    if (strcmp(verb, "select-group") == 0) {
        static const char *const k_chs[] = { "CH-claude", "CH-gemini", "CH-openai", "CH-ai-other", "CH-daily", NULL };
        static const char *const k_exs[] = { "EXIT-US", "EXIT-US2", "EXIT-TW", "EXIT-JP", "EXIT-HK", NULL };
        int ok_ch = 0, ok_ex = 0;
        for (int i = 0; k_chs[i]; i++) if (arg1 && strcmp(arg1, k_chs[i]) == 0) ok_ch = 1;
        for (int i = 0; k_exs[i]; i++) if (arg2 && strcmp(arg2, k_exs[i]) == 0) ok_ex = 1;
        if (!ok_ch || !ok_ex) {
            fprintf(stderr, "[ERR_STAGE=CTL][ERR_CODE=FORBIDDEN_SELECT_ARGS] invalid group or target\n");
            return EX_DATAERR_CODE;
        }
        char secret[65];
        if (read_ctrl_secret(ctx, secret, eb, sizeof(eb)) != 0) { fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE; }
        char upath[128], body[128];
        snprintf(upath, sizeof(upath), "/proxies/%s", arg1);
        snprintf(body, sizeof(body), "{\"name\":\"%s\"}", arg2);
        http_resp_t r;
        ctrl_http_req(ctx, secret, "PUT", upath, body, 2000, 0, &r);
        if (r.untrusted_peer) { fprintf(stderr, "%s\n", r.peer_err); http_resp_free(&r); return EX_TEMPFAIL_CODE; }
        if (r.timed_out || r.transport_err || r.http_status < 200 || r.http_status >= 300) {
            int code = r.http_status; http_resp_free(&r);
            fprintf(stderr, "[ERR_STAGE=CTL][ERR_CODE=SELECT_HTTP_FAIL] status=%d\n", code);
            return EX_TEMPFAIL_CODE;
        }
        http_resp_free(&r);
        printf("{\"ok\":true,\"group\":\"%s\",\"selected\":\"%s\"}\n", arg1, arg2);
        return EX_OK_CODE;
    }

    if (strcmp(verb, "read-rules") == 0 || strcmp(verb, "read-proxies") == 0 ||
        strcmp(verb, "read-connections") == 0 || strcmp(verb, "close-connections") == 0) {
        char secret[65];
        if (read_ctrl_secret(ctx, secret, eb, sizeof(eb)) != 0) { fprintf(stderr, "%s\n", eb); return EX_DATAERR_CODE; }
        const char *m = strcmp(verb, "close-connections") == 0 ? "DELETE" : "GET";
        const char *p = strcmp(verb, "read-rules") == 0 ? "/rules" :
                        (strcmp(verb, "read-proxies") == 0 ? "/proxies" : "/connections");
        http_resp_t r;
        ctrl_http_req(ctx, secret, m, p, NULL, 2000, 0, &r);
        if (r.untrusted_peer) {
            fprintf(stderr, "%s\n", r.peer_err);
            http_resp_free(&r);
            return EX_TEMPFAIL_CODE;
        }
        if (r.timed_out || r.transport_err || r.http_status < 200 || r.http_status >= 300) {
            int code = r.http_status;
            http_resp_free(&r);
            fprintf(stderr, "[ERR_STAGE=CTL][ERR_CODE=CTRL_HTTP_FAIL] %s %s status=%d\n", m, p, code);
            return EX_TEMPFAIL_CODE;
        }
        if (r.body && r.body_len > 0) fwrite(r.body, 1, r.body_len, stdout);
        else printf("{\"ok\":true}\n");
        printf("\n");
        http_resp_free(&r);
        return EX_OK_CODE;
    }

    if (strcmp(verb, "enforce-nic-shield") == 0) {
        if (!is_safe_token(arg1, 0) || !is_safe_token(arg2, 1)) {
            fprintf(stderr, "[ERR_STAGE=CTL][ERR_CODE=INVALID_NIC_ARGS] service_id and service_name required\n");
            return EX_DATAERR_CODE;
        }
        {
            char *braw = NULL; size_t blen = 0;
            if (read_root_file_0600(ctx, "runtime/net-baseline.json", 32768, &braw, &blen, eb, sizeof(eb)) == 0) {
                jval_t *ba = jparse_strict(braw, blen, 5, eb, sizeof(eb));
                free(braw);
                const jval_t *ent = (ba && ba->type == J_OBJ) ? jobj_get(ba, arg1) : NULL;
                const char *exp_name = (ent && ent->type == J_OBJ) ? jobj_str(ent, "serviceName", NULL) : NULL;
                if (exp_name && strcmp(exp_name, arg2) != 0) {
                    jfree(ba);
                    fprintf(stderr, "[ERR_STAGE=CTL][ERR_CODE=NIC_ID_NAME_MISMATCH] serviceId '%s' bound to '%s', got '%s'\n", arg1, exp_name, arg2);
                    return EX_DATAERR_CODE;
                }
                jfree(ba);
            }
        }
        const char *ns = ctx->netsetup_bin;
        if (precheck_nic_takeover_allowed(ns, arg2, ctx->ports.mixed_port, eb, sizeof(eb)) != 0) {
            fprintf(stderr, "%s\n", eb);
            return EX_STATE_LOCKED_CODE;
        }
        char port_s[16];
        snprintf(port_s, sizeof(port_s), "%d", ctx->ports.mixed_port);
        char *c1[]  = { (char *)ns, "-setautoproxystate", (char *)arg2, "off", NULL };
        char *c2[]  = { (char *)ns, "-setproxyautodiscovery", (char *)arg2, "off", NULL };
        char *cb[]  = { (char *)ns, "-setproxybypassdomains", (char *)arg2, "127.0.0.1", "localhost", "::1", "*.local", "192.168.0.0/16", "10.0.0.0/8", "172.16.0.0/12", NULL };
        char *c3[]  = { (char *)ns, "-setwebproxy", (char *)arg2, "127.0.0.1", port_s, NULL };
        char *c3s[] = { (char *)ns, "-setwebproxystate", (char *)arg2, "on", NULL };
        char *c4[]  = { (char *)ns, "-setsecurewebproxy", (char *)arg2, "127.0.0.1", port_s, NULL };
        char *c4s[] = { (char *)ns, "-setsecurewebproxystate", (char *)arg2, "on", NULL };
        char *c5[]  = { (char *)ns, "-setsocksfirewallproxy", (char *)arg2, "127.0.0.1", port_s, NULL };
        char *c5s[] = { (char *)ns, "-setsocksfirewallproxystate", (char *)arg2, "on", NULL };
        char *c6[]  = { (char *)ns, "-setdnsservers", (char *)arg2, "198.18.0.2", NULL };
        char *c7[]  = { (char *)ns, "-setv6off", (char *)arg2, NULL };
        if (run_netsetup_argv(ns, c1) || run_netsetup_argv(ns, c2) || run_netsetup_argv(ns, cb) ||
            run_netsetup_argv(ns, c3) || run_netsetup_argv(ns, c3s) ||
            run_netsetup_argv(ns, c4) || run_netsetup_argv(ns, c4s) ||
            run_netsetup_argv(ns, c5) || run_netsetup_argv(ns, c5s) ||
            run_netsetup_argv(ns, c6) || run_netsetup_argv(ns, c7)) {
            fprintf(stderr, "[ERR_STAGE=CTL][ERR_CODE=NETSETUP_FAIL] enforce-nic-shield failed for %s\n", arg2);
            return EX_TEMPFAIL_CODE;
        }
        flush_macos_dns_cache_if_prod(ctx);
        printf("{\"ok\":true,\"action\":\"enforce-nic-shield\",\"serviceId\":\"%s\",\"serviceName\":\"%s\"}\n", arg1, arg2);
        return EX_OK_CODE;
    }

    if (strcmp(verb, "emergency-restore") == 0) {
        if (!is_safe_token(arg1, 0) || !is_safe_token(arg2, 1)) {
            fprintf(stderr, "[ERR_STAGE=CTL][ERR_CODE=INVALID_NIC_ARGS] service_id and service_name required\n");
            return EX_DATAERR_CODE;
        }
        const char *ns = ctx->netsetup_bin;
        char *braw = NULL; size_t blen = 0;
        jval_t *base_all = NULL;
        if (read_root_file_0600(ctx, "runtime/net-baseline.json", 32768, &braw, &blen, eb, sizeof(eb)) == 0) {
            base_all = jparse_strict(braw, blen, 5, eb, sizeof(eb));
            free(braw);
        }
        const jval_t *entry = (base_all && base_all->type == J_OBJ) ? jobj_get(base_all, arg1) : NULL;
        const char *exp_name = (entry && entry->type == J_OBJ) ? jobj_str(entry, "serviceName", NULL) : NULL;
        if (exp_name && strcmp(exp_name, arg2) != 0) {
            jfree(base_all);
            fprintf(stderr, "[ERR_STAGE=NIC_RESTORE][ERR_CODE=NIC_ID_NAME_MISMATCH] serviceId '%s' bound to '%s', got '%s'\n", arg1, exp_name, arg2);
            return EX_DATAERR_CODE;
        }
        int untainted = 0;
        if (entry && entry->type == J_OBJ && !jobj_bool(entry, "taintedByHermes", 0)) {
            if (jobj_bool(entry, "origWebProxy", 0) || jobj_bool(entry, "origSecureWebProxy", 0) || jobj_bool(entry, "origSocksProxy", 0)) {
                jfree(base_all);
                fprintf(stderr, "[ERR_STAGE=NIC_RESTORE][ERR_CODE=SNAPSHOT_HAD_ENABLED_PROXY] refusing blind proxy enable without host/port\n");
                return EX_STATE_LOCKED_CODE;
            }
            untainted = 1;
        }

        const char *expected_v6 = "Off";
        const char *expected_first_dns = NULL;
        int set_err = 0;

        if (untainted) {
            jval_t *dns_arr = jobj_get(entry, "origDnsServers");
            if (!dns_arr || dns_arr->type != J_ARR || dns_arr->arr.len == 0) {
                char *cd[] = { (char *)ns, "-setdnsservers", (char *)arg2, "Empty", NULL };
                if (run_netsetup_argv(ns, cd) != 0) set_err = 1;
            } else {
                char *cd[12] = { (char *)ns, "-setdnsservers", (char *)arg2, NULL };
                size_t k = 0;
                for (; k < dns_arr->arr.len && k < 8; k++) {
                    if (!dns_arr->arr.items[k] || dns_arr->arr.items[k]->type != J_STR) { set_err = 1; break; }
                    cd[3 + k] = dns_arr->arr.items[k]->str_v;
                }
                if (!set_err && k > 0) {
                    expected_first_dns = cd[3];
                    cd[3 + k] = NULL;
                    if (run_netsetup_argv(ns, cd) != 0) set_err = 1;
                }
            }
            expected_v6 = (strcmp(jobj_str(entry, "origIpv6Mode", "Off"), "Automatic") == 0) ? "Automatic" : "Off";
            const char *v6flag = (strcmp(expected_v6, "Automatic") == 0) ? "-setv6automatic" : "-setv6off";
            char *cv6[] = { (char *)ns, (char *)v6flag, (char *)arg2, NULL };
            char *cp1[] = { (char *)ns, "-setwebproxystate", (char *)arg2, "off", NULL };
            char *cp2[] = { (char *)ns, "-setsecurewebproxystate", (char *)arg2, "off", NULL };
            char *cp3[] = { (char *)ns, "-setsocksfirewallproxystate", (char *)arg2, "off", NULL };
            char *cp4[] = { (char *)ns, "-setautoproxystate", (char *)arg2, "off", NULL };
            char *cp5[] = { (char *)ns, "-setproxyautodiscovery", (char *)arg2, "off", NULL };
            if (run_netsetup_argv(ns, cv6) || run_netsetup_argv(ns, cp1) || run_netsetup_argv(ns, cp2) ||
                run_netsetup_argv(ns, cp3) || run_netsetup_argv(ns, cp4) || run_netsetup_argv(ns, cp5)) set_err = 1;
        } else {
            expected_v6 = "Off";
            char *cd[] = { (char *)ns, "-setdnsservers", (char *)arg2, "Empty", NULL };
            char *cv6[] = { (char *)ns, "-setv6off", (char *)arg2, NULL };
            char *cp1[] = { (char *)ns, "-setwebproxystate", (char *)arg2, "off", NULL };
            char *cp2[] = { (char *)ns, "-setsecurewebproxystate", (char *)arg2, "off", NULL };
            char *cp3[] = { (char *)ns, "-setsocksfirewallproxystate", (char *)arg2, "off", NULL };
            char *cp4[] = { (char *)ns, "-setautoproxystate", (char *)arg2, "off", NULL };
            char *cp5[] = { (char *)ns, "-setproxyautodiscovery", (char *)arg2, "off", NULL };
            if (run_netsetup_argv(ns, cd) || run_netsetup_argv(ns, cv6) || run_netsetup_argv(ns, cp1) ||
                run_netsetup_argv(ns, cp2) || run_netsetup_argv(ns, cp3) || run_netsetup_argv(ns, cp4) ||
                run_netsetup_argv(ns, cp5)) set_err = 1;
        }

        if (set_err) {
            jfree(base_all);
            fprintf(stderr, "[ERR_STAGE=NIC_RESTORE][ERR_CODE=NETSETUP_CMD_FAIL] one or more networksetup commands failed for %s\n", arg2);
            return EX_TEMPFAIL_CODE;
        }

        char rb_dns[512], rb_info[1024], rb_wp[512], rb_swp[512], rb_sk[512];
        char *qd[] = { (char *)ns, "-getdnsservers", (char *)arg2, NULL };
        char *qi[] = { (char *)ns, "-getinfo", (char *)arg2, NULL };
        char *qw[] = { (char *)ns, "-getwebproxy", (char *)arg2, NULL };
        char *qsw[] = { (char *)ns, "-getsecurewebproxy", (char *)arg2, NULL };
        char *qsk[] = { (char *)ns, "-getsocksfirewallproxy", (char *)arg2, NULL };
        if (capture_netsetup_stdout(ns, qd, rb_dns, sizeof(rb_dns)) != 0 ||
            capture_netsetup_stdout(ns, qi, rb_info, sizeof(rb_info)) != 0 ||
            capture_netsetup_stdout(ns, qw, rb_wp, sizeof(rb_wp)) != 0 ||
            capture_netsetup_stdout(ns, qsw, rb_swp, sizeof(rb_swp)) != 0 ||
            capture_netsetup_stdout(ns, qsk, rb_sk, sizeof(rb_sk)) != 0) {
            jfree(base_all);
            fprintf(stderr, "[ERR_STAGE=NIC_RESTORE][ERR_CODE=RESTORE_READBACK_QUERY_FAIL] failed reading back settings for %s\n", arg2);
            return EX_TEMPFAIL_CODE;
        }

        int dns_ok = expected_first_dns ? (strstr(rb_dns, expected_first_dns) != NULL)
                                        : (strstr(rb_dns, "There aren't any DNS Servers") != NULL);
        int v6_ok = (strcmp(expected_v6, "Automatic") == 0)
                    ? (strstr(rb_info, "IPv6: Off") == NULL && strstr(rb_info, "IPv6: Manual") == NULL)
                    : (strstr(rb_info, "IPv6: Off") != NULL);
        int px_off_ok = (strstr(rb_wp, "Enabled: No") != NULL &&
                         strstr(rb_swp, "Enabled: No") != NULL &&
                         strstr(rb_sk, "Enabled: No") != NULL);

        if (!dns_ok || !v6_ok || !px_off_ok) {
            jfree(base_all);
            fprintf(stderr, "[ERR_STAGE=NIC_RESTORE][ERR_CODE=RESTORE_READBACK_MISMATCH] readback mismatch dnsOk=%d v6Ok=%d pxOffOk=%d\n",
                    dns_ok, v6_ok, px_off_ok);
            return EX_TEMPFAIL_CODE;
        }

        flush_macos_dns_cache_if_prod(ctx);
        printf("{\"ok\":true,\"source\":\"%s\",\"serviceId\":\"%s\",\"restoredIpv6\":\"%s\",\"readbackVerified\":true}\n",
               untainted ? "exact_pre_takeover_snapshot" : "untainted_first_migration_fallback", arg1, expected_v6);
        jfree(base_all);
        return EX_OK_CODE;
    }

    fprintf(stderr, "[ERR_STAGE=CTL][ERR_CODE=UNKNOWN_VERB] unknown ctl verb '%s'\n", verb);
    return EX_DATAERR_CODE;
}

// Sonnet N1 Option 1: before detached daemon gives up after 5 kernel crashes in 60s,
// restore all baseline & active NICs via emergency-restore so dead :17897 / 198.18.0.2 never bricks host networking.
void handle_detached_crash_giveup(const guard_ctx_t *ctx) {
    char eb[512] = {0};
    char restored_names[16][100];
    int restored_cnt = 0;
    int ok_cnt = 0;

    char *braw = NULL; size_t blen = 0;
    if (read_root_file_0600(ctx, "runtime/net-baseline.json", 32768, &braw, &blen, eb, sizeof(eb)) == 0) {
        jval_t *ba = jparse_strict(braw, blen, 5, eb, sizeof(eb));
        free(braw);
        if (ba && ba->type == J_OBJ) {
            for (size_t i = 0; i < ba->obj.len && restored_cnt < 16; i++) {
                const char *sid = ba->obj.entries[i].key;
                const jval_t *ent = ba->obj.entries[i].val;
                const char *sname = (ent && ent->type == J_OBJ) ? jobj_str(ent, "serviceName", NULL) : NULL;
                if (is_safe_token(sid, 0) && is_safe_token(sname, 1)) {
                    if (cmd_ctl(ctx, "emergency-restore", sid, sname) == EX_OK_CODE) ok_cnt++;
                    snprintf(restored_names[restored_cnt++], 100, "%s", sname);
                }
            }
        }
        jfree(ba);
    }

    char list_buf[2048] = {0};
    char *ql[] = { (char *)ctx->netsetup_bin, "-listallnetworkservices", NULL };
    if (capture_netsetup_stdout(ctx->netsetup_bin, ql, list_buf, sizeof(list_buf)) == 0) {
        char *savep = NULL;
        for (char *line = strtok_r(list_buf, "\r\n", &savep); line; line = strtok_r(NULL, "\r\n", &savep)) {
            while (*line == ' ' || *line == '\t') line++;
            if (!line[0] || strncmp(line, "An asterisk", 11) == 0 || line[0] == '*' || strstr(line, "Tailscale")) continue;
            int seen = 0;
            for (int k = 0; k < restored_cnt; k++) {
                if (strcmp(restored_names[k], line) == 0) { seen = 1; break; }
            }
            if (!seen && is_safe_token(line, 1)) {
                if (cmd_ctl(ctx, "emergency-restore", "DYNAMIC_NIC_GIVEUP", line) == EX_OK_CODE) ok_cnt++;
                if (restored_cnt < 16) snprintf(restored_names[restored_cnt++], 100, "%s", line);
            }
        }
    }

    char gup_path[PATH_MAX], ggen[PATH_MAX], kgen[PATH_MAX], gbuf[256];
    snprintf(gup_path, sizeof(gup_path), "%s/runtime/daemon-giveup.json", ctx->root_dir);
    snprintf(ggen, sizeof(ggen), "%s/runtime/guard.gen", ctx->root_dir);
    snprintf(kgen, sizeof(kgen), "%s/runtime/kernel.gen", ctx->root_dir);
    int n = snprintf(gbuf, sizeof(gbuf),
                     "{\"reason\":\"CRASH_LOOP_5X_60S\",\"action\":\"AUTO_EMERGENCY_RESTORED\",\"attemptedServices\":%d,\"restoredOk\":%d,\"updatedAtEpoch\":%ld}\n",
                     restored_cnt, ok_cnt, (long)time(NULL));
    if (n > 0) write_file_atomic_0600(gup_path, gbuf, (size_t)n);
    unlink(ggen);
    unlink(kgen);
}
