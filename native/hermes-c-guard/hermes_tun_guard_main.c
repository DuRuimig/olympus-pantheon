// OLYMPUS · II HERMES v16.2 — Unified Privileged Guard & Transactional Commit Broker
// Production entrypoint parses & enforces ALL subcommands:
//   run | preflight | commit | rollback | recover | ctl <verb>

#include "guard_http_tx.h"

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/event.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#ifndef ALLOWED_UID
#error "ALLOWED_UID must be supplied at compile time via -DALLOWED_UID=$(id -u)"
#endif

static volatile pid_t g_child_pid = -1;
static volatile sig_atomic_t g_stop_requested = 0;

static void forward_term(int sig) {
    (void)sig;
    g_stop_requested = 1;
    if (g_child_pid > 0) kill(g_child_pid, SIGTERM);
}

static void noop_sigchld(int sig) { (void)sig; }

static void close_inherited_fds_from_except(int min_fd, int keep_fd) {
    int max_fd = getdtablesize();
    if (max_fd < 256 || max_fd > 65536) max_fd = 4096;
    for (int fd = min_fd; fd < max_fd; fd++) {
        if (fd != keep_fd) close(fd);
    }
}

static int terminate_and_reap_child(pid_t pid) {
    if (pid <= 0) return 0;
    int status = 0;
    pid_t w = waitpid(pid, &status, WNOHANG);
    if (w == pid) return WIFEXITED(status) ? WEXITSTATUS(status) : 128;
    kill(pid, SIGTERM);
    for (int i = 0; i < 35; i++) {
        w = waitpid(pid, &status, WNOHANG);
        if (w == pid) return WIFEXITED(status) ? WEXITSTATUS(status) : 128;
        usleep(100000);
    }
    kill(pid, SIGKILL);
    waitpid(pid, &status, 0);
    return 137;
}

static pid_t spawn_mihomo_child(const guard_ctx_t *ctx, const char *runtime_dir, const char *active_yaml, int lock_fd) {
    pid_t pid = fork();
    if (pid < 0) return -1;
    if (pid == 0) {
        close_inherited_fds_from_except(3, lock_fd);
        char *const clean_envp[] = {
            "HOME=/var/empty",
            "PATH=/usr/sbin:/sbin:/usr/bin:/bin",
            "GOGC=50",
            "GOMEMLIMIT=48MiB",
            NULL
        };
        char *const child_argv[] = { (char *)ctx->mihomo_bin, "-d", (char *)runtime_dir, "-f", (char *)active_yaml, NULL };
        execve(ctx->mihomo_bin, child_argv, clean_envp);
        _exit(127);
    }
    return pid;
}

static int cmd_run_daemon(const guard_ctx_t *ctx, int inject_kevent_fail, int detached_mode) {
    char runtime_dir[PATH_MAX], active_yaml[PATH_MAX], lock_path[PATH_MAX];
    snprintf(runtime_dir, sizeof(runtime_dir), "%s/runtime", ctx->root_dir);
    snprintf(active_yaml, sizeof(active_yaml), "%s/runtime/active.yaml", ctx->root_dir);
    snprintf(lock_path, sizeof(lock_path), "%s/runtime/kernel.pid.lock", ctx->root_dir);

    if (verify_path_chain_strict(ctx->mihomo_bin, ctx->expected_owner) != 0) {
        fprintf(stderr, "[ERR_STAGE=RUN][ERR_CODE=BAD_BIN_PATH] %s\n", ctx->mihomo_bin);
        return EX_DATAERR_CODE;
    }
    if (verify_path_chain_strict(active_yaml, ctx->expected_owner) != 0) {
        fprintf(stderr, "[ERR_STAGE=RUN][ERR_CODE=BAD_CONFIG_PATH] %s\n", active_yaml);
        return EX_DATAERR_CODE;
    }

    purge_stale_test_sandboxes(ctx);

    // Open WITHOUT O_CLOEXEC so the spawned Mihomo kernel inherits lock_fd;
    // even if guard itself is SIGKILLed leaving an orphan child, kernel.pid.lock remains held!
    int lock_fd = open(lock_path, O_CREAT | O_RDWR | O_NOFOLLOW, 0600);
    if (lock_fd < 0) return EX_DATAERR_CODE;
    if (flock(lock_fd, LOCK_EX | LOCK_NB) != 0) {
        fprintf(stderr, "[ERR_STAGE=RUN][ERR_CODE=ALREADY_RUNNING] kernel.pid.lock held\n");
        close(lock_fd);
        return EX_TEMPFAIL_CODE;
    }

    int ready_pipe[2] = { -1, -1 };
    if (detached_mode) {
        if (pipe(ready_pipe) != 0) { close(lock_fd); return EX_TEMPFAIL_CODE; }
        pid_t dpid = fork();
        if (dpid < 0) { close(ready_pipe[0]); close(ready_pipe[1]); close(lock_fd); return 124; }
        if (dpid > 0) {
            close(ready_pipe[1]);
            close(lock_fd); // detached child holds lock_fd
            char rmsg[256] = {0};
            ssize_t rn = read(ready_pipe[0], rmsg, sizeof(rmsg) - 1);
            close(ready_pipe[0]);
            if (rn > 0 && strncmp(rmsg, "{\"ok\":true", 10) == 0) {
                fwrite(rmsg, 1, (size_t)rn, stdout);
                return EX_OK_CODE;
            }
            int st = 0;
            waitpid(dpid, &st, 0);
            fprintf(stderr, "[ERR_STAGE=RUN][ERR_CODE=DETACH_START_FAIL] %s\n", rmsg[0] ? rmsg : "detached supervisor failed");
            return WIFEXITED(st) && WEXITSTATUS(st) != 0 ? WEXITSTATUS(st) : EX_DATAERR_CODE;
        }
        close(ready_pipe[0]);
        setsid();
        alarm(0); // clear starter-parent watchdog inside long-lived detached supervisor
        int dn = open("/dev/null", O_RDWR);
        if (dn >= 0) {
            dup2(dn, STDIN_FILENO);
            dup2(dn, STDOUT_FILENO);
            dup2(dn, STDERR_FILENO);
            if (dn > 2) close(dn);
        }
    }

    struct sigaction sa_term, sa_chld;
    memset(&sa_term, 0, sizeof(sa_term));
    sa_term.sa_handler = forward_term;
    sigemptyset(&sa_term.sa_mask);
    sigaction(SIGTERM, &sa_term, NULL);
    sigaction(SIGINT, &sa_term, NULL);
    if (!detached_mode) sigaction(SIGHUP, &sa_term, NULL);
    else signal(SIGHUP, SIG_IGN);

    memset(&sa_chld, 0, sizeof(sa_chld));
    sa_chld.sa_handler = noop_sigchld;
    sigemptyset(&sa_chld.sa_mask);
    sa_chld.sa_flags = SA_NOCLDSTOP;
    sigaction(SIGCHLD, &sa_chld, NULL);

    write_guard_gen_for_pid(ctx, getpid());
    {
        char gup_stale[PATH_MAX];
        snprintf(gup_stale, sizeof(gup_stale), "%s/runtime/daemon-giveup.json", ctx->root_dir);
        unlink(gup_stale);
    }

    pid_t pid = spawn_mihomo_child(ctx, runtime_dir, active_yaml, lock_fd);
    if (pid < 0) {
        if (detached_mode && ready_pipe[1] >= 0) close(ready_pipe[1]);
        close(lock_fd);
        return 124;
    }

    g_child_pid = pid;
    if (write_kernel_gen_for_pid(ctx, pid) != 0) {
        terminate_and_reap_child(pid);
        if (detached_mode && ready_pipe[1] >= 0) close(ready_pipe[1]);
        close(lock_fd);
        fprintf(stderr, "[ERR_STAGE=RUN][ERR_CODE=KERNEL_GEN_WRITE_FAIL] failed recording kernel.gen\n");
        return EX_DATAERR_CODE;
    }

    int kq = inject_kevent_fail ? -1 : kqueue();
    if (kq < 0) {
        terminate_and_reap_child(pid);
        if (detached_mode && ready_pipe[1] >= 0) close(ready_pipe[1]);
        close(lock_fd);
        return EX_KQUEUE_FAIL_CODE;
    }

    struct kevent changes[2];
    int nchanges = 0;
    if (!detached_mode) {
        EV_SET(&changes[nchanges++], STDIN_FILENO, EVFILT_READ, EV_ADD | EV_ENABLE, 0, 0, NULL);
    }
    EV_SET(&changes[nchanges++], (uintptr_t)pid, EVFILT_PROC, EV_ADD | EV_ENABLE | EV_ONESHOT, NOTE_EXIT, 0, NULL);

    if (kevent(kq, changes, nchanges, NULL, 0, NULL) < 0) {
        if (errno == ESRCH) {
            int st = 0;
            waitpid(pid, &st, 0);
            if (detached_mode && ready_pipe[1] >= 0) close(ready_pipe[1]);
            close(kq); close(lock_fd);
            return WIFEXITED(st) ? WEXITSTATUS(st) : 128;
        }
        terminate_and_reap_child(pid);
        if (detached_mode && ready_pipe[1] >= 0) close(ready_pipe[1]);
        close(kq); close(lock_fd);
        return EX_KQUEUE_FAIL_CODE;
    }

    {
        int st_early = 0;
        if (waitpid(pid, &st_early, WNOHANG) == pid) {
            if (detached_mode && ready_pipe[1] >= 0) close(ready_pipe[1]);
            close(kq); close(lock_fd);
            return WIFEXITED(st_early) ? WEXITSTATUS(st_early) : 128;
        }
    }

    if (detached_mode && ready_pipe[1] >= 0) {
        dprintf(ready_pipe[1], "{\"ok\":true,\"guardPid\":%d,\"kernelPid\":%d,\"detached\":true}\n", (int)getpid(), (int)pid);
        close(ready_pipe[1]);
        ready_pipe[1] = -1;
    }

    time_t respawn_win = time(NULL);
    int respawn_cnt = 0;
    struct kevent events[2];

    for (;;) {
        int nev = kevent(kq, NULL, 0, events, 2, NULL);
        if (nev < 0) {
            if (errno == EINTR) {
                if (g_stop_requested) {
                    terminate_and_reap_child(g_child_pid);
                    break;
                }
                int st = 0;
                if (waitpid(g_child_pid, &st, WNOHANG) == g_child_pid) {
                    if (!detached_mode) {
                        close(kq); close(lock_fd);
                        return WIFEXITED(st) ? WEXITSTATUS(st) : 128;
                    }
                }
                continue;
            }
            break;
        }
        int saw_child = 0, saw_eof = 0;
        for (int i = 0; i < nev; i++) {
            if (events[i].filter == EVFILT_PROC) saw_child = 1;
            if (!detached_mode && events[i].filter == EVFILT_READ && ((events[i].flags & EV_EOF) || events[i].data > 0)) {
                char drain[64];
                if (read(STDIN_FILENO, drain, sizeof(drain)) <= 0) saw_eof = 1;
            }
        }
        if (saw_child || saw_eof || g_stop_requested) {
            int st = 0;
            if (waitpid(g_child_pid, &st, WNOHANG) == g_child_pid) {
                if (!detached_mode || g_stop_requested) {
                    close(kq); close(lock_fd);
                    return WIFEXITED(st) ? WEXITSTATUS(st) : (128 + WTERMSIG(st));
                }
                // Detached self-healing: respawn mihomo-core if it crashed while Olympus UI/Bus is closed!
                time_t now_s = time(NULL);
                if (now_s - respawn_win > 60) { respawn_win = now_s; respawn_cnt = 0; }
                if (respawn_cnt >= 5) {
                    handle_detached_crash_giveup(ctx);
                    close(kq); close(lock_fd);
                    return EX_TEMPFAIL_CODE;
                }
                respawn_cnt++;
                int step_us = ctx->respawn_step_us > 0 ? ctx->respawn_step_us : 300000;
                usleep((useconds_t)(step_us * respawn_cnt));
                if (g_stop_requested) break;
                pid_t npid = spawn_mihomo_child(ctx, runtime_dir, active_yaml, lock_fd);
                if (npid < 0) {
                    handle_detached_crash_giveup(ctx);
                    close(kq); close(lock_fd);
                    return EX_TEMPFAIL_CODE;
                }
                g_child_pid = npid;
                write_kernel_gen_for_pid(ctx, npid);
                struct kevent rch;
                EV_SET(&rch, (uintptr_t)npid, EVFILT_PROC, EV_ADD | EV_ENABLE | EV_ONESHOT, NOTE_EXIT, 0, NULL);
                if (kevent(kq, &rch, 1, NULL, 0, NULL) < 0 && errno != ESRCH) {
                    terminate_and_reap_child(g_child_pid);
                    handle_detached_crash_giveup(ctx);
                    close(kq); close(lock_fd);
                    return EX_KQUEUE_FAIL_CODE;
                }
                continue;
            }
            if (saw_eof || g_stop_requested) {
                terminate_and_reap_child(g_child_pid);
                close(kq); close(lock_fd);
                return 0;
            }
        }
    }
    terminate_and_reap_child(g_child_pid);
    close(kq); close(lock_fd);
    return 0;
}

int main(int argc, char **argv) {
    umask(077);
    for (int fd = 0; fd <= 2; fd++) {
        if (fcntl(fd, F_GETFD) < 0 && errno == EBADF) {
            int dn = open("/dev/null", O_RDWR);
            if (dn < 0) _exit(126);
            if (dn != fd) {
                if (dup2(dn, fd) < 0) _exit(126);
                close(dn);
            }
        }
    }

    uid_t caller = getuid();
    if (caller != 0 && caller != (uid_t)ALLOWED_UID) {
        fprintf(stderr, "hermes-tun-guard: unauthorized uid %d\n", (int)caller);
        return 126;
    }

    guard_ctx_t ctx;
    memset(&ctx, 0, sizeof(ctx));
    ctx.root_dir = "/Library/Application Support/Olympus/hermes";
    ctx.mihomo_bin = "/Library/Application Support/Olympus/hermes/bin/mihomo-core";
    ctx.netsetup_bin = "/usr/sbin/networksetup";
    ctx.expected_owner = 0;
    ctx.caller_uid = caller;
    default_port_layout(&ctx.ports);
    ctx.put_timeout_ms = 4000;
    ctx.respawn_step_us = 300000;

    int inject_kevent_fail = 0;
    int detached_mode = 0;
    const char *subcmd = "run";
    int cand_fd = -1;
    int sentinel_fd = -1;
    const char *expect_sha = NULL;
    const char *base_sha = NULL;
    int synth_epoch = 0;
    const char *mode = "rules-only";
    const char *tx_id = NULL;
    const char *ctl_verb = NULL;
    const char *ctl_arg1 = NULL;
    const char *ctl_arg2 = NULL;

    // Parse subcommand and arguments in BOTH production and candidate test modes!
    int idx = 1;
    if (idx < argc && argv[idx][0] != '-') {
        subcmd = argv[idx++];
    }
    if (strcmp(subcmd, "ctl") == 0) {
        if (idx < argc && argv[idx][0] != '-') ctl_verb = argv[idx++];
        if (idx < argc && argv[idx][0] != '-') ctl_arg1 = argv[idx++];
        if (idx < argc && argv[idx][0] != '-') ctl_arg2 = argv[idx++];
    }

    while (idx < argc) {
        const char *a = argv[idx++];
        if (strcmp(a, "--candidate-fd") == 0 && idx < argc) cand_fd = atoi(argv[idx++]);
        else if (strcmp(a, "--sentinel-ack-fd") == 0 && idx < argc) sentinel_fd = atoi(argv[idx++]);
        else if (strcmp(a, "--expect-sha256") == 0 && idx < argc) expect_sha = argv[idx++];
        else if (strcmp(a, "--base-digest") == 0 && idx < argc) base_sha = argv[idx++];
        else if (strcmp(a, "--synth-epoch") == 0 && idx < argc) synth_epoch = atoi(argv[idx++]);
        else if (strcmp(a, "--mode") == 0 && idx < argc) mode = argv[idx++];
        else if (strcmp(a, "--tx-id") == 0 && idx < argc) tx_id = argv[idx++];
        else if (strcmp(a, "--detached") == 0) detached_mode = 1;
#ifdef CANDIDATE_TEST_MODE
        else if (strcmp(a, "--test-root") == 0 && idx < argc) {
            ctx.root_dir = argv[idx++];
            ctx.expected_owner = caller;
        } else if (strcmp(a, "--mihomo-bin") == 0 && idx < argc) {
            ctx.mihomo_bin = argv[idx++];
        } else if (strcmp(a, "--netsetup-bin") == 0 && idx < argc) {
            ctx.netsetup_bin = argv[idx++];
        } else if (strcmp(a, "--test-port-base") == 0 && idx < argc) {
            int b = atoi(argv[idx++]);
            ctx.ports.mixed_port = b + 7;
            ctx.ports.ctrl_port = b + 1;
            ctx.ports.probe_ports[0] = b + 11;
            ctx.ports.probe_ports[1] = b + 12;
            ctx.ports.probe_ports[2] = b + 13;
            ctx.ports.probe_ports[3] = b + 14;
            ctx.ports.probe_ports[4] = b + 15;
        } else if (strcmp(a, "--put-timeout-ms") == 0 && idx < argc) {
            ctx.put_timeout_ms = atoi(argv[idx++]);
        } else if (strcmp(a, "--test-respawn-us") == 0 && idx < argc) {
            ctx.respawn_step_us = atoi(argv[idx++]);
        } else if (strcmp(a, "--crash-stage") == 0 && idx < argc) {
            ctx.crash_stage = argv[idx++];
        } else if (strcmp(a, "--inject-kevent-fail") == 0) {
            inject_kevent_fail = 1;
        } else if (strcmp(a, "--simulated-caller-uid") == 0 && idx < argc) {
            ctx.caller_uid = (uid_t)atoi(argv[idx++]);
        } else if (strcmp(a, "--enforce-owner-zero") == 0) {
            ctx.expected_owner = 0;
        }
#endif
        else {
            fprintf(stderr, "[ERR_STAGE=ARGS][ERR_CODE=UNKNOWN_FLAG] unknown option '%s'\n", a);
            return EX_DATAERR_CODE;
        }
    }

    if (strcmp(subcmd, "run") != 0 && strcmp(subcmd, "preflight") != 0 &&
        strcmp(subcmd, "commit") != 0 && strcmp(subcmd, "rollback") != 0 &&
        strcmp(subcmd, "recover") != 0 && strcmp(subcmd, "ctl") != 0) {
        fprintf(stderr, "[ERR_STAGE=ARGS][ERR_CODE=UNKNOWN_SUBCOMMAND] unknown subcommand '%s'\n", subcmd);
        return EX_DATAERR_CODE;
    }

#ifndef CANDIDATE_TEST_MODE
    if (setgroups(0, NULL) != 0 || setgid(0) != 0 || setuid(0) != 0) {
        perror("hermes-tun-guard: privilege elevation (setgroups/setgid/setuid) failed");
        return 125;
    }
#endif

    // Bounded watchdog for all non-daemon subcommands AND detached starter parent so no waitpid/flock/pipe can hang forever
    if (strcmp(subcmd, "run") != 0 || detached_mode) {
        alarm(detached_mode ? 15 : 30);
    }

    char chain_err[512] = {0};
    if (verify_runtime_root_chain(&ctx, chain_err, sizeof(chain_err)) != 0) {
        fprintf(stderr, "%s\n", chain_err);
        return EX_DATAERR_CODE;
    }

    if (strcmp(subcmd, "run") == 0) return cmd_run_daemon(&ctx, inject_kevent_fail, detached_mode);
    if (strcmp(subcmd, "preflight") == 0) return cmd_preflight(&ctx, cand_fd, expect_sha);
    if (strcmp(subcmd, "commit") == 0) return cmd_commit(&ctx, cand_fd, base_sha, expect_sha, synth_epoch, mode, sentinel_fd);
    if (strcmp(subcmd, "rollback") == 0) return cmd_rollback(&ctx, tx_id);
    if (strcmp(subcmd, "recover") == 0) return cmd_recover(&ctx);
    return cmd_ctl(&ctx, ctl_verb, ctl_arg1, ctl_arg2);
}
