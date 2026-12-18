#ifndef CJSON_STRICT_H
#define CJSON_STRICT_H

#include <stddef.h>
#include <stdint.h>

typedef enum {
    J_NULL = 0,
    J_BOOL,
    J_INT,
    J_STR,
    J_ARR,
    J_OBJ
} jtype_t;

typedef struct jval jval_t;

typedef struct {
    char *key;
    jval_t *val;
} jkv_t;

struct jval {
    jtype_t type;
    int bool_v;
    int64_t int_v;
    char *str_v;
    struct {
        jval_t **items;
        size_t len;
        size_t cap;
    } arr;
    struct {
        jkv_t *entries;
        size_t len;
        size_t cap;
    } obj;
};

typedef struct {
    char *data;
    size_t len;
    size_t cap;
} strbuf_t;

jval_t *jparse_strict(const char *src, size_t src_len, int max_depth, char *err_buf, size_t err_cap);
void jfree(jval_t *v);

jval_t *jnew_null(void);
jval_t *jnew_bool(int b);
jval_t *jnew_int(int64_t n);
jval_t *jnew_str(const char *s);
jval_t *jnew_arr(void);
jval_t *jnew_obj(void);

int jarr_push(jval_t *arr, jval_t *item);
int jobj_put(jval_t *obj, const char *key, jval_t *val);
jval_t *jobj_get(const jval_t *obj, const char *key);
const char *jobj_str(const jval_t *obj, const char *key, const char *def_val);
int64_t jobj_int(const jval_t *obj, const char *key, int64_t def_val);
int jobj_bool(const jval_t *obj, const char *key, int def_val);
jval_t *jclone(const jval_t *v);

void sb_init(strbuf_t *sb);
void sb_free(strbuf_t *sb);
void sb_append(strbuf_t *sb, const char *s);
void sb_append_n(strbuf_t *sb, const char *s, size_t n);
void sb_appendf(strbuf_t *sb, const char *fmt, ...);

char *jstringify(const jval_t *v, int pretty, size_t *out_len);
void sha256_hex(const void *data, size_t len, char out_hex[65]);

#endif
