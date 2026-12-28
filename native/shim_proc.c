#define _GNU_SOURCE

#include "dominux_shim_internal.h"

int dx_getpid(void) { return (int)getpid(); }

int dx_getuid(void) { return (int)getuid(); }

int dx_kill(int pid, int sig) { return kill((pid_t)pid, sig); }

int dx_wait_status(int pid, int *code, int *signal)
{
    int status = 0;
    pid_t done;

    if (code == NULL || signal == NULL) {
        errno = EINVAL;
        return -1;
    }
    do {
        done = waitpid((pid_t)pid, &status, WNOHANG);
    } while (done < 0 && errno == EINTR);
    if (done < 0) return -1;
    if (done == 0) return 0;
    if (WIFEXITED(status)) {
        *code = WEXITSTATUS(status);
        *signal = 0;
    } else if (WIFSIGNALED(status)) {
        *code = -1;
        *signal = WTERMSIG(status);
    } else {
        *code = -1;
        *signal = 0;
    }
    return 1;
}

static char **split_blob(const char *blob, int count)
{
    char **list;
    const char *cursor;
    int i;

    if (count < 0) {
        errno = EINVAL;
        return NULL;
    }
    list = calloc((size_t)count + 1, sizeof(char *));
    if (list == NULL) return NULL;
    if (count == 0) return list;
    if (blob == NULL) {
        free(list);
        errno = EINVAL;
        return NULL;
    }
    cursor = blob;
    for (i = 0; i < count; i++) {
        size_t len = strlen(cursor);
        char *copy = malloc(len + 1);
        if (copy == NULL) {
            int j;
            for (j = 0; j < i; j++)
                free(list[j]);
            free(list);
            return NULL;
        }
        memcpy(copy, cursor, len + 1);
        list[i] = copy;
        cursor += len + 1;
    }
    list[count] = NULL;
    return list;
}

static void free_blob(char **list, int count)
{
    int i;

    if (list == NULL) return;
    for (i = 0; i < count; i++)
        free(list[i]);
    free(list);
}

static char **build_environment(char **overrides, int envc)
{
    size_t base = 0;
    char **out;
    int *used;
    int i;
    int j;
    size_t at = 0;

    if (environ != NULL) {
        while (environ[base] != NULL)
            base++;
    }
    out = calloc(base + (size_t)envc + 1, sizeof(char *));
    used = calloc((size_t)(envc > 0 ? envc : 1), sizeof(int));
    if (out == NULL || used == NULL) {
        free(out);
        free(used);
        return NULL;
    }
    for (i = 0; environ != NULL && environ[i] != NULL; i++) {
        const char *entry = environ[i];
        const char *eq = strchr(entry, '=');
        size_t keylen = eq == NULL ? strlen(entry) : (size_t)(eq - entry);
        char *chosen = environ[i];
        for (j = 0; j < envc; j++) {
            if (overrides[j] == NULL) continue;
            if (strncmp(overrides[j], entry, keylen) == 0 && overrides[j][keylen] == '=') {
                chosen = overrides[j];
                used[j] = 1;
                break;
            }
        }
        out[at++] = chosen;
    }
    for (j = 0; j < envc; j++) {
        if (overrides[j] != NULL && !used[j]) out[at++] = overrides[j];
    }
    out[at] = NULL;
    free(used);
    return out;
}

int dx_spawn_activated(const char *argv_blob, int argc, const char *env_blob, int envc, const char *cwd, const int *fds,
                       int fd_count, int *out_pid, int *out_stdout, int *out_stderr)
{
    char **argv_list = NULL;
    char **env_list = NULL;
    char **envp = NULL;
    int *copies = NULL;
    int stdout_pipe[2] = {-1, -1};
    int stderr_pipe[2] = {-1, -1};
    posix_spawn_file_actions_t actions;
    posix_spawnattr_t attr;
    int actions_ready = 0;
    int attr_ready = 0;
    int result = -1;
    pid_t pid = 0;
    int rc;
    int i;
    const char *null_path = "/dev/null";

    if (argv_blob == NULL || argc <= 0 || out_pid == NULL || out_stdout == NULL || out_stderr == NULL || fd_count < 0 ||
        (fd_count > 0 && fds == NULL)) {
        errno = EINVAL;
        return -1;
    }
    argv_list = split_blob(argv_blob, argc);
    if (argv_list == NULL) goto out;
    env_list = split_blob(env_blob == NULL ? "" : env_blob, envc);
    if (env_list == NULL) goto out;
    envp = build_environment(env_list, envc);
    if (envp == NULL) {
        errno = ENOMEM;
        goto out;
    }
    copies = calloc((size_t)(fd_count > 0 ? fd_count : 1), sizeof(int));
    if (copies == NULL) {
        errno = ENOMEM;
        goto out;
    }
    for (i = 0; i < fd_count; i++) {
        copies[i] = fcntl(fds[i], F_DUPFD_CLOEXEC, 64);
        if (copies[i] < 0) goto out;
    }
    if (pipe2(stdout_pipe, O_CLOEXEC | O_NONBLOCK) < 0) goto out;
    if (pipe2(stderr_pipe, O_CLOEXEC | O_NONBLOCK) < 0) goto out;
    rc = posix_spawn_file_actions_init(&actions);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    actions_ready = 1;
    rc = posix_spawn_file_actions_addopen(&actions, 0, null_path, O_RDONLY, 0);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    rc = posix_spawn_file_actions_adddup2(&actions, stdout_pipe[1], 1);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    rc = posix_spawn_file_actions_addclose(&actions, stdout_pipe[1]);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    rc = posix_spawn_file_actions_addclose(&actions, stdout_pipe[0]);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    rc = posix_spawn_file_actions_adddup2(&actions, stderr_pipe[1], 2);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    rc = posix_spawn_file_actions_addclose(&actions, stderr_pipe[1]);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    rc = posix_spawn_file_actions_addclose(&actions, stderr_pipe[0]);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    for (i = 0; i < fd_count; i++) {
        rc = posix_spawn_file_actions_adddup2(&actions, copies[i], 3 + i);
        if (rc != 0) {
            errno = rc;
            goto out;
        }
        rc = posix_spawn_file_actions_addclose(&actions, copies[i]);
        if (rc != 0) {
            errno = rc;
            goto out;
        }
    }
    if (cwd != NULL && cwd[0] != '\0') {
        rc = posix_spawn_file_actions_addchdir_np(&actions, cwd);
        if (rc != 0) {
            errno = rc;
            goto out;
        }
    }
    rc = posix_spawnattr_init(&attr);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    attr_ready = 1;
    {
        sigset_t empty;
        sigset_t all;
        sigemptyset(&empty);
        sigfillset(&all);
        rc = posix_spawnattr_setsigmask(&attr, &empty);
        if (rc == 0) rc = posix_spawnattr_setsigdefault(&attr, &all);
        if (rc == 0) rc = posix_spawnattr_setflags(&attr, (short)(POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF));
        if (rc != 0) {
            errno = rc;
            goto out;
        }
    }
    rc = posix_spawnp(&pid, argv_list[0], &actions, &attr, argv_list, envp);
    if (rc != 0) {
        errno = rc;
        goto out;
    }
    close(stdout_pipe[1]);
    stdout_pipe[1] = -1;
    close(stderr_pipe[1]);
    stderr_pipe[1] = -1;
    *out_pid = (int)pid;
    *out_stdout = stdout_pipe[0];
    *out_stderr = stderr_pipe[0];
    stdout_pipe[0] = -1;
    stderr_pipe[0] = -1;
    result = 0;
out:
    {
        int saved = errno;
        if (actions_ready) posix_spawn_file_actions_destroy(&actions);
        if (attr_ready) posix_spawnattr_destroy(&attr);
        if (copies != NULL) {
            for (i = 0; i < fd_count; i++) {
                if (copies[i] >= 0) close(copies[i]);
            }
            free(copies);
        }
        if (stdout_pipe[0] >= 0) close(stdout_pipe[0]);
        if (stdout_pipe[1] >= 0) close(stdout_pipe[1]);
        if (stderr_pipe[0] >= 0) close(stderr_pipe[0]);
        if (stderr_pipe[1] >= 0) close(stderr_pipe[1]);
        free_blob(argv_list, argc);
        free_blob(env_list, envc);
        free(envp);
        errno = saved;
    }
    return result;
}
